-- Serialize the final permit with administrative Rank changes. The worker keeps
-- read-only table permissions. This private helper can only lock the fixed Rank row.
create function private.meo_geo_grid_lock_rank_rollout()
returns void language sql security definer set search_path = '' as $$
  select from private.zero_feature_rollouts where feature_key = 'meo_rank' for share;
$$;

revoke execute on function private.meo_geo_grid_lock_rank_rollout() from public, anon, authenticated;
grant execute on function private.meo_geo_grid_lock_rank_rollout() to service_role;

create or replace function api.internal_meo_geo_grid_recurring_authorize_dispatch(
  p_job_id uuid, p_claim_token uuid, p_task_usd_micros integer, p_tariff_reference text
) returns jsonb language plpgsql set search_path = '' as $$
declare
  v_job private.integration_jobs%rowtype;
  v_run private.meo_geo_grid_runs%rowtype;
  v_schedule private.meo_geo_grid_schedules%rowtype;
  v_now timestamptz;
  v_reason text;
  v_budget jsonb;
begin
  select * into v_job from private.integration_jobs
    where id = p_job_id and job_type = 'geo_grid_point' and status = 'processing'
      and processing_stage = 'submit' and claim_token = p_claim_token and provider_task_id is null
    for update;
  if not found then raise exception 'WORKER_CLAIM_INVALID_OR_EXPIRED'; end if;

  select run.* into strict v_run from private.meo_geo_grid_runs run
    join private.meo_geo_grid_points point on point.run_id = run.id where point.job_id = p_job_id;
  select * into strict v_schedule from private.meo_geo_grid_schedules
    where id = v_run.schedule_id and store_id = v_run.store_id for update;
  -- Global lock order for permits: job, schedule, then Rank rollout. The rollout
  -- update acquires no job or schedule lock, and other permits can share this lock.
  perform private.meo_geo_grid_lock_rank_rollout();
  v_now := clock_timestamp();
  if v_job.lease_expires_at <= v_now then raise exception 'WORKER_CLAIM_INVALID_OR_EXPIRED'; end if;
  v_reason := private.meo_geo_grid_schedule_block(v_schedule, p_task_usd_micros, p_tariff_reference, v_now);
  if v_reason is not null then
    update private.meo_geo_grid_schedules set stopped_at = v_now, stop_reason = v_reason
      where id = v_schedule.id and stopped_at is null;
    return jsonb_build_object('allowed', false, 'reason', v_reason);
  end if;
  if v_run.expires_at <= v_now or v_run.usage_date <> (v_now at time zone 'Asia/Tokyo')::date
    or not v_run.budget_reserved or v_schedule.reserved_runs < 1
    or v_run.occurrence_at >= v_schedule.expires_at
    or v_run.actor_id is distinct from v_schedule.actor_id
    or v_run.target_place_id is distinct from v_schedule.target_place_id
    or v_run.connection_updated_at is distinct from v_schedule.connection_updated_at
    or v_run.task_usd_micros is distinct from p_task_usd_micros
    or v_run.tariff_reference is distinct from p_tariff_reference
  then return jsonb_build_object('allowed', false, 'reason', 'GRID_RESERVATION_EXPIRED'); end if;

  v_budget := private.meo_geo_grid_budget_status(v_run.store_id, v_run.usage_date);
  if v_budget ->> 'dailyUsdMicros' is null
    or (v_budget ->> 'reservedUsdMicros')::bigint > (v_budget ->> 'dailyUsdMicros')::bigint
  then return jsonb_build_object('allowed', false, 'reason', 'GRID_BUDGET_LIMIT'); end if;

  update private.meo_geo_grid_points set recurring_dispatch_authorized_at = v_now
    where job_id = p_job_id and dispatch_started_at is not null and recurring_dispatch_authorized_at is null;
  if not found then return jsonb_build_object('allowed', false, 'reason', 'GRID_SUBMISSION_UNKNOWN'); end if;
  return jsonb_build_object('allowed', true, 'validUntil', least(
    v_now + interval '10 seconds', v_job.lease_expires_at, v_schedule.expires_at, v_run.expires_at,
    ((v_run.usage_date + 1)::timestamp at time zone 'Asia/Tokyo')
  ));
end;
$$;
