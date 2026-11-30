-- A grant is valid only in the Rank rollout generation in which it was given.
-- Existing unversioned grants fail closed and can be explicitly revoked.
alter table private.zero_feature_rollouts
  add column geo_grid_grant_epoch uuid not null default gen_random_uuid();
alter table private.meo_geo_grid_schedules
  add column rollout_epoch uuid not null default gen_random_uuid();

create function private.meo_geo_grid_current_rollout_epoch()
returns uuid language sql stable set search_path = '' as $$
  select rollout.geo_grid_grant_epoch
  from private.zero_feature_rollouts rollout where rollout.feature_key = 'meo_rank'
    and rollout.execution_mode = 'owner_provider'
    and private.zero_feature_effective_state(
      rollout.configured_state, rollout.release_at, rollout.kill_switch, statement_timestamp()
    ) = 'available'
$$;

create function private.meo_geo_grid_rotate_grant_epoch()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.feature_key <> 'meo_rank' then return new; end if;
  if tg_op = 'INSERT' then
    new.geo_grid_grant_epoch := gen_random_uuid();
  elsif old.feature_key <> new.feature_key or (
    row(old.configured_state, old.release_at, old.execution_mode, old.kill_switch)
      is distinct from row(new.configured_state, new.release_at, new.execution_mode, new.kill_switch)
    and (new.execution_mode <> 'owner_provider' or private.zero_feature_effective_state(
      new.configured_state, new.release_at, new.kill_switch, clock_timestamp()
    ) <> 'available')
  ) then
    new.geo_grid_grant_epoch := gen_random_uuid();
  else
    new.geo_grid_grant_epoch := old.geo_grid_grant_epoch;
  end if;
  return new;
end;
$$;

create trigger meo_geo_grid_rotate_grant_epoch before insert or update
  on private.zero_feature_rollouts for each row execute function private.meo_geo_grid_rotate_grant_epoch();

create function private.meo_geo_grid_bind_grant_epoch()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.rollout_epoch := private.meo_geo_grid_current_rollout_epoch();
  if new.rollout_epoch is null then raise exception 'GRID_EXECUTION_DISABLED'; end if;
  return new;
end;
$$;

create trigger meo_geo_grid_bind_grant_epoch before insert on private.meo_geo_grid_schedules
  for each row execute function private.meo_geo_grid_bind_grant_epoch();
alter table private.meo_geo_grid_schedules alter column rollout_epoch drop default;

create or replace function private.meo_geo_grid_schedule_summary(p_schedule private.meo_geo_grid_schedules)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_schedule.id,
    'frequency', p_schedule.frequency,
    'expiresAt', p_schedule.expires_at,
    'nextOccurrenceAt', case when p_schedule.stopped_at is null
      and p_schedule.rollout_epoch = rollout.epoch
      and p_schedule.reserved_runs < p_schedule.max_runs
      and p_schedule.next_occurrence_at < p_schedule.expires_at
      and p_schedule.expires_at > statement_timestamp()
      then p_schedule.next_occurrence_at end,
    'status', case when p_schedule.stopped_at is not null then 'stopped'
      when p_schedule.expires_at <= statement_timestamp() then 'expired'
      when p_schedule.rollout_epoch is distinct from rollout.epoch then 'stopped'
      when p_schedule.reserved_runs = p_schedule.max_runs then 'limit_reached'
      when p_schedule.next_occurrence_at >= p_schedule.expires_at then 'no_more_occurrences'
      else 'enabled' end,
    'stopReason', coalesce(p_schedule.stop_reason, case when p_schedule.expires_at > statement_timestamp()
      and p_schedule.rollout_epoch is distinct from rollout.epoch then 'GRID_SCHEDULE_ROLLOUT_CHANGED' end),
    'lastResult', p_schedule.last_result,
    'maxRuns', p_schedule.max_runs,
    'reservedRuns', p_schedule.reserved_runs,
    'keyword', p_schedule.specification ->> 'keyword',
    'pointsPerRun', jsonb_array_length(p_schedule.points),
    'taskUsdMicros', p_schedule.task_usd_micros,
    'tariffReference', p_schedule.tariff_reference
  )
  from (select private.meo_geo_grid_current_rollout_epoch() as epoch) rollout;
$$;

create or replace function api.internal_meo_geo_grid_schedule_disable(
  p_actor_id uuid, p_store_id uuid, p_schedule_id uuid
) returns jsonb language plpgsql set search_path = '' as $$
declare
  v_schedule private.meo_geo_grid_schedules%rowtype;
begin
  perform private.meo_geo_grid_schedule_require_owner(p_actor_id, p_store_id);
  select * into v_schedule from private.meo_geo_grid_schedules
    where id = p_schedule_id and store_id = p_store_id and actor_id = p_actor_id for update;
  if not found then raise exception 'GRID_SCHEDULE_NOT_FOUND'; end if;
  if v_schedule.stopped_at is null or v_schedule.stop_reason = 'GRID_SCHEDULE_ROLLOUT_CHANGED' then
    update private.meo_geo_grid_schedules set stopped_at = coalesce(stopped_at, clock_timestamp()), stop_reason = 'GRID_SCHEDULE_REVOKED'
      where id = v_schedule.id returning * into v_schedule;
  end if;
  return private.meo_geo_grid_schedule_summary(v_schedule);
end;
$$;

create or replace function private.meo_geo_grid_schedule_block(
  p_schedule private.meo_geo_grid_schedules, p_task_usd_micros integer, p_tariff_reference text,
  p_now timestamptz
) returns text language sql stable set search_path = '' as $$
  select case
    when p_schedule.stopped_at is not null then p_schedule.stop_reason
    when p_schedule.expires_at <= p_now then 'GRID_SCHEDULE_EXPIRED'
    when p_schedule.rollout_epoch is distinct from private.meo_geo_grid_current_rollout_epoch()
      then 'GRID_SCHEDULE_ROLLOUT_CHANGED'
    when p_schedule.task_usd_micros is distinct from p_task_usd_micros
      or p_schedule.tariff_reference is distinct from p_tariff_reference then 'GRID_TARIFF_CHANGED'
    when not exists (
      select 1 from api.stores store
      where store.id = p_schedule.store_id and store.owner_id = p_schedule.actor_id
        and store.archived_at is null and store.google_place_id = p_schedule.target_place_id
        and private.owner_exists(store.owner_id)
    ) then 'GRID_SCHEDULE_STORE_CHANGED'
    when not exists (
      select 1 from private.meo_provider_connections
      where store_id = p_schedule.store_id and provider = 'dataforseo' and status = 'active'
        and expires_at is null and updated_at = p_schedule.connection_updated_at
    ) then 'GRID_CONNECTION_CHANGED'
  end;
$$;

revoke execute on function private.meo_geo_grid_current_rollout_epoch(),
  private.meo_geo_grid_rotate_grant_epoch(), private.meo_geo_grid_bind_grant_epoch()
from public, anon, authenticated;
grant execute on function private.meo_geo_grid_current_rollout_epoch() to service_role;
