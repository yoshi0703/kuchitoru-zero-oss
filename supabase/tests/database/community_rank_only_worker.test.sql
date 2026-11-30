begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data)
values ('fd990000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'synthetic-rank-worker@example.test', '{}', '{}');
insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, status, google_place_id)
values ('fd990000-0000-4000-8000-000000000010', 'fd990000-0000-4000-8000-000000000001',
  1, 'synthetic-rank-worker', 'Synthetic Worker', 'draft', 'SyntheticRkWorker1');

-- The old scheduler would see an eligible GBP store and connection.
update private.zero_feature_rollouts set configured_state = 'available', kill_switch = false, release_at = null
where feature_key = 'gbp_insights';
insert into private.meo_provider_connections (
  store_id, provider, credential_ciphertext, credential_iv, key_version, status, expires_at, location_name
) values
  ('fd990000-0000-4000-8000-000000000010', 'google_business', repeat('q', 24), repeat('s', 16), 1, 'active',
    statement_timestamp() + interval '1 day', 'accounts/synthetic/locations/synthetic'),
  ('fd990000-0000-4000-8000-000000000010', 'dataforseo', repeat('r', 24), repeat('t', 16), 1, 'active', null, null);

set local role service_role;
select is(api.internal_meo_worker_enqueue_due()->>'gbp_insights_sync', '0', 'the old scheduler cannot enqueue GBP work');
select is((select count(*) from private.integration_jobs
  where job_type = 'gbp_insights_sync' and store_id = 'fd990000-0000-4000-8000-000000000010'), 0::bigint,
  'the scheduler creates no GBP rows even with an eligible fixture');

insert into private.integration_jobs (id, store_id, job_type, dedupe_key_hash, payload, status, available_at,
  processing_stage, claim_token, lease_expires_at)
values
  ('fd990000-0000-4000-8000-000000000020', 'fd990000-0000-4000-8000-000000000010',
    'gbp_insights_sync', repeat('1', 64), '{}', 'queued', statement_timestamp(), null, null, null),
  ('fd990000-0000-4000-8000-000000000021', 'fd990000-0000-4000-8000-000000000010',
    'gbp_insights_sync', repeat('2', 64), '{}', 'processing', statement_timestamp(), 'execute',
    'fd990000-0000-4000-8000-000000000022', statement_timestamp() + interval '2 minutes');
select is(api.internal_meo_worker_claim_due(), '[]'::jsonb, 'the old queue RPC does not claim a GBP job');
select throws_ok($$select api.internal_meo_worker_prepare_job(
    'fd990000-0000-4000-8000-000000000021', 'fd990000-0000-4000-8000-000000000022')$$,
  'P0001', 'WORKER_CLAIM_INVALID_OR_EXPIRED', 'even a GBP lease cannot obtain provider credentials');
select ok(not has_function_privilege('service_role',
    'api.internal_meo_worker_complete_insights(uuid,uuid,date,date,jsonb,text)', 'execute'),
  'the dormant GBP completion RPC is unavailable to the worker role');

create temp table single_rank as
select (api.internal_meo_reserve_rank_measurement(
  'fd990000-0000-4000-8000-000000000001', 'fd990000-0000-4000-8000-000000000010', repeat('3', 64), repeat('4', 64),
  'synthetic rank keyword', 'SyntheticRkWorker1')->>'job_id')::uuid as id;
select is(api.internal_meo_mark_rank_submitted(
  (select id from single_rank), 'fd990000-0000-4000-8000-000000000001', 'fd990000-0000-4000-8000-000000000010',
  'synthetic-rank-worker-task')->>'status', 'provider_submitted', 'legacy rank submission can still be recorded');
update private.integration_jobs set available_at = statement_timestamp() - interval '1 second' where id in (select id from single_rank);

select is(api.internal_meo_geo_grid_set_budget(
  'fd990000-0000-4000-8000-000000000001', 'fd990000-0000-4000-8000-000000000010', 10000)->>'dailyUsdMicros',
  '10000', 'the grid still uses the owner budget');
select is(api.internal_meo_geo_grid_enqueue(
  'fd990000-0000-4000-8000-000000000001', 'fd990000-0000-4000-8000-000000000010', repeat('5',64), repeat('6',64),
  '{"keyword":"synthetic grid","size":3,"spacingM":500,"latitude":10,"longitude":-20,"source":"dataforseo_google_maps_organic"}',
  (select jsonb_agg(jsonb_build_object('row', y, 'column', x, 'latitude', 10 - y * 0.005, 'longitude', -20 + x * 0.005))
   from generate_series(0, 2) y cross join generate_series(0, 2) x),
  'SyntheticRkWorker1', 'synthetic-quote', 'synthetic-quote', 1000, 'Synthetic tariff', true)->>'replayed',
  'false', 'the budgeted grid can still be queued');

create temp table ranks as select value as job from jsonb_array_elements(api.internal_meo_claim_due_rank_jobs(2, 'rank-only-fixture', 120));
create temp table grids as select value as job from jsonb_array_elements(api.internal_meo_geo_grid_claim(2, 'rank-only-fixture', 120));
select is((select count(*) from ranks), 1::bigint, 'legacy rank claim excludes other jobs');
select is((select job->>'provider_task_id' from ranks), 'synthetic-rank-worker-task', 'legacy rank claim keeps the provider task');
select is((select count(*) from grids), 2::bigint, 'grid uses its separate bounded claim');
select ok((select api.internal_meo_worker_prepare_job((job->>'job_id')::uuid, (job->>'claim_token')::uuid)
  ->'dataforseo_connection'->>'provider' = 'dataforseo' from ranks), 'legacy rank can still prepare without GBP');
select ok((select bool_and(api.internal_meo_geo_grid_prepare((job->>'job_id')::uuid, (job->>'claim_token')::uuid,
  1000, 'Synthetic tariff') ? 'connection') from grids), 'budgeted grid claims still prepare');

reset role;
select * from finish();
rollback;
