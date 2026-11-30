-- Community-owned DataForSEO geo grids use the existing leased integration queue.
alter table private.integration_jobs drop constraint integration_jobs_job_type_check;
alter table private.integration_jobs add constraint integration_jobs_job_type_check
  check (job_type in ('gbp_insights_sync', 'rank_measurement', 'geo_grid_point'));

create table private.meo_geo_grid_runs (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references api.stores(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  specification jsonb not null,
  target_place_id text not null check (target_place_id ~ '^[A-Za-z0-9_-]{10,255}$'),
  point_count integer not null check (point_count in (9, 25, 49)),
  task_usd_micros integer not null check (task_usd_micros between 1 and 10000000),
  tariff_reference text not null check (char_length(btrim(tariff_reference)) between 1 and 160),
  connection_updated_at timestamptz not null,
  usage_date date not null,
  created_at timestamptz not null default statement_timestamp(),
  expires_at timestamptz not null default (statement_timestamp() + interval '2 hours'),
  blocked_until timestamptz,
  unique (store_id, key_hash)
);

create index meo_geo_grid_runs_store on private.meo_geo_grid_runs (store_id, created_at desc, id desc);
create index meo_geo_grid_runs_quota on private.meo_geo_grid_runs (usage_date);

create table private.meo_geo_grid_points (
  run_id uuid not null references private.meo_geo_grid_runs(id) on delete cascade,
  job_id uuid not null unique references private.integration_jobs(id) on delete cascade,
  row_index integer not null check (row_index between 0 and 6),
  column_index integer not null check (column_index between 0 and 6),
  latitude numeric(10,7) not null check (latitude between -85 and 85),
  longitude numeric(10,7) not null check (longitude between -180 and 180),
  dispatch_started_at timestamptz,
  observed_at timestamptz,
  position integer check (position between 1 and 100),
  organic_results integer check (organic_results between 0 and 100),
  primary key (run_id, row_index, column_index),
  unique (run_id, latitude, longitude),
  check ((observed_at is null) = (organic_results is null)),
  check (position is null or (observed_at is not null and organic_results > 0))
);

alter table private.meo_geo_grid_runs enable row level security;
alter table private.meo_geo_grid_points enable row level security;
revoke all on private.meo_geo_grid_runs, private.meo_geo_grid_points from public, anon, authenticated;
grant select, insert, update on private.meo_geo_grid_runs, private.meo_geo_grid_points to service_role;

create function api.internal_meo_geo_grid_access(p_actor_id uuid, p_store_id uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_auth jsonb;
  v_feature jsonb;
begin
  v_auth := api.internal_zero_meo_workspace_authorize(p_actor_id, p_store_id);
  v_feature := api.internal_require_zero_feature(p_actor_id, p_store_id, 'meo_rank');
  return (
    select jsonb_build_object(
      'targetPlaceId', store.google_place_id,
      'canSubmit', store.owner_id = p_actor_id and v_auth ->> 'role' = 'owner',
      'ownerProvider', v_feature ->> 'execution_mode' = 'owner_provider',
      'connected', exists (
        select 1 from private.meo_provider_connections connection
        where connection.store_id = store.id and connection.provider = 'dataforseo'
          and connection.status = 'active' and connection.expires_at is null
      )
    ) from api.stores store where store.id = p_store_id
  );
end;
$$;

create function api.internal_meo_geo_grid_enqueue(
  p_actor_id uuid, p_store_id uuid, p_key_hash text, p_request_hash text,
  p_spec jsonb, p_points jsonb, p_target_place_id text,
  p_quote text, p_current_quote text, p_task_usd_micros integer, p_tariff_reference text,
  p_worker_enabled boolean
) returns jsonb language plpgsql set search_path = '' as $$
declare
  v_access jsonb;
  v_existing private.meo_geo_grid_runs%rowtype;
  v_connection_updated_at timestamptz;
  v_day date := (statement_timestamp() at time zone 'Asia/Tokyo')::date;
  v_size integer;
  v_count integer;
  v_store_total integer;
  v_global_total integer;
  v_run_id uuid := gen_random_uuid();
  v_job_id uuid;
  v_point record;
begin
  v_access := api.internal_meo_geo_grid_access(p_actor_id, p_store_id);
  if v_access ->> 'canSubmit' is distinct from 'true' then
    raise exception 'GRID_OWNER_REQUIRED';
  end if;

  -- Serialize quota reservations and idempotent replays across concurrent requests.
  perform pg_advisory_xact_lock(hashtextextended('community-geo-grid-enqueue', 0));
  select * into v_existing from private.meo_geo_grid_runs
  where store_id = p_store_id and key_hash = p_key_hash;
  if found then
    if v_existing.request_hash is distinct from p_request_hash then
      raise exception 'IDEMPOTENCY_KEY_REUSED';
    end if;
    return jsonb_build_object('runId', v_existing.id, 'replayed', true);
  end if;

  if v_access ->> 'ownerProvider' is distinct from 'true' then
    raise exception 'FEATURE_EXECUTION_MODE_MISMATCH';
  end if;
  if p_worker_enabled is distinct from true then
    raise exception 'GRID_WORKER_DISABLED';
  end if;
  if v_access ->> 'targetPlaceId' is null then
    raise exception 'GRID_TARGET_REQUIRED';
  end if;
  if p_current_quote is null or p_task_usd_micros is null then
    raise exception 'GRID_TARIFF_UNAVAILABLE';
  end if;
  if p_quote is distinct from p_current_quote or v_access ->> 'targetPlaceId' is distinct from p_target_place_id then
    raise exception 'GRID_QUOTE_CHANGED';
  end if;
  select updated_at into v_connection_updated_at
  from private.meo_provider_connections
  where store_id = p_store_id and provider = 'dataforseo' and status = 'active' and expires_at is null;
  if not found then
    raise exception 'DATAFORSEO_CONNECTION_REQUIRED';
  end if;

  v_size := (p_spec ->> 'size')::integer;
  v_count := jsonb_array_length(p_points);
  if v_count is distinct from v_size * v_size or v_size is null or v_size not in (3, 5, 7)
    or char_length(btrim(p_spec ->> 'keyword')) not between 1 and 120
    or (p_spec ->> 'spacingM')::integer not between 100 and 2000
    or p_spec ->> 'source' is distinct from 'dataforseo_google_maps_organic'
    or p_spec ->> 'keyword' is null or p_spec ->> 'spacingM' is null
  then
    raise exception 'INVALID_GRID_PLAN';
  end if;

  if exists (
    select 1 from private.meo_geo_grid_runs run
    join private.meo_geo_grid_points point on point.run_id = run.id
    join private.integration_jobs job on job.id = point.job_id
    where run.store_id = p_store_id and run.expires_at > statement_timestamp()
      and job.status in ('queued', 'processing', 'provider_submitted', 'retry_scheduled')
  ) then
    raise exception 'GRID_ALREADY_RUNNING';
  end if;

  select coalesce(sum(point_count) filter (where store_id = p_store_id), 0),
    coalesce(sum(point_count), 0)
  into v_store_total, v_global_total
  from private.meo_geo_grid_runs where usage_date = v_day;
  if v_store_total + v_count > 49 or v_global_total + v_count > 1000 then
    raise exception 'GRID_DAILY_LIMIT';
  end if;

  insert into private.meo_geo_grid_runs (
    id, store_id, actor_id, key_hash, request_hash, specification, target_place_id,
    point_count, task_usd_micros, tariff_reference, connection_updated_at, usage_date
  ) values (
    v_run_id, p_store_id, p_actor_id, p_key_hash, p_request_hash, p_spec, p_target_place_id,
    v_count, p_task_usd_micros, p_tariff_reference, v_connection_updated_at, v_day
  );

  for v_point in select * from jsonb_to_recordset(p_points)
    as point("row" integer, "column" integer, latitude numeric, longitude numeric)
  loop
    if v_point."row" >= v_size or v_point."column" >= v_size then
      raise exception 'INVALID_GRID_PLAN';
    end if;
    v_job_id := gen_random_uuid();
    insert into private.integration_jobs (
      id, store_id, job_type, dedupe_key_hash, payload, status, available_at, max_attempts
    ) values (
      v_job_id, p_store_id, 'geo_grid_point',
      replace(v_run_id::text, '-', '') || replace(v_job_id::text, '-', ''),
      '{}'::jsonb, 'queued', statement_timestamp(), 12
    );
    insert into private.meo_geo_grid_points (run_id, job_id, row_index, column_index, latitude, longitude)
    values (v_run_id, v_job_id, v_point."row", v_point."column", v_point.latitude, v_point.longitude);
  end loop;

  return jsonb_build_object('runId', v_run_id, 'replayed', false);
end;
$$;

create function api.internal_meo_geo_grid_claim(p_limit integer, p_worker_id text, p_lease_seconds integer)
returns jsonb language plpgsql set search_path = '' as $$
declare
  v_claimed jsonb;
begin
  if p_limit is null or p_limit not between 1 and 25
    or p_worker_id is null or p_worker_id !~ '^[A-Za-z0-9._:@/-]{3,120}$'
    or p_lease_seconds is null or p_lease_seconds not between 30 and 600
  then
    raise exception 'INVALID_WORKER_CLAIM';
  end if;

  -- An expired claim after the submit marker could have incurred a charge.
  with stale as (
    select job.id, case
      when job.provider_task_id is null and point.dispatch_started_at is not null then 'attention_required'
      when run.expires_at <= statement_timestamp() or job.attempt_count >= job.max_attempts then 'dead_letter'
      else 'retry_scheduled'
    end as next_status
    from private.integration_jobs job
    join private.meo_geo_grid_points point on point.job_id = job.id
    join private.meo_geo_grid_runs run on run.id = point.run_id
    where job.job_type = 'geo_grid_point' and (
      (job.status = 'processing' and job.lease_expires_at <= statement_timestamp()) or
      (job.status in ('queued', 'provider_submitted', 'retry_scheduled') and run.expires_at <= statement_timestamp())
    )
    for update of job skip locked
  )
  update private.integration_jobs job set status = stale.next_status,
    processing_stage = null, claim_token = null, lease_expires_at = null, worker_id = null,
    available_at = statement_timestamp() + interval '1 minute',
    last_error_code = case stale.next_status
      when 'attention_required' then 'GRID_SUBMISSION_UNKNOWN'
      when 'dead_letter' then 'GRID_EXPIRED'
      else 'WORKER_LEASE_EXPIRED' end
  from stale where job.id = stale.id;

  with due as (
    select job.id
    from private.integration_jobs job
    join private.meo_geo_grid_points point on point.job_id = job.id
    join private.meo_geo_grid_runs run on run.id = point.run_id
    where job.job_type = 'geo_grid_point' and job.status in ('queued', 'provider_submitted', 'retry_scheduled')
      and run.expires_at > statement_timestamp()
      and coalesce(run.blocked_until, '-infinity'::timestamptz) <= statement_timestamp()
      and job.available_at <= statement_timestamp() and job.attempt_count < job.max_attempts
    order by (job.provider_task_id is null), job.available_at, job.created_at, job.id
    limit p_limit for update of job skip locked
  ), claimed as (
    update private.integration_jobs job
    set status = 'processing', processing_stage = case when job.provider_task_id is null then 'submit' else 'poll' end,
      claim_token = gen_random_uuid(), attempt_count = job.attempt_count + 1,
      lease_expires_at = statement_timestamp() + make_interval(secs => p_lease_seconds),
      worker_id = p_worker_id, last_error_code = null
    from due where job.id = due.id returning job.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'job_id', job.id, 'store_id', job.store_id,
    'stage', job.processing_stage, 'claim_token', job.claim_token,
    'attempt_count', job.attempt_count, 'max_attempts', job.max_attempts,
    'provider_task_id', job.provider_task_id, 'credential_source', 'owner_provider',
    'payload', jsonb_build_object(
      'keyword', run.specification ->> 'keyword', 'target_place_id', run.target_place_id,
      'latitude', point.latitude, 'longitude', point.longitude
    )
  ) order by job.created_at, point.row_index, point.column_index), '[]'::jsonb) into v_claimed
  from claimed job
  join private.meo_geo_grid_points point on point.job_id = job.id
  join private.meo_geo_grid_runs run on run.id = point.run_id;
  return v_claimed;
end;
$$;

create function api.internal_meo_geo_grid_prepare(
  p_job_id uuid, p_claim_token uuid, p_task_usd_micros integer, p_tariff_reference text
) returns jsonb language plpgsql set search_path = '' as $$
declare
  v_job private.integration_jobs%rowtype;
  v_run private.meo_geo_grid_runs%rowtype;
  v_connection private.meo_provider_connections%rowtype;
begin
  select * into v_job from private.integration_jobs
  where id = p_job_id and job_type = 'geo_grid_point' and status = 'processing'
    and claim_token = p_claim_token and lease_expires_at > statement_timestamp()
  for update;
  if not found then raise exception 'WORKER_CLAIM_INVALID_OR_EXPIRED'; end if;
  select run.* into strict v_run from private.meo_geo_grid_runs run
  join private.meo_geo_grid_points point on point.run_id = run.id
  where point.job_id = p_job_id;
  if v_run.expires_at <= statement_timestamp() then
    return jsonb_build_object('reason', 'GRID_EXPIRED');
  end if;
  if v_run.blocked_until > statement_timestamp() then
    return jsonb_build_object('reason', 'GRID_COOLDOWN_ACTIVE', 'retryAt', v_run.blocked_until);
  end if;
  if not exists (
    select 1 from api.stores store join private.zero_feature_rollouts rollout on rollout.feature_key = 'meo_rank'
    where store.id = v_run.store_id and store.owner_id = v_run.actor_id and store.archived_at is null
      and store.google_place_id = v_run.target_place_id
      and private.owner_exists(store.owner_id)
      and rollout.execution_mode = 'owner_provider'
      and private.zero_feature_effective_state(
        rollout.configured_state, rollout.release_at, rollout.kill_switch, statement_timestamp()
      ) = 'available'
  ) then
    return jsonb_build_object('reason', 'GRID_EXECUTION_DISABLED');
  end if;
  select * into v_connection from private.meo_provider_connections
  where store_id = v_run.store_id and provider = 'dataforseo' and status = 'active' and expires_at is null
    and updated_at = v_run.connection_updated_at;
  if not found then
    return jsonb_build_object('reason', 'GRID_CONNECTION_CHANGED');
  end if;
  if v_job.processing_stage = 'submit' then
    if v_run.usage_date <> (statement_timestamp() at time zone 'Asia/Tokyo')::date then
      return jsonb_build_object('reason', 'GRID_RESERVATION_EXPIRED');
    end if;
    if v_run.task_usd_micros is distinct from p_task_usd_micros or v_run.tariff_reference is distinct from p_tariff_reference then
      return jsonb_build_object('reason', 'GRID_TARIFF_CHANGED');
    end if;
    update private.meo_geo_grid_points set dispatch_started_at = statement_timestamp()
    where job_id = p_job_id and dispatch_started_at is null;
    if not found then
      return jsonb_build_object('reason', 'GRID_SUBMISSION_UNKNOWN');
    end if;
  end if;

  return jsonb_build_object(
    'connection', jsonb_build_object(
      'provider', v_connection.provider, 'ciphertext', v_connection.credential_ciphertext,
      'iv', v_connection.credential_iv, 'keyVersion', v_connection.key_version
    )
  );
end;
$$;

create function api.internal_meo_geo_grid_settle(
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
    if p_retry_at is null or (
      v_job.processing_stage = 'submit' and v_point.dispatch_started_at is not null
      and p_error is distinct from 'GRID_PROVIDER_THROTTLED'
    ) then
      raise exception 'INVALID_GRID_RETRY';
    end if;
    if p_error = 'GRID_PROVIDER_THROTTLED' then
      update private.meo_geo_grid_runs set blocked_until = greatest(blocked_until, p_retry_at)
      where id = v_point.run_id;
    end if;
    if p_error is distinct from 'GRID_COOLDOWN_ACTIVE' and v_job.attempt_count >= v_job.max_attempts then
      v_state := 'dead_letter';
    end if;
    update private.meo_geo_grid_points set dispatch_started_at = null where job_id = p_job_id;
  elsif p_state is null or p_state not in ('failed', 'attention_required', 'dead_letter') then
    raise exception 'INVALID_GRID_SETTLEMENT';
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

create function private.meo_geo_grid_summary(p_run private.meo_geo_grid_runs)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_run.id, 'spec', p_run.specification, 'targetPlaceId', p_run.target_place_id,
    'pointCount', p_run.point_count, 'createdAt', p_run.created_at, 'expiresAt', p_run.expires_at,
    'tariff', jsonb_build_object(
      'source', 'operator', 'currency', 'USD', 'reference', p_run.tariff_reference,
      'usdMicros', p_run.task_usd_micros, 'totalUsdMicros', p_run.point_count * p_run.task_usd_micros
    ),
    'pendingCount', count(*) filter (where job.status in ('queued', 'processing', 'provider_submitted', 'retry_scheduled')),
    'observedCount', count(point.observed_at)
  )
  from private.meo_geo_grid_points point
  join private.integration_jobs job on job.id = point.job_id
  where point.run_id = p_run.id;
$$;

create function api.internal_meo_geo_grid_list(p_actor_id uuid, p_store_id uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
begin
  perform api.internal_meo_geo_grid_access(p_actor_id, p_store_id);
  return coalesce((
    select jsonb_agg(private.meo_geo_grid_summary(run) order by run.created_at desc, run.id desc)
    from (select * from private.meo_geo_grid_runs
      where store_id = p_store_id order by created_at desc, id desc limit 20) run
  ), '[]'::jsonb);
end;
$$;

create function api.internal_meo_geo_grid_detail(p_actor_id uuid, p_store_id uuid, p_run_id uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_run private.meo_geo_grid_runs%rowtype;
  v_previous private.meo_geo_grid_runs%rowtype;
begin
  perform api.internal_meo_geo_grid_access(p_actor_id, p_store_id);
  select * into v_run from private.meo_geo_grid_runs where id = p_run_id and store_id = p_store_id;
  if not found then raise exception 'GRID_NOT_FOUND'; end if;

  -- Compare only the same target, points, query, and provider settings.
  select run.* into v_previous
  from private.meo_geo_grid_runs run
  where run.store_id = p_store_id and run.created_at < v_run.created_at
    and run.specification = v_run.specification and run.target_place_id = v_run.target_place_id
    and exists (
      select 1 from private.meo_geo_grid_points point
      where point.run_id = run.id and point.observed_at < v_run.created_at
    )
    and not exists (
      select 1 from private.meo_geo_grid_points point
      join private.integration_jobs job on job.id = point.job_id
      where point.run_id = run.id and (point.observed_at >= v_run.created_at
        or job.status in ('queued', 'processing', 'provider_submitted', 'retry_scheduled'))
    )
  order by run.created_at desc, run.id desc limit 1;

  return private.meo_geo_grid_summary(v_run) || jsonb_build_object(
    'previousRun', case when v_previous.id is not null then private.meo_geo_grid_summary(v_previous) end,
    'points', (
      select jsonb_agg(jsonb_build_object(
        'row', point.row_index, 'column', point.column_index,
        'latitude', point.latitude, 'longitude', point.longitude,
        'status', job.status, 'errorCode', job.last_error_code,
        'position', point.position, 'observedAt', point.observed_at,
        'providerTaskId', job.provider_task_id, 'organicResults', point.organic_results,
        'previousPosition', previous.position, 'previousObservedAt', previous.observed_at,
        'previousProviderTaskId', previous_job.provider_task_id, 'previousOrganicResults', previous.organic_results,
        'change', case when point.observed_at > previous.observed_at then previous.position - point.position end
      ) order by point.row_index, point.column_index)
      from private.meo_geo_grid_points point
      join private.integration_jobs job on job.id = point.job_id
      left join private.meo_geo_grid_points previous on previous.run_id = v_previous.id
        and previous.row_index = point.row_index and previous.column_index = point.column_index
        and previous.latitude = point.latitude and previous.longitude = point.longitude
      left join private.integration_jobs previous_job on previous_job.id = previous.job_id
      where point.run_id = v_run.id
    )
  );
end;
$$;

grant select (store_id, profile, source, updated_at) on private.meo_gbp_profiles to service_role;
grant select (id, store_id, document, status, validation_errors, created_at, updated_at)
  on private.meo_aio_jsonld_snapshots to service_role;

create function api.internal_meo_local_audit_inputs(p_actor_id uuid, p_store_id uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
begin
  perform api.internal_zero_meo_workspace_authorize(p_actor_id, p_store_id);
  return (
    select jsonb_build_object(
      'store', jsonb_build_object(
        'name', store.name, 'address', store.address, 'website_url', store.website_url, 'updated_at', store.updated_at
      ),
      'profile', (
        select jsonb_build_object('document', profile.profile, 'source', profile.source, 'updated_at', profile.updated_at)
        from private.meo_gbp_profiles profile where profile.store_id = store.id
      ),
      'jsonLd', (
        select jsonb_build_object(
          'id', snapshot.id, 'document', snapshot.document, 'status', snapshot.status,
          'validation_errors', snapshot.validation_errors, 'created_at', snapshot.created_at, 'updated_at', snapshot.updated_at
        ) from private.meo_aio_jsonld_snapshots snapshot
        where snapshot.store_id = store.id order by snapshot.created_at desc, snapshot.id desc limit 1
      )
    ) from api.stores store where store.id = p_store_id
  );
end;
$$;

revoke execute on function
  api.internal_meo_geo_grid_access(uuid, uuid),
  api.internal_meo_geo_grid_enqueue(uuid, uuid, text, text, jsonb, jsonb, text, text, text, integer, text, boolean),
  api.internal_meo_geo_grid_claim(integer, text, integer),
  api.internal_meo_geo_grid_prepare(uuid, uuid, integer, text),
  api.internal_meo_geo_grid_settle(uuid, uuid, text, text, timestamptz, text, integer, integer),
  api.internal_meo_geo_grid_list(uuid, uuid),
  api.internal_meo_geo_grid_detail(uuid, uuid, uuid),
  private.meo_geo_grid_summary(private.meo_geo_grid_runs),
  api.internal_meo_local_audit_inputs(uuid, uuid)
from public, anon, authenticated;
grant execute on function
  api.internal_meo_geo_grid_access(uuid, uuid),
  api.internal_meo_geo_grid_enqueue(uuid, uuid, text, text, jsonb, jsonb, text, text, text, integer, text, boolean),
  api.internal_meo_geo_grid_claim(integer, text, integer),
  api.internal_meo_geo_grid_prepare(uuid, uuid, integer, text),
  api.internal_meo_geo_grid_settle(uuid, uuid, text, text, timestamptz, text, integer, integer),
  api.internal_meo_geo_grid_list(uuid, uuid),
  api.internal_meo_geo_grid_detail(uuid, uuid, uuid),
  private.meo_geo_grid_summary(private.meo_geo_grid_runs),
  api.internal_meo_local_audit_inputs(uuid, uuid)
to service_role;
