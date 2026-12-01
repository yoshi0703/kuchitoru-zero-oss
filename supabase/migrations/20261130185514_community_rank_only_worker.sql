-- Standalone F also runs a rank-only scheduler. Keep the old worker RPCs
-- inert for callers that have not upgraded. The point and legacy rank queues
-- are claimed separately.
revoke execute on function api.internal_meo_worker_complete_insights(uuid, uuid, date, date, jsonb, text)
  from public, anon, authenticated, service_role;

create or replace function api.internal_meo_worker_enqueue_due(
  p_evaluated_at timestamptz default statement_timestamp()
) returns jsonb
language sql set search_path = ''
as $$
  select jsonb_build_object(
    'scheduled_date', (p_evaluated_at at time zone 'Asia/Tokyo')::date,
    'gbp_insights_sync', 0
  );
$$;

-- The rank queue uses a separate claim RPC.
create or replace function api.internal_meo_worker_claim_due(
  p_limit integer default 10, p_worker_id text default 'integration-worker',
  p_lease_seconds integer default 120
) returns jsonb
language sql set search_path = ''
as $$ select '[]'::jsonb; $$;

CREATE OR REPLACE FUNCTION api.internal_meo_worker_prepare_job(p_job_id uuid, p_claim_token uuid) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  v_job private.integration_jobs%rowtype;
  v_store api.stores%rowtype;
  v_effective_state text;
  v_execution_mode text;
  v_dataforseo private.meo_provider_connections%rowtype;
  v_rank_credential_source text;
begin
  select * into v_job
  from private.integration_jobs job
  where job.id = p_job_id
    and job.job_type = 'rank_measurement'
    and job.status = 'processing'
    and job.claim_token = p_claim_token
    and job.lease_expires_at > statement_timestamp()
  for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'WORKER_CLAIM_INVALID_OR_EXPIRED';
  end if;

  select * into v_store from api.stores store
  where store.id = v_job.store_id and store.archived_at is null;
  if not found then
    return jsonb_build_object('runnable', false, 'reason', 'STORE_NOT_FOUND');
  end if;
  if not private.owner_exists(v_store.owner_id) then
    return jsonb_build_object('runnable', false, 'reason', 'OWNER_NOT_FOUND');
  end if;

  select private.zero_feature_effective_state(
      rollout.configured_state, rollout.release_at, rollout.kill_switch,
      statement_timestamp()
    ), rollout.execution_mode
  into v_effective_state, v_execution_mode
  from private.zero_feature_rollouts rollout
  where rollout.feature_key = 'meo_rank';
  if v_effective_state is distinct from 'available' then
    return jsonb_build_object('runnable', false, 'reason', 'FEATURE_NOT_AVAILABLE');
  end if;

  select measurement.credential_source into v_rank_credential_source
  from private.meo_rank_measurements measurement
  where measurement.job_id = v_job.id;
  if not found then
    return jsonb_build_object('runnable', false, 'reason', 'RANK_MEASUREMENT_NOT_FOUND');
  end if;
  if v_execution_mode is distinct from v_rank_credential_source then
    return jsonb_build_object('runnable', false, 'reason', 'FEATURE_EXECUTION_MODE_MISMATCH');
  end if;
  select * into v_dataforseo
  from private.meo_provider_connections connection
  where connection.store_id = v_job.store_id
    and connection.provider = 'dataforseo'
    and connection.status = 'active'
    and connection.expires_at is null;
  if not found then
    return jsonb_build_object('runnable', false, 'reason', 'DATAFORSEO_CONNECTION_REQUIRED');
  end if;

  return jsonb_build_object(
    'runnable', true,
    'actor_id', v_store.owner_id,
    'store_id', v_job.store_id,
    'job_id', v_job.id,
    'job_type', v_job.job_type,
    'payload', v_job.payload,
    'google_connection', null,
    'dataforseo_connection', jsonb_build_object(
        'provider', v_dataforseo.provider,
        'credential_ciphertext', v_dataforseo.credential_ciphertext,
        'credential_iv', v_dataforseo.credential_iv,
        'key_version', v_dataforseo.key_version,
        'expires_at', v_dataforseo.expires_at
      )
  );
end;
$$;

update private.integration_jobs
set status = 'cancelled', processing_stage = null, claim_token = null,
    lease_expires_at = null, worker_id = null, last_error_code = 'GBP_POLICY_DISABLED'
where job_type = 'gbp_insights_sync'
  and status in ('queued', 'processing', 'provider_submitted', 'retry_scheduled', 'cancel_requested');
