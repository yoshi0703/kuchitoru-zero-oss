-- Forward correction for instances that already applied the first geo-grid migration.
revoke select on private.meo_gbp_profiles, private.meo_aio_jsonld_snapshots
  from public, anon, authenticated, service_role;
revoke select (store_id, profile, source, updated_at) on private.meo_gbp_profiles
  from public, anon, authenticated, service_role;
revoke select (id, store_id, document, status, validation_errors, created_at, updated_at)
  on private.meo_aio_jsonld_snapshots from public, anon, authenticated, service_role;

create table private.meo_local_audit_first_party (
  store_id uuid primary key references api.stores(id) on delete cascade,
  revision uuid not null default gen_random_uuid(),
  attested_by uuid not null references auth.users(id) on delete cascade,
  attested_at timestamptz not null default statement_timestamp(),
  nap jsonb not null check (jsonb_typeof(nap) = 'object' and octet_length(nap::text) <= 8192),
  jsonld jsonb check (jsonb_typeof(jsonld) = 'object' and octet_length(jsonld::text) <= 49152),
  settings_verified boolean not null,
  settings_snapshot jsonb not null check (jsonb_typeof(settings_snapshot) = 'object'),
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$')
);
alter table private.meo_local_audit_first_party enable row level security;
revoke all on private.meo_local_audit_first_party from public, anon, authenticated;
grant select, insert, update on private.meo_local_audit_first_party to service_role;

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

create function api.internal_meo_local_audit_save(
  p_actor_id uuid, p_store_id uuid, p_expected_revision uuid, p_nap jsonb, p_jsonld jsonb,
  p_verify_settings boolean, p_attested boolean, p_expected_settings_version timestamptz,
  p_key_hash text, p_request_hash text
) returns jsonb language plpgsql set search_path = '' as $$
declare
  v_store api.stores%rowtype;
  v_existing private.meo_local_audit_first_party%rowtype;
begin
  perform api.internal_zero_meo_workspace_authorize(p_actor_id, p_store_id);
  select * into v_store from api.stores
  where id = p_store_id and owner_id = p_actor_id and archived_at is null
  for update;
  if not found then raise exception 'AUDIT_OWNER_REQUIRED'; end if;

  select * into v_existing from private.meo_local_audit_first_party
  where store_id = p_store_id and attested_by = p_actor_id;
  if found and v_existing.key_hash = p_key_hash then
    if v_existing.request_hash is distinct from p_request_hash then raise exception 'IDEMPOTENCY_KEY_REUSED'; end if;
    return api.internal_meo_local_audit_inputs(p_actor_id, p_store_id);
  end if;
  if v_existing.revision is distinct from p_expected_revision then raise exception 'AUDIT_REVISION_CONFLICT'; end if;
  if p_attested is distinct from true then raise exception 'AUDIT_ATTESTATION_REQUIRED'; end if;
  if p_verify_settings and p_expected_settings_version is distinct from v_store.updated_at then
    raise exception 'AUDIT_SETTINGS_CHANGED';
  end if;
  if p_verify_settings is null or jsonb_typeof(p_nap) is distinct from 'object'
    or octet_length(p_nap::text) > 8192
    or (p_jsonld is not null and (jsonb_typeof(p_jsonld) is distinct from 'object' or octet_length(p_jsonld::text) > 49152))
    or p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$'
    or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
  then raise exception 'INVALID_AUDIT_INPUTS'; end if;
  if exists (
    select 1 from jsonb_each(p_nap) field
    where field.key not in ('name', 'address', 'phone', 'website')
      or jsonb_typeof(field.value) <> 'string'
      or char_length(btrim(field.value #>> '{}')) not between 1 and 2048
  ) then raise exception 'INVALID_AUDIT_INPUTS'; end if;

  insert into private.meo_local_audit_first_party (
    store_id, attested_by, nap, jsonld, settings_verified, settings_snapshot, key_hash, request_hash
  ) values (
    p_store_id, p_actor_id, p_nap, p_jsonld, p_verify_settings,
    case when p_verify_settings then jsonb_strip_nulls(jsonb_build_object(
      'name', v_store.name, 'address', v_store.address, 'website', v_store.website_url
    )) else '{}'::jsonb end, p_key_hash, p_request_hash
  )
  on conflict (store_id) do update set revision = gen_random_uuid(), attested_by = excluded.attested_by,
    attested_at = statement_timestamp(), nap = excluded.nap, jsonld = excluded.jsonld,
    settings_verified = excluded.settings_verified, settings_snapshot = excluded.settings_snapshot,
    key_hash = excluded.key_hash, request_hash = excluded.request_hash;

  return api.internal_meo_local_audit_inputs(p_actor_id, p_store_id);
end;
$$;

create table private.meo_geo_grid_store_budgets (
  store_id uuid primary key references api.stores(id) on delete cascade,
  set_by uuid not null references auth.users(id) on delete cascade,
  daily_usd_micros integer not null check (daily_usd_micros between 1 and 490000000)
);
alter table private.meo_geo_grid_store_budgets enable row level security;
revoke all on private.meo_geo_grid_store_budgets from public, anon, authenticated;
grant select, insert, update on private.meo_geo_grid_store_budgets to service_role;

create function private.meo_geo_grid_budget_status(p_store_id uuid, p_day date)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'dailyUsdMicros', (
      select budget.daily_usd_micros
      from private.meo_geo_grid_store_budgets budget join api.stores store on store.id = budget.store_id
      where budget.store_id = p_store_id and budget.set_by = store.owner_id
    ),
    'reservedUsdMicros', coalesce(sum(run.point_count::bigint * run.task_usd_micros), 0),
    'reservedPoints', coalesce(sum(run.point_count), 0), 'dailyPointLimit', 49
  )
  from private.meo_geo_grid_runs run
  where run.store_id = p_store_id and run.usage_date = p_day;
$$;

create function api.internal_meo_geo_grid_get_budget(p_actor_id uuid, p_store_id uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_access jsonb := api.internal_meo_geo_grid_access(p_actor_id, p_store_id);
begin
  return private.meo_geo_grid_budget_status(p_store_id, (statement_timestamp() at time zone 'Asia/Tokyo')::date)
    || jsonb_build_object('canSet', v_access -> 'canSubmit');
end;
$$;

create function api.internal_meo_geo_grid_set_budget(p_actor_id uuid, p_store_id uuid, p_daily_usd_micros integer)
returns jsonb language plpgsql set search_path = '' as $$
declare
  v_budget jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('community-geo-grid-enqueue', 0));
  v_budget := api.internal_meo_geo_grid_get_budget(p_actor_id, p_store_id);
  if v_budget ->> 'canSet' is distinct from 'true' then raise exception 'GRID_OWNER_REQUIRED'; end if;
  if p_daily_usd_micros is null or p_daily_usd_micros not between 1 and 490000000 then
    raise exception 'INVALID_GRID_BUDGET';
  end if;
  if p_daily_usd_micros < (v_budget ->> 'reservedUsdMicros')::bigint then
    raise exception 'GRID_BUDGET_BELOW_RESERVED';
  end if;
  insert into private.meo_geo_grid_store_budgets (store_id, set_by, daily_usd_micros)
  values (p_store_id, p_actor_id, p_daily_usd_micros)
  on conflict (store_id) do update set set_by = excluded.set_by, daily_usd_micros = excluded.daily_usd_micros;
  return api.internal_meo_geo_grid_get_budget(p_actor_id, p_store_id);
end;
$$;

-- Check the modeled spend inside the same transaction as the point reservations.
alter table private.meo_geo_grid_runs add column budget_reserved boolean not null default false;

create function private.meo_geo_grid_check_new_run()
returns trigger language plpgsql set search_path = '' as $$
declare
  v_budget jsonb;
  v_competitor text := new.specification ->> 'competitorPlaceId';
begin
  perform pg_advisory_xact_lock(hashtextextended('community-geo-grid-enqueue', 0));
  if new.specification ? 'competitorPlaceId' and (
    jsonb_typeof(new.specification -> 'competitorPlaceId') is distinct from 'string'
    or v_competitor !~ '^[A-Za-z0-9_-]{10,255}$' or v_competitor = new.target_place_id
  ) then raise exception 'INVALID_GRID_COMPETITOR'; end if;
  v_budget := private.meo_geo_grid_budget_status(new.store_id, new.usage_date);
  if v_budget ->> 'dailyUsdMicros' is null then raise exception 'GRID_BUDGET_REQUIRED'; end if;
  if (v_budget ->> 'reservedUsdMicros')::bigint + new.point_count::bigint * new.task_usd_micros
      > (v_budget ->> 'dailyUsdMicros')::bigint then
    raise exception 'GRID_BUDGET_LIMIT';
  end if;
  new.budget_reserved := true;
  return new;
end;
$$;
create trigger meo_geo_grid_check_new_run before insert on private.meo_geo_grid_runs
  for each row execute function private.meo_geo_grid_check_new_run();

alter table private.meo_geo_grid_points add column competitor_position integer
  check (competitor_position is null or (competitor_position >= 1 and competitor_position <= 100 and observed_at is not null and organic_results > 0));

create function api.internal_meo_geo_grid_complete(
  p_job_id uuid, p_claim_token uuid, p_position integer, p_competitor_position integer, p_organic_results integer
) returns text language plpgsql set search_path = '' as $$
begin
  perform api.internal_meo_geo_grid_settle(p_job_id, p_claim_token, 'completed',
    p_position => p_position, p_organic_results => p_organic_results);
  if p_competitor_position is not null then
    update private.meo_geo_grid_points point set competitor_position = p_competitor_position
    from private.meo_geo_grid_runs run
    where point.job_id = p_job_id and run.id = point.run_id and run.specification ? 'competitorPlaceId';
    if not found then raise exception 'INVALID_GRID_COMPETITOR'; end if;
  end if;
  return 'completed';
end;
$$;

revoke execute on function api.internal_meo_local_audit_save(uuid, uuid, uuid, jsonb, jsonb, boolean, boolean, timestamptz, text, text),
  api.internal_meo_geo_grid_get_budget(uuid, uuid), api.internal_meo_geo_grid_set_budget(uuid, uuid, integer),
  private.meo_geo_grid_budget_status(uuid, date), private.meo_geo_grid_check_new_run(),
  api.internal_meo_geo_grid_complete(uuid, uuid, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function api.internal_meo_local_audit_save(uuid, uuid, uuid, jsonb, jsonb, boolean, boolean, timestamptz, text, text),
  api.internal_meo_geo_grid_get_budget(uuid, uuid), api.internal_meo_geo_grid_set_budget(uuid, uuid, integer),
  private.meo_geo_grid_budget_status(uuid, date),
  api.internal_meo_geo_grid_complete(uuid, uuid, integer, integer, integer)
  to service_role;

create or replace function api.internal_meo_geo_grid_prepare(
  p_job_id uuid, p_claim_token uuid, p_task_usd_micros integer, p_tariff_reference text
) returns jsonb language plpgsql set search_path = '' as $$
declare
  v_job private.integration_jobs%rowtype;
  v_run private.meo_geo_grid_runs%rowtype;
  v_connection private.meo_provider_connections%rowtype;
  v_budget jsonb;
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
    if not v_run.budget_reserved then
      return jsonb_build_object('reason', 'GRID_BUDGET_UNRESERVED');
    end if;
    v_budget := private.meo_geo_grid_budget_status(v_run.store_id, v_run.usage_date);
    if v_budget ->> 'dailyUsdMicros' is null
      or (v_budget ->> 'reservedUsdMicros')::bigint > (v_budget ->> 'dailyUsdMicros')::bigint
    then
      return jsonb_build_object('reason', 'GRID_BUDGET_LIMIT');
    end if;
    update private.meo_geo_grid_points set dispatch_started_at = statement_timestamp()
    where job_id = p_job_id and dispatch_started_at is null;
    if not found then
      return jsonb_build_object('reason', 'GRID_SUBMISSION_UNKNOWN');
    end if;
  end if;

  return jsonb_build_object(
    'competitorPlaceId', v_run.specification ->> 'competitorPlaceId',
    'connection', jsonb_build_object(
      'provider', v_connection.provider, 'ciphertext', v_connection.credential_ciphertext,
      'iv', v_connection.credential_iv, 'keyVersion', v_connection.key_version
    )
  );
end;
$$;

create or replace function api.internal_meo_geo_grid_detail(p_actor_id uuid, p_store_id uuid, p_run_id uuid)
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
        'competitorPosition', point.competitor_position, 'previousCompetitorPosition', previous.competitor_position,
        'competitorChange', case when point.observed_at > previous.observed_at
          then previous.competitor_position - point.competitor_position end,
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
