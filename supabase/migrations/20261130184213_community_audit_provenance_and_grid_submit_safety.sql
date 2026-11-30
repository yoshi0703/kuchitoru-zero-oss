-- Bring disposable instances that applied both older F migrations forward.
-- Earlier settings attestations did not display the values. Keep manually
-- supplied evidence, but require the owner to attest to the displayed settings.
update private.meo_local_audit_first_party
set revision = gen_random_uuid(), settings_verified = false, settings_snapshot = '{}'::jsonb
where settings_verified;

-- Pause older workers before upgrading. A previously attempted submit without a
-- task ID may have been accepted, even if the old worker scheduled a retry.
update private.integration_jobs job
set status = 'attention_required', last_error_code = 'GRID_SUBMISSION_UNKNOWN',
    processing_stage = null, claim_token = null, lease_expires_at = null, worker_id = null
from private.meo_geo_grid_points point
where point.job_id = job.id and job.job_type = 'geo_grid_point' and job.provider_task_id is null
  and job.status in ('queued', 'processing', 'retry_scheduled')
  and (job.attempt_count > 0 or point.dispatch_started_at is not null
    or job.last_error_code = 'GRID_PROVIDER_THROTTLED');

create or replace function api.internal_meo_geo_grid_settle(
  p_job_id uuid, p_claim_token uuid, p_state text, p_error text default null,
  p_retry_at timestamptz default null, p_task_id text default null,
  p_position integer default null, p_organic_results integer default null
) returns text language plpgsql set search_path = '' as $$
declare
  v_job private.integration_jobs%rowtype;
  v_point private.meo_geo_grid_points%rowtype;
  v_state text := p_state;
begin
  select * into v_job from private.integration_jobs
  where id = p_job_id and job_type = 'geo_grid_point' and status = 'processing'
    and claim_token = p_claim_token and lease_expires_at > statement_timestamp()
  for update;
  if not found then raise exception 'WORKER_CLAIM_INVALID_OR_EXPIRED'; end if;
  select * into strict v_point from private.meo_geo_grid_points where job_id = p_job_id;

  if p_state = 'provider_submitted' then
    if v_job.processing_stage <> 'submit' or v_point.dispatch_started_at is null
      or p_task_id is null or p_task_id !~ '^[A-Za-z0-9_-]{1,200}$' then
      raise exception 'INVALID_GRID_TASK';
    end if;
    -- The poll phase has its own bounded attempt budget.
    p_retry_at := statement_timestamp() + interval '15 seconds';
  elsif p_state = 'completed' then
    if v_job.processing_stage <> 'poll' or v_job.provider_task_id is null or p_organic_results is null then
      raise exception 'INVALID_GRID_OBSERVATION';
    end if;
    update private.meo_geo_grid_points set
      observed_at = statement_timestamp(), position = p_position, organic_results = p_organic_results
    where job_id = p_job_id;
  elsif p_state = 'retry_scheduled' then
    -- A paid POST may already have been accepted even if the response is 429.
    if p_retry_at is null
      or (v_job.processing_stage = 'submit' and v_point.dispatch_started_at is not null)
      or (v_job.processing_stage <> 'poll' and p_error = 'GRID_PROVIDER_THROTTLED')
    then
      raise exception 'INVALID_GRID_RETRY';
    end if;
    if p_error is distinct from 'GRID_COOLDOWN_ACTIVE' and v_job.attempt_count >= v_job.max_attempts then
      v_state := 'dead_letter';
    end if;
  elsif p_state is null or p_state not in ('failed', 'attention_required', 'dead_letter') then
    raise exception 'INVALID_GRID_SETTLEMENT';
  end if;

  -- A throttle can delay the rest of the run without retrying the paid POST.
  if (p_state = 'retry_scheduled' and p_error = 'GRID_PROVIDER_THROTTLED')
    or (p_state = 'attention_required' and p_error = 'GRID_SUBMISSION_THROTTLED_UNKNOWN'
      and v_job.processing_stage = 'submit' and v_point.dispatch_started_at is not null)
  then
    update private.meo_geo_grid_runs set blocked_until = greatest(blocked_until, p_retry_at)
    where id = v_point.run_id;
  end if;

  update private.integration_jobs set
    status = v_state, provider_task_id = case when v_state = 'provider_submitted' then p_task_id else provider_task_id end,
    claim_token = null, processing_stage = null, lease_expires_at = null, worker_id = null,
    attempt_count = case when v_state = 'provider_submitted' then 0
      when v_state = 'retry_scheduled' and p_error = 'GRID_COOLDOWN_ACTIVE' then attempt_count - 1
      else attempt_count end,
    available_at = coalesce(p_retry_at, statement_timestamp()), last_error_code = p_error
  where id = p_job_id;
  return v_state;
end;
$$;

create or replace function api.internal_meo_local_audit_inputs(p_actor_id uuid, p_store_id uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
begin
  perform api.internal_zero_meo_workspace_authorize(p_actor_id, p_store_id);
  return (
    select jsonb_build_object(
      'canEdit', store.owner_id = p_actor_id,
      'settingsVersion', case when store.owner_id = p_actor_id then store.updated_at end,
      'settingsToConfirm', case when store.owner_id = p_actor_id then jsonb_build_object(
        'name', store.name, 'address', store.address, 'website', store.website_url
      ) end,
      'record', case when evidence.revision is not null then jsonb_build_object(
        'revision', evidence.revision,
        'nap', evidence.nap,
        'jsonLd', evidence.jsonld,
        'settingsAttested', evidence.settings_verified,
        'attestedSettings', jsonb_strip_nulls(jsonb_build_object(
          'name', case when store.name = evidence.settings_snapshot ->> 'name' then store.name end,
          'address', case when store.address = evidence.settings_snapshot ->> 'address' then store.address end,
          'website', case when store.website_url = evidence.settings_snapshot ->> 'website' then store.website_url end
        )),
        'provenance', jsonb_build_object(
          'basis', 'owner_attestation', 'source', 'owner_attested_audit', 'timestamp', evidence.attested_at, 'unknown', false
        )
      ) end
    )
    from api.stores store
    left join private.meo_local_audit_first_party evidence
      on evidence.store_id = store.id and evidence.attested_by = store.owner_id
    where store.id = p_store_id and store.archived_at is null
  );
end;
$$;

-- The first migration deliberately has no audit reader on a fresh install.
revoke execute on function api.internal_meo_local_audit_inputs(uuid, uuid) from public, anon, authenticated;
grant execute on function api.internal_meo_local_audit_inputs(uuid, uuid) to service_role;
