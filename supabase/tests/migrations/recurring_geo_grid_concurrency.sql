-- Run on a disposable local migrated database as a database administrator.
-- The worker/owner sessions use a local socket and require no provider connection.
\set ON_ERROR_STOP on
set search_path = extensions, public, api, private;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();

begin;
insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data)
values ('fc000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'synthetic-race@example.test', '{}', '{}');
insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, status, google_place_id)
values ('fc000000-0000-4000-8000-000000000010', 'fc000000-0000-4000-8000-000000000001',
  1, 'synthetic-grid-race', 'Synthetic race fixture', 'draft', 'SyntheticRacePlace');
insert into private.meo_provider_connections (store_id, provider, credential_ciphertext, credential_iv, key_version, status)
values ('fc000000-0000-4000-8000-000000000010', 'dataforseo', repeat('q', 24), repeat('s', 16), 1, 'active');
select api.internal_meo_geo_grid_set_budget(
  'fc000000-0000-4000-8000-000000000001', 'fc000000-0000-4000-8000-000000000010', 15000);
select api.internal_meo_geo_grid_schedule_enable(
  'fc000000-0000-4000-8000-000000000001', 'fc000000-0000-4000-8000-000000000010',
  repeat('a',64), repeat('b',64), '{"keyword":"synthetic race","size":3,"spacingM":500,"source":"dataforseo_google_maps_organic"}',
  (select jsonb_agg(jsonb_build_object('row', r, 'column', c, 'latitude', 10-r*0.005, 'longitude',-20+c*0.005))
    from generate_series(0, 2) r cross join generate_series(0, 2) c),
  'SyntheticRacePlace', repeat('c',64), repeat('c',64), 1000, 'Synthetic concurrency tariff',
  'daily', clock_timestamp() + interval '4 days', 2, true, true);
update private.meo_geo_grid_schedules set
  authorized_at = clock_timestamp() - interval '24 hours 1 minute',
  next_occurrence_at = clock_timestamp() - interval '1 minute'
where store_id = 'fc000000-0000-4000-8000-000000000010';
commit;

select dblink_connect('worker_1', format('dbname=%L user=postgres', current_database()));
select dblink_connect('worker_2', format('dbname=%L user=postgres', current_database()));
select dblink_exec('worker_1', 'set statement_timeout = 10000');
select dblink_exec('worker_2', 'set statement_timeout = 10000');
create temp table worker_two as select pid from dblink('worker_2', 'select pg_backend_pid()') as worker(pid integer);
create function pg_temp.is_blocked(p_pid integer) returns boolean language plpgsql as $$
begin
  for attempt in 1..40 loop
    if cardinality(pg_blocking_pids(p_pid)) > 0 then return true; end if;
    perform pg_sleep(0.025);
  end loop;
  return false;
end;
$$;

select dblink_exec('worker_1', 'begin');
select is((select reserved from dblink('worker_1',
  $$select api.internal_meo_geo_grid_schedule_due(5, 1000, 'Synthetic concurrency tariff')$$) as attempt(reserved integer)),
  1, 'first concurrent worker reserves the occurrence');
select is((select reserved from dblink('worker_2',
  $$select api.internal_meo_geo_grid_schedule_due(5, 1000, 'Synthetic concurrency tariff')$$) as attempt(reserved integer)),
  0, 'concurrent tick cannot reserve while the first transaction is pending');
select dblink_exec('worker_1', 'commit');
select is((select reserved from dblink('worker_2',
  $$select api.internal_meo_geo_grid_schedule_due(5, 1000, 'Synthetic concurrency tariff')$$) as attempt(reserved integer)),
  0, 'retry after commit cannot reserve the same occurrence');
select is((select count(*)::int from private.meo_geo_grid_runs where store_id = 'fc000000-0000-4000-8000-000000000010'),
  1, 'two workers record one reservation');

create temp table race_queries as
select n, format($$select api.internal_meo_geo_grid_recurring_authorize_dispatch(%L, %L, 1000, 'Synthetic concurrency tariff')$$,
  job->>'job_id', job->>'claim_token') as authorize_query,
  api.internal_meo_geo_grid_recurring_prepare((job->>'job_id')::uuid, (job->>'claim_token')::uuid, 1000, 'Synthetic concurrency tariff') as prepared
from jsonb_array_elements(api.internal_meo_geo_grid_claim(2, 'synthetic-race-worker', 180)) with ordinality as claim(job,n);
select is((select count(*)::int from race_queries where prepared ? 'connection'), 2, 'two points are prepared');

select dblink_exec('worker_1', 'begin');
select is((select permit->>'allowed' from dblink('worker_1', (select authorize_query from race_queries where n = 1)) as result(permit jsonb)),
  'true', 'first contender gets the recurring dispatch permit');
select dblink_send_query('worker_2', (select authorize_query from race_queries where n = 1));
select ok(pg_temp.is_blocked((select pid from worker_two)), 'second permit attempt waits on the first transaction');
select dblink_exec('worker_1', 'commit');
select is((select permit->>'reason' from dblink_get_result('worker_2') as result(permit jsonb)),
  'GRID_SUBMISSION_UNKNOWN', 'a concurrent claim replay cannot authorize another paid submit');
select count(*) from dblink_get_result('worker_2') as result(permit jsonb);

select dblink_exec('worker_1', 'begin');
select is((select receipt->>'stopReason' from dblink('worker_1', format(
  $$select api.internal_meo_geo_grid_schedule_disable(
    'fc000000-0000-4000-8000-000000000001', 'fc000000-0000-4000-8000-000000000010', %L)$$,
  (select id from private.meo_geo_grid_schedules where store_id = 'fc000000-0000-4000-8000-000000000010'))) as result(receipt jsonb)),
  'GRID_SCHEDULE_REVOKED', 'the owner revokes in a separate transaction');
select dblink_send_query('worker_2', (select authorize_query from race_queries where n = 2));
select ok(pg_temp.is_blocked((select pid from worker_two)), 'dispatch waits for the durable owner decision');
select dblink_exec('worker_1', 'commit');
select is((select permit->>'reason' from dblink_get_result('worker_2') as result(permit jsonb)),
  'GRID_SCHEDULE_REVOKED', 'a revoke that wins the lock blocks a concurrent paid dispatch');
select count(*) from dblink_get_result('worker_2') as result(permit jsonb);
select is((select count(*)::int from private.meo_geo_grid_points point
  join private.meo_geo_grid_runs run on run.id = point.run_id
  where run.store_id = 'fc000000-0000-4000-8000-000000000010' and point.recurring_dispatch_authorized_at is not null),
  1, 'only one dispatch permit was persisted across both races');

select dblink_disconnect('worker_1');
select dblink_disconnect('worker_2');
delete from api.stores where id = 'fc000000-0000-4000-8000-000000000010';
delete from private.zero_meo_organizations where owner_id = 'fc000000-0000-4000-8000-000000000001';
delete from auth.users where id = 'fc000000-0000-4000-8000-000000000001';
select * from finish();
