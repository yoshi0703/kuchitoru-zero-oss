-- Recurring grants reuse the existing grid enqueue and settlement paths.
create table private.meo_geo_grid_schedules (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references api.stores(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  specification jsonb not null,
  points jsonb not null,
  target_place_id text not null check (target_place_id ~ '^[A-Za-z0-9_-]{10,255}$'),
  connection_updated_at timestamptz not null,
  quote_id text not null check (quote_id ~ '^[0-9a-f]{64}$'),
  task_usd_micros integer not null check (task_usd_micros between 1 and 10000000),
  tariff_reference text not null check (char_length(btrim(tariff_reference)) between 1 and 160),
  frequency text not null check (frequency in ('daily', 'weekly')),
  authorized_at timestamptz not null,
  next_occurrence_at timestamptz not null,
  expires_at timestamptz not null check (expires_at > authorized_at),
  max_runs integer not null check (max_runs between 1 and 30),
  reserved_runs integer not null default 0 check (reserved_runs between 0 and max_runs),
  stopped_at timestamptz,
  stop_reason text,
  last_result text,
  check ((stopped_at is null) = (stop_reason is null)),
  unique (store_id, id),
  unique (store_id, key_hash)
);

alter table private.meo_geo_grid_schedules enable row level security;
revoke all on private.meo_geo_grid_schedules from public, anon, authenticated;
grant select, insert, update on private.meo_geo_grid_schedules to service_role;
create unique index meo_geo_grid_one_active_schedule on private.meo_geo_grid_schedules (store_id)
  where stopped_at is null;
create index meo_geo_grid_schedules_due on private.meo_geo_grid_schedules (next_occurrence_at, id)
  where stopped_at is null and reserved_runs < max_runs;

alter table private.meo_geo_grid_runs
  add column schedule_id uuid,
  add column occurrence_at timestamptz,
  add constraint meo_geo_grid_run_schedule_fk
    foreign key (store_id, schedule_id) references private.meo_geo_grid_schedules(store_id, id),
  add constraint meo_geo_grid_run_occurrence_check check ((schedule_id is null) = (occurrence_at is null)),
  add constraint meo_geo_grid_store_occurrence_unique unique (store_id, occurrence_at);

alter table private.meo_geo_grid_points add column recurring_dispatch_authorized_at timestamptz;

create function private.meo_geo_grid_schedule_require_owner(p_actor_id uuid, p_store_id uuid)
returns void language plpgsql stable set search_path = '' as $$
begin
  -- Management (especially revoke) remains available when the feature is paused.
  if not exists (
    select 1 from api.stores
    where id = p_store_id and owner_id = p_actor_id and archived_at is null
      and private.owner_exists(owner_id)
  ) then raise exception 'GRID_OWNER_REQUIRED'; end if;
end;
$$;

create function private.meo_geo_grid_schedule_summary(p_schedule private.meo_geo_grid_schedules)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_schedule.id,
    'frequency', p_schedule.frequency,
    'expiresAt', p_schedule.expires_at,
    'nextOccurrenceAt', case when p_schedule.stopped_at is null
      and p_schedule.reserved_runs < p_schedule.max_runs
      and p_schedule.next_occurrence_at < p_schedule.expires_at
      and p_schedule.expires_at > statement_timestamp()
      then p_schedule.next_occurrence_at end,
    'status', case when p_schedule.stopped_at is not null then 'stopped'
      when p_schedule.expires_at <= statement_timestamp() then 'expired'
      when p_schedule.reserved_runs = p_schedule.max_runs then 'limit_reached'
      when p_schedule.next_occurrence_at >= p_schedule.expires_at then 'no_more_occurrences'
      else 'enabled' end,
    'stopReason', p_schedule.stop_reason,
    'lastResult', p_schedule.last_result,
    'maxRuns', p_schedule.max_runs,
    'reservedRuns', p_schedule.reserved_runs,
    'keyword', p_schedule.specification ->> 'keyword',
    'pointsPerRun', jsonb_array_length(p_schedule.points),
    'taskUsdMicros', p_schedule.task_usd_micros,
    'tariffReference', p_schedule.tariff_reference
  );
$$;

create function api.internal_meo_geo_grid_schedule_get(p_actor_id uuid, p_store_id uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
begin
  perform private.meo_geo_grid_schedule_require_owner(p_actor_id, p_store_id);
  return (
    select private.meo_geo_grid_schedule_summary(schedule)
    from private.meo_geo_grid_schedules schedule
    where store_id = p_store_id and actor_id = p_actor_id
    order by authorized_at desc, id desc limit 1
  );
end;
$$;

create function api.internal_meo_geo_grid_schedule_enable(
  p_actor_id uuid, p_store_id uuid, p_key_hash text, p_request_hash text,
  p_spec jsonb, p_points jsonb, p_target_place_id text, p_quote text, p_current_quote text,
  p_task_usd_micros integer, p_tariff_reference text, p_frequency text, p_expires_at timestamptz,
  p_max_runs integer, p_authorized boolean, p_worker_enabled boolean
) returns jsonb language plpgsql set search_path = '' as $$
declare
  v_access jsonb;
  v_budget jsonb;
  v_schedule private.meo_geo_grid_schedules%rowtype;
  v_now timestamptz;
  v_next timestamptz;
  v_points integer;
  v_connection timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended('community-geo-grid-enqueue', 0));
  perform private.meo_geo_grid_schedule_require_owner(p_actor_id, p_store_id);
  if p_authorized is distinct from true then raise exception 'GRID_SCHEDULE_CONSENT_REQUIRED'; end if;
  select * into v_schedule from private.meo_geo_grid_schedules
    where store_id = p_store_id and key_hash = p_key_hash;
  if found then
    if v_schedule.actor_id is distinct from p_actor_id or v_schedule.request_hash is distinct from p_request_hash
    then raise exception 'IDEMPOTENCY_KEY_REUSED'; end if;
    return private.meo_geo_grid_schedule_summary(v_schedule);
  end if;

  v_now := clock_timestamp();
  if p_frequency is null or p_frequency not in ('daily', 'weekly')
    or p_max_runs is null or p_max_runs not between 1 and 30
    or p_expires_at is null or not isfinite(p_expires_at)
    or p_expires_at > v_now + interval '2160 hours'
  then raise exception 'INVALID_GRID_SCHEDULE'; end if;
  v_next := v_now + case p_frequency when 'daily' then interval '24 hours' else interval '168 hours' end;
  if p_expires_at <= v_next then raise exception 'INVALID_GRID_SCHEDULE'; end if;

  v_access := api.internal_meo_geo_grid_access(p_actor_id, p_store_id);
  if v_access ->> 'canSubmit' is distinct from 'true' then raise exception 'GRID_OWNER_REQUIRED'; end if;
  if v_access ->> 'ownerProvider' is distinct from 'true' then raise exception 'FEATURE_EXECUTION_MODE_MISMATCH'; end if;
  if p_worker_enabled is distinct from true then raise exception 'GRID_WORKER_DISABLED'; end if;
  if p_target_place_id is null then raise exception 'GRID_TARGET_REQUIRED'; end if;
  if p_current_quote is null or p_task_usd_micros is null or p_tariff_reference is null
  then raise exception 'GRID_TARIFF_UNAVAILABLE'; end if;
  if p_quote is distinct from p_current_quote or p_target_place_id is distinct from v_access ->> 'targetPlaceId'
  then raise exception 'GRID_QUOTE_CHANGED'; end if;
  select updated_at into v_connection from private.meo_provider_connections
    where store_id = p_store_id and provider = 'dataforseo' and status = 'active' and expires_at is null;
  if not found then raise exception 'DATAFORSEO_CONNECTION_REQUIRED'; end if;

  v_points := jsonb_array_length(p_points);
  if v_points is null or v_points not in (9, 25, 49) then raise exception 'INVALID_GRID_PLAN'; end if;
  v_budget := private.meo_geo_grid_budget_status(p_store_id, (v_now at time zone 'Asia/Tokyo')::date);
  if v_budget ->> 'dailyUsdMicros' is null then raise exception 'GRID_BUDGET_REQUIRED'; end if;
  if v_points::bigint * p_task_usd_micros > (v_budget ->> 'dailyUsdMicros')::bigint
  then raise exception 'GRID_BUDGET_LIMIT'; end if;

  update private.meo_geo_grid_schedules set stopped_at = v_now,
    stop_reason = case when expires_at <= v_now then 'GRID_SCHEDULE_EXPIRED' else 'GRID_SCHEDULE_OWNER_CHANGED' end
  where store_id = p_store_id and stopped_at is null
    and (expires_at <= v_now or actor_id is distinct from p_actor_id);
  if exists (select 1 from private.meo_geo_grid_schedules where store_id = p_store_id and stopped_at is null)
  then raise exception 'GRID_SCHEDULE_ALREADY_ENABLED'; end if;

  insert into private.meo_geo_grid_schedules (
    store_id, actor_id, key_hash, request_hash, specification, points, target_place_id,
    connection_updated_at, quote_id, task_usd_micros, tariff_reference,
    frequency, authorized_at, next_occurrence_at, expires_at, max_runs
  ) values (
    p_store_id, p_actor_id, p_key_hash, p_request_hash, p_spec, p_points, p_target_place_id,
    v_connection, p_quote, p_task_usd_micros, p_tariff_reference,
    p_frequency, v_now, v_next, p_expires_at, p_max_runs
  ) returning * into v_schedule;
  return private.meo_geo_grid_schedule_summary(v_schedule);
end;
$$;

create function api.internal_meo_geo_grid_schedule_disable(
  p_actor_id uuid, p_store_id uuid, p_schedule_id uuid
) returns jsonb language plpgsql set search_path = '' as $$
declare
  v_schedule private.meo_geo_grid_schedules%rowtype;
begin
  perform private.meo_geo_grid_schedule_require_owner(p_actor_id, p_store_id);
  select * into v_schedule from private.meo_geo_grid_schedules
    where id = p_schedule_id and store_id = p_store_id and actor_id = p_actor_id for update;
  if not found then raise exception 'GRID_SCHEDULE_NOT_FOUND'; end if;
  if v_schedule.stopped_at is null then
    update private.meo_geo_grid_schedules set stopped_at = clock_timestamp(), stop_reason = 'GRID_SCHEDULE_REVOKED'
      where id = v_schedule.id returning * into v_schedule;
  end if;
  return private.meo_geo_grid_schedule_summary(v_schedule);
end;
$$;

create function private.meo_geo_grid_schedule_block(
  p_schedule private.meo_geo_grid_schedules, p_task_usd_micros integer, p_tariff_reference text,
  p_now timestamptz
) returns text language sql stable set search_path = '' as $$
  select case
    when p_schedule.stopped_at is not null then p_schedule.stop_reason
    when p_schedule.expires_at <= p_now then 'GRID_SCHEDULE_EXPIRED'
    when p_schedule.task_usd_micros is distinct from p_task_usd_micros
      or p_schedule.tariff_reference is distinct from p_tariff_reference then 'GRID_TARIFF_CHANGED'
    when not exists (
      select 1 from api.stores store
      where store.id = p_schedule.store_id and store.owner_id = p_schedule.actor_id
        and store.archived_at is null and store.google_place_id = p_schedule.target_place_id
        and private.owner_exists(store.owner_id)
    ) then 'GRID_SCHEDULE_STORE_CHANGED'
    when not exists (
      select 1 from private.zero_feature_rollouts rollout where rollout.feature_key = 'meo_rank'
        and rollout.execution_mode = 'owner_provider'
        and private.zero_feature_effective_state(
          rollout.configured_state, rollout.release_at, rollout.kill_switch, p_now
        ) = 'available'
    ) then 'GRID_EXECUTION_DISABLED'
    when not exists (
      select 1 from private.meo_provider_connections
      where store_id = p_schedule.store_id and provider = 'dataforseo' and status = 'active'
        and expires_at is null and updated_at = p_schedule.connection_updated_at
    ) then 'GRID_CONNECTION_CHANGED'
  end;
$$;

create function api.internal_meo_geo_grid_schedule_due(
  p_limit integer, p_task_usd_micros integer, p_tariff_reference text
) returns integer language plpgsql set search_path = '' as $$
declare
  v_schedule private.meo_geo_grid_schedules%rowtype;
  v_now timestamptz;
  v_interval interval;
  v_occurrence timestamptz;
  v_reason text;
  v_key text;
  v_receipt jsonb;
  v_reserved integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 25 then raise exception 'INVALID_WORKER_CLAIM'; end if;
  -- Match the lock order of one-off reservations and budget edits. A busy tick can safely skip.
  if not pg_try_advisory_xact_lock(hashtextextended('community-geo-grid-enqueue', 0)) then return 0; end if;
  v_now := clock_timestamp();
  update private.meo_geo_grid_schedules set stopped_at = v_now, stop_reason = 'GRID_TARIFF_CHANGED'
    where stopped_at is null and expires_at > v_now
      and (task_usd_micros is distinct from p_task_usd_micros or tariff_reference is distinct from p_tariff_reference);

  for v_schedule in
    select * from private.meo_geo_grid_schedules
    where stopped_at is null and expires_at > v_now and reserved_runs < max_runs
      and next_occurrence_at <= v_now and next_occurrence_at < expires_at
    order by next_occurrence_at, id limit p_limit for update skip locked
  loop
    v_now := clock_timestamp();
    v_reason := private.meo_geo_grid_schedule_block(v_schedule, p_task_usd_micros, p_tariff_reference, v_now);
    if v_reason is not null then
      update private.meo_geo_grid_schedules set stopped_at = v_now, stop_reason = v_reason where id = v_schedule.id;
      continue;
    end if;

    v_interval := case v_schedule.frequency when 'daily' then interval '24 hours' else interval '168 hours' end;
    -- Compute the most recent slot without replaying any older slots after downtime.
    v_occurrence := v_schedule.next_occurrence_at
      + floor(extract(epoch from (v_now - v_schedule.next_occurrence_at)) / extract(epoch from v_interval)) * v_interval;
    v_reason := 'GRID_SCHEDULE_WINDOW_MISSED';
    if v_now < v_occurrence + interval '1 hour' then
      v_key := encode(sha256(convert_to('community-geo-grid-occurrence/v1/' || v_schedule.store_id::text
        || '/' || extract(epoch from v_occurrence)::text, 'UTF8')), 'hex');
      begin
        v_receipt := api.internal_meo_geo_grid_enqueue(
          v_schedule.actor_id, v_schedule.store_id, v_key, v_key, v_schedule.specification,
          v_schedule.points, v_schedule.target_place_id, v_schedule.quote_id, v_schedule.quote_id,
          p_task_usd_micros, p_tariff_reference, true
        );
        if v_receipt ->> 'replayed' is distinct from 'false' then
          -- Never adopt an existing manual run even if its key happens to match.
          v_reason := 'GRID_SCHEDULE_DUPLICATE_OCCURRENCE';
        else
          update private.meo_geo_grid_runs set schedule_id = v_schedule.id, occurrence_at = v_occurrence
            where id = (v_receipt ->> 'runId')::uuid and store_id = v_schedule.store_id
              and connection_updated_at = v_schedule.connection_updated_at;
          if not found then raise exception 'GRID_CONNECTION_CHANGED'; end if;
          v_reason := 'GRID_SCHEDULE_RESERVED';
          v_reserved := v_reserved + 1;
        end if;
      exception when unique_violation then
        if not exists (
          select 1 from private.meo_geo_grid_runs where store_id = v_schedule.store_id and occurrence_at = v_occurrence
        ) then raise; end if;
        v_reason := 'GRID_SCHEDULE_DUPLICATE_OCCURRENCE';
      when raise_exception then
        if sqlerrm in ('GRID_ALREADY_RUNNING', 'GRID_DAILY_LIMIT', 'GRID_BUDGET_LIMIT', 'GRID_BUDGET_REQUIRED') then
          v_reason := sqlerrm;
        elsif sqlerrm in ('GRID_CONNECTION_CHANGED', 'DATAFORSEO_CONNECTION_REQUIRED', 'GRID_QUOTE_CHANGED',
          'GRID_OWNER_REQUIRED', 'STORE_ACCESS_DENIED', 'FEATURE_EXECUTION_MODE_MISMATCH',
          'FEATURE_HIDDEN', 'FEATURE_PAUSED', 'FEATURE_NOT_RELEASED', 'GRID_TARGET_REQUIRED') then
          update private.meo_geo_grid_schedules set stopped_at = v_now, stop_reason = sqlerrm where id = v_schedule.id;
          continue;
        else raise; end if;
      end;
    end if;

    update private.meo_geo_grid_schedules set next_occurrence_at = v_occurrence + v_interval,
      reserved_runs = reserved_runs + case when v_reason = 'GRID_SCHEDULE_RESERVED' then 1 else 0 end,
      last_result = v_reason where id = v_schedule.id;
  end loop;
  return v_reserved;
end;
$$;

create function api.internal_meo_geo_grid_claim_with_schedule(
  p_limit integer, p_worker_id text, p_lease_seconds integer
) returns jsonb language sql set search_path = '' as $$
  select coalesce(jsonb_agg(claim.job || jsonb_build_object('recurring', run.schedule_id is not null)
    order by claim.ordinality), '[]'::jsonb)
  from jsonb_array_elements(api.internal_meo_geo_grid_claim(p_limit, p_worker_id, p_lease_seconds))
    with ordinality as claim(job, ordinality)
  join private.meo_geo_grid_points point on point.job_id = (claim.job ->> 'job_id')::uuid
  join private.meo_geo_grid_runs run on run.id = point.run_id;
$$;

-- Older workers must not enter the paid submit path for recurring runs.
create function private.meo_geo_grid_require_recurring_prepare()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.dispatch_started_at is null and new.dispatch_started_at is not null
    and current_setting('community.geo_grid_recurring_prepare', true) is distinct from new.job_id::text
    and exists (select 1 from private.meo_geo_grid_runs where id = new.run_id and schedule_id is not null)
  then
    -- No affected row makes the legacy prepare path quarantine, without exposing a credential.
    return null;
  end if;
  return new;
end;
$$;

create trigger meo_geo_grid_require_recurring_prepare before update of dispatch_started_at
  on private.meo_geo_grid_points for each row execute function private.meo_geo_grid_require_recurring_prepare();

create function api.internal_meo_geo_grid_recurring_prepare(
  p_job_id uuid, p_claim_token uuid, p_task_usd_micros integer, p_tariff_reference text
) returns jsonb language plpgsql set search_path = '' as $$
declare
  v_prepared jsonb;
begin
  perform set_config('community.geo_grid_recurring_prepare', p_job_id::text, true);
  v_prepared := api.internal_meo_geo_grid_prepare(p_job_id, p_claim_token, p_task_usd_micros, p_tariff_reference);
  perform set_config('community.geo_grid_recurring_prepare', '', true);
  if v_prepared ->> 'reason' = 'GRID_TARIFF_CHANGED' then
    update private.meo_geo_grid_schedules schedule set stopped_at = clock_timestamp(), stop_reason = 'GRID_TARIFF_CHANGED'
      from private.meo_geo_grid_runs run join private.meo_geo_grid_points point on point.run_id = run.id
      where point.job_id = p_job_id and schedule.id = run.schedule_id and schedule.stopped_at is null;
  end if;
  return v_prepared || jsonb_build_object('recurring', exists (
    select 1 from private.meo_geo_grid_points point
    join private.meo_geo_grid_runs run on run.id = point.run_id
    where point.job_id = p_job_id and run.schedule_id is not null
  ));
end;
$$;

-- The live claim, stored grant and exact tariff are checked after credential decryption.
-- This one-shot permit is the linearization point against owner disable.
create function api.internal_meo_geo_grid_recurring_authorize_dispatch(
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

revoke execute on function
  private.meo_geo_grid_schedule_require_owner(uuid, uuid),
  private.meo_geo_grid_schedule_summary(private.meo_geo_grid_schedules),
  private.meo_geo_grid_schedule_block(private.meo_geo_grid_schedules, integer, text, timestamptz),
  private.meo_geo_grid_require_recurring_prepare(),
  api.internal_meo_geo_grid_schedule_get(uuid, uuid),
  api.internal_meo_geo_grid_schedule_enable(uuid, uuid, text, text, jsonb, jsonb, text, text, text, integer, text, text, timestamptz, integer, boolean, boolean),
  api.internal_meo_geo_grid_schedule_disable(uuid, uuid, uuid),
  api.internal_meo_geo_grid_schedule_due(integer, integer, text),
  api.internal_meo_geo_grid_claim_with_schedule(integer, text, integer),
  api.internal_meo_geo_grid_recurring_prepare(uuid, uuid, integer, text),
  api.internal_meo_geo_grid_recurring_authorize_dispatch(uuid, uuid, integer, text)
from public, anon, authenticated;
grant execute on function
  private.meo_geo_grid_schedule_require_owner(uuid, uuid),
  private.meo_geo_grid_schedule_summary(private.meo_geo_grid_schedules),
  private.meo_geo_grid_schedule_block(private.meo_geo_grid_schedules, integer, text, timestamptz),
  api.internal_meo_geo_grid_schedule_get(uuid, uuid),
  api.internal_meo_geo_grid_schedule_enable(uuid, uuid, text, text, jsonb, jsonb, text, text, text, integer, text, text, timestamptz, integer, boolean, boolean),
  api.internal_meo_geo_grid_schedule_disable(uuid, uuid, uuid),
  api.internal_meo_geo_grid_schedule_due(integer, integer, text),
  api.internal_meo_geo_grid_claim_with_schedule(integer, text, integer),
  api.internal_meo_geo_grid_recurring_prepare(uuid, uuid, integer, text),
  api.internal_meo_geo_grid_recurring_authorize_dispatch(uuid, uuid, integer, text)
to service_role;
