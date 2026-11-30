-- Serialize the capacity read and claim across both DataForSEO queues.
-- A contended worker leaves jobs for a later run without blocking on this gate.
create index integration_jobs_worker_leases_idx on private.integration_jobs (lease_expires_at, worker_id)
where status = 'processing' and job_type in ('rank_measurement', 'geo_grid_point');

create function private.meo_dataforseo_claim_limit(p_limit integer, p_worker_id text)
returns integer language plpgsql set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_limit integer;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('community:dataforseo:worker-claims', 0)) then
    return 0;
  end if;
  select greatest(0, least(p_limit, 6 - count(*),
    4 - count(*) filter (where worker_id = p_worker_id)))::integer into v_limit
  from private.integration_jobs
  where status = 'processing' and job_type in ('rank_measurement', 'geo_grid_point')
    and lease_expires_at > v_now;
  return v_limit;
end;
$$;

revoke all on function private.meo_dataforseo_claim_limit(integer, text) from public, anon, authenticated, service_role;
grant execute on function private.meo_dataforseo_claim_limit(integer, text) to service_role;

-- The lease outlives the Edge invocation even when an older caller asks for a shorter lease.
CREATE OR REPLACE FUNCTION api.internal_meo_claim_due_rank_jobs(p_limit integer DEFAULT 10, p_worker_id text DEFAULT 'rank-worker'::text, p_lease_seconds integer DEFAULT 120) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $_$
declare
  v_result jsonb;
  v_expired record;
begin
  if p_limit is null or p_limit not between 1 and 50
    or p_worker_id is null or p_worker_id !~ '^[A-Za-z0-9._:@/-]{3,120}$'
    or p_lease_seconds is null or p_lease_seconds not between 30 and 600
  then
    raise exception using errcode = '22023', message = 'INVALID_RANK_JOB_CLAIM';
  end if;

  p_limit := private.meo_dataforseo_claim_limit(p_limit, p_worker_id);
  if p_limit = 0 then return '[]'::jsonb; end if;

  -- Queued jobs are submitted only by the owner request. If that request dies
  -- before marking DataForSEO submission, the outcome may be chargeable and
  -- must be reconciled rather than auto-submitted by a worker.
  perform api.internal_meo_reconcile_stale_rank_submissions(100);

  -- Finish exhausted polls atomically with their reservation. A missing task
  -- ID is ambiguous and must never become a new submission.
  for v_expired in
    select job.id, job.provider_task_id is null as ambiguous
    from private.integration_jobs job
    where job.job_type = 'rank_measurement'
      and (job.status = 'provider_submitted' or (
        job.status = 'processing' and job.processing_stage = 'poll'
        and job.lease_expires_at <= clock_timestamp()
      ))
      and (job.provider_task_id is null or job.attempt_count >= job.max_attempts)
    order by job.lease_expires_at, job.id limit 100
    for update of job skip locked
  loop
    perform api.internal_meo_fail_rank_measurement(v_expired.id,
      case when v_expired.ambiguous then 'RANK_SUBMIT_OUTCOME_UNKNOWN'
        else 'WORKER_LEASE_EXPIRED' end, v_expired.ambiguous, null);
  end loop;

  -- A lost lease can only schedule another read of the same provider task.
  with stale as (
    select job.id from private.integration_jobs job
    where job.job_type = 'rank_measurement' and job.status = 'processing'
      and job.processing_stage = 'poll' and job.lease_expires_at <= clock_timestamp()
      and job.provider_task_id is not null and job.attempt_count < job.max_attempts
    order by job.lease_expires_at, job.id limit 100
    for update of job skip locked
  )
  update private.integration_jobs job
  set status = 'provider_submitted', processing_stage = null, claim_token = null,
    lease_expires_at = null, worker_id = null, available_at = statement_timestamp()
  from stale where job.id = stale.id;

  with candidates as (
    select job.id, 'poll'::text as next_stage
    from private.integration_jobs job
    join api.stores candidate_store
      on candidate_store.id = job.store_id and candidate_store.archived_at is null
    join private.meo_rank_measurements candidate_measurement
      on candidate_measurement.job_id = job.id
    join private.zero_feature_rollouts rollout on rollout.feature_key = 'meo_rank'
    where job.job_type = 'rank_measurement'
      and job.status = 'provider_submitted'
      and job.provider_task_id is not null
      and job.available_at <= statement_timestamp()
      and job.attempt_count < job.max_attempts
      and private.zero_feature_effective_state(
        rollout.configured_state, rollout.release_at, rollout.kill_switch,
        statement_timestamp()
      ) = 'available'
      and private.owner_exists(candidate_store.owner_id)
      and rollout.execution_mode = candidate_measurement.credential_source
    order by job.available_at, job.created_at, job.id
    limit p_limit
    for update of job skip locked
  ), claimed as (
    update private.integration_jobs job
    set status = 'processing',
        processing_stage = candidate.next_stage,
        attempt_count = job.attempt_count + 1,
        worker_id = p_worker_id,
        claim_token = gen_random_uuid(),
        lease_expires_at = clock_timestamp() + make_interval(secs => greatest(p_lease_seconds, 60))
    from candidates candidate
    where job.id = candidate.id
    returning job.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'job_id', claimed.id,
    'actor_id', store.owner_id,
    'measurement_id', measurement.id,
    'store_id', claimed.store_id,
    'stage', claimed.processing_stage,
    'claim_token', claimed.claim_token,
    'lease_expires_at', claimed.lease_expires_at,
    'attempt_count', claimed.attempt_count,
    'max_attempts', claimed.max_attempts,
    'payload', claimed.payload,
    'provider_task_id', claimed.provider_task_id,
    'credential_source', measurement.credential_source
  ) order by claimed.created_at, claimed.id), '[]'::jsonb)
  into v_result
  from claimed
  join private.meo_rank_measurements measurement on measurement.job_id = claimed.id
  join api.stores store on store.id = claimed.store_id;

  return v_result;
end;
$_$;

-- Keep the grid-specific claim and reconciliation policy intact. Only the
-- service-facing entry point applies the shared capacity and lease floor.
alter function api.internal_meo_geo_grid_claim(integer, text, integer) set schema private;
revoke all on function private.internal_meo_geo_grid_claim(integer, text, integer)
  from public, anon, authenticated, service_role;

create function api.internal_meo_geo_grid_claim(p_limit integer, p_worker_id text, p_lease_seconds integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if p_limit is null or p_limit not between 1 and 25
    or p_worker_id is null or p_worker_id !~ '^[A-Za-z0-9._:@/-]{3,120}$'
    or p_lease_seconds is null or p_lease_seconds not between 30 and 600
  then
    raise exception 'INVALID_WORKER_CLAIM';
  end if;

  p_limit := private.meo_dataforseo_claim_limit(p_limit, p_worker_id);
  if p_limit = 0 then return '[]'::jsonb; end if;
  return private.internal_meo_geo_grid_claim(p_limit, p_worker_id, greatest(p_lease_seconds, 60));
end;
$$;

revoke all on function api.internal_meo_geo_grid_claim(integer, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function api.internal_meo_geo_grid_claim(integer, text, integer) to service_role;

-- Fence token verification and settlement with the same row lock.
CREATE OR REPLACE FUNCTION api.internal_meo_complete_rank_job(p_job_id uuid, p_claim_token uuid, p_position integer, p_observed_at timestamp with time zone, p_result_place_ids text[], p_competitor_positions jsonb DEFAULT NULL::jsonb) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  v_actor_id uuid;
  v_store_id uuid;
  v_lease_expires_at timestamptz;
begin
  select store.owner_id, job.store_id, job.lease_expires_at
    into v_actor_id, v_store_id, v_lease_expires_at
  from private.integration_jobs job
  join api.stores store on store.id = job.store_id and store.archived_at is null
  where job.id = p_job_id and job.job_type = 'rank_measurement'
    and job.status = 'processing' and job.processing_stage = 'poll'
    and job.claim_token = p_claim_token
  for update of job;
  if not found or v_lease_expires_at <= clock_timestamp() then
    raise exception using errcode = 'P0001', message = 'WORKER_CLAIM_INVALID_OR_EXPIRED';
  end if;
  return api.internal_meo_complete_rank_measurement(
    p_job_id, v_actor_id, v_store_id, p_position, p_observed_at,
    p_result_place_ids, p_competitor_positions
  );
end;
$$;

CREATE OR REPLACE FUNCTION api.internal_meo_fail_rank_job(p_job_id uuid, p_claim_token uuid, p_error_code text, p_outcome_ambiguous boolean DEFAULT true, p_retry_at timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  v_lease_expires_at timestamptz;
begin
  select job.lease_expires_at into v_lease_expires_at
  from private.integration_jobs job
  where job.id = p_job_id and job.job_type = 'rank_measurement' and job.status = 'processing'
    and job.processing_stage = 'poll' and job.claim_token = p_claim_token
  for update of job;
  if not found or v_lease_expires_at <= clock_timestamp() then
    raise exception using errcode = 'P0001', message = 'WORKER_CLAIM_INVALID_OR_EXPIRED';
  end if;
  perform api.internal_meo_fail_rank_measurement(
    p_job_id, p_error_code, p_outcome_ambiguous, p_retry_at
  );
end;
$$;
