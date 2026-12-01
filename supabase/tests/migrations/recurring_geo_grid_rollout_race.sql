-- Run on a disposable local migrated database as a database administrator.
-- Both contenders use the production RPC role on separate PostgreSQL connections.
\set ON_ERROR_STOP on
set search_path = extensions, public, api, private;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select plan(8);

insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data)
values ('fc100000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'synthetic-pause@example.test', '{}', '{}');

create function pg_temp.prepare_dispatch() returns text language plpgsql as $$
declare
  v_owner constant uuid := 'fc100000-0000-4000-8000-000000000001';
  v_store constant uuid := 'fc100000-0000-4000-8000-000000000010';
  v_tariff constant text := 'Synthetic rollout race tariff';
  v_job jsonb;
  v_prepared jsonb;
begin
  insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, status, google_place_id)
  values (v_store, v_owner, 1, 'synthetic-rollout-race', 'Synthetic rollout race', 'draft', 'SyntheticRacePlace');
  insert into private.meo_provider_connections (store_id, provider, credential_ciphertext, credential_iv, key_version, status)
  values (v_store, 'dataforseo', repeat('q', 24), repeat('s', 16), 1, 'active');
  perform api.internal_meo_geo_grid_set_budget(v_owner, v_store, 15000);
  perform api.internal_meo_geo_grid_schedule_enable(
    v_owner, v_store, repeat('a', 64), repeat('b', 64),
    '{"keyword":"synthetic rollout race","size":3,"spacingM":500,"source":"dataforseo_google_maps_organic"}',
    (select jsonb_agg(jsonb_build_object('row', r, 'column', c, 'latitude', 10-r*0.005, 'longitude', -20+c*0.005))
      from generate_series(0, 2) r cross join generate_series(0, 2) c),
    'SyntheticRacePlace', repeat('c', 64), repeat('c', 64), 1000, v_tariff,
    'daily', clock_timestamp() + interval '4 days', 2, true, true);
  update private.meo_geo_grid_schedules set
    authorized_at = clock_timestamp() - interval '24 hours 1 minute',
    next_occurrence_at = clock_timestamp() - interval '1 minute'
  where store_id = v_store;
  if api.internal_meo_geo_grid_schedule_due(1, 1000, v_tariff) <> 1 then
    raise exception 'Expected one synthetic reservation';
  end if;
  v_job := api.internal_meo_geo_grid_claim(1, 'synthetic-rollout-race-worker', 180)->0;
  v_prepared := api.internal_meo_geo_grid_recurring_prepare(
    (v_job->>'job_id')::uuid, (v_job->>'claim_token')::uuid, 1000, v_tariff);
  if v_prepared is null or not v_prepared ? 'connection' then
    raise exception 'Expected a prepared synthetic recurring point';
  end if;
  return format('select api.internal_meo_geo_grid_recurring_authorize_dispatch(%L, %L, 1000, %L)',
    v_job->>'job_id', v_job->>'claim_token', v_tariff);
end;
$$;

create function pg_temp.wait_for_blocker(p_waiting integer, p_holding integer)
returns boolean language plpgsql as $$
begin
  for attempt in 1..80 loop
    if p_holding = any(pg_blocking_pids(p_waiting)) then return true; end if;
    perform pg_sleep(0.025);
  end loop;
  return false;
end;
$$;

select dblink_connect('operator', format('dbname=%L user=postgres', current_database()));
select dblink_connect('worker', format('dbname=%L user=postgres', current_database()));
select dblink_exec('operator', 'set statement_timeout = 10000');
select dblink_exec('worker', 'set statement_timeout = 10000');
create temp table contenders as
select permitted.pid as worker_pid, paused.pid as operator_pid
from dblink('worker', 'select pg_backend_pid()') as permitted(pid integer)
cross join dblink('operator', 'select pg_backend_pid()') as paused(pid integer);
select dblink_exec('operator', 'set role service_role');
select dblink_exec('worker', 'set role service_role');

\set pause_sql 'select api.internal_set_zero_feature_rollout(''meo_rank'', ''paused'', null, ''owner_provider'', false, ''synthetic-pause-operator'')'
\set restore_sql 'select api.internal_set_zero_feature_rollout(''meo_rank'', ''available'', null, ''owner_provider'', false, ''synthetic-pause-operator'')'
select result->>'configured_state' from dblink('operator', :'restore_sql') as rollout(result jsonb);
create temp table dispatch_query as select pg_temp.prepare_dispatch() as query;

-- Pause writes first and stays uncommitted while the worker attempts authorization.
select dblink_exec('operator', 'begin');
select is((select result->>'configured_state' from dblink('operator', :'pause_sql') as rollout(result jsonb)),
  'paused', 'operator writes a Rank pause under its transaction lock');
select dblink_send_query('worker', (select query from dispatch_query));
select ok((select pg_temp.wait_for_blocker(worker_pid, operator_pid) from contenders),
  'a paid permit waits for the uncommitted Rank pause');
select dblink_exec('operator', 'commit');
select is((select permit->>'reason' from dblink_get_result('worker') as result(permit jsonb)),
  'GRID_SCHEDULE_ROLLOUT_CHANGED', 'a committed pause rejects the prepared point from the old grant');
select count(*) from dblink_get_result('worker') as result(permit jsonb);
select is((select count(*)::int from private.meo_geo_grid_points where recurring_dispatch_authorized_at is not null),
  0, 'pause-first ordering records zero paid permits');

-- Prepare a new grant after restoration so the inverse race starts with current consent.
delete from api.stores where id = 'fc100000-0000-4000-8000-000000000010';
select result->>'configured_state' from dblink('operator', :'restore_sql') as rollout(result jsonb);
update dispatch_query set query = pg_temp.prepare_dispatch();

-- The issued permit keeps the rollout lock until the worker commits.
select dblink_exec('worker', 'begin');
select ok((select permit->>'allowed' = 'true' and permit->>'validUntil' is not null
  from dblink('worker', (select query from dispatch_query)) as result(permit jsonb)),
  'worker-first ordering issues a time-bounded permit');
select dblink_send_query('operator', :'pause_sql');
select ok((select pg_temp.wait_for_blocker(operator_pid, worker_pid) from contenders),
  'the administrative pause waits for the permit transaction');
select dblink_exec('worker', 'commit');
select is((select result->>'configured_state' from dblink_get_result('operator') as rollout(result jsonb)),
  'paused', 'the waiting pause completes after the issued permit commits');
select count(*) from dblink_get_result('operator') as rollout(result jsonb);
select is((select count(*)::int from private.meo_geo_grid_points where recurring_dispatch_authorized_at is not null),
  1, 'the subsequent pause leaves the already-issued permit recorded');

select result->>'configured_state' from dblink('operator', :'restore_sql') as rollout(result jsonb);
select dblink_disconnect('operator');
select dblink_disconnect('worker');
delete from api.stores where id = 'fc100000-0000-4000-8000-000000000010';
delete from private.zero_meo_organizations where owner_id = 'fc100000-0000-4000-8000-000000000001';
delete from auth.users where id = 'fc100000-0000-4000-8000-000000000001';
select * from finish();
