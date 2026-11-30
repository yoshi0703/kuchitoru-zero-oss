begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

insert into auth.users (id, email)
values ('fd980000-0000-4000-8000-000000000001', 'worker-reliability@example.test');
insert into api.stores (id, owner_id, public_slug, name, google_place_id)
values ('fd980000-0000-4000-8000-000000000010', 'fd980000-0000-4000-8000-000000000001',
  'worker-reliability-fixture', 'Synthetic worker fixture', 'SyntheticRkWorker1');
insert into private.meo_provider_connections (
  store_id, provider, credential_ciphertext, credential_iv, key_version, status
) values ('fd980000-0000-4000-8000-000000000010', 'dataforseo', repeat('q', 24), repeat('s', 16), 1, 'active');

create temp table reliability_rank as
select (api.internal_meo_reserve_rank_measurement(
  'fd980000-0000-4000-8000-000000000001', 'fd980000-0000-4000-8000-000000000010',
  repeat('3',64), repeat('4',64), 'synthetic rank', 'SyntheticRkWorker1')->>'job_id')::uuid as id;
select api.internal_meo_mark_rank_submitted(
  (select id from reliability_rank), 'fd980000-0000-4000-8000-000000000001',
  'fd980000-0000-4000-8000-000000000010', 'synthetic-worker-task');
update private.integration_jobs set available_at = clock_timestamp() - interval '1 second'
where id in (select id from reliability_rank);

select api.internal_meo_geo_grid_set_budget(
  'fd980000-0000-4000-8000-000000000001', 'fd980000-0000-4000-8000-000000000010', 50000);
select api.internal_meo_geo_grid_enqueue(
  'fd980000-0000-4000-8000-000000000001', 'fd980000-0000-4000-8000-000000000010',
  repeat('5',64), repeat('6',64),
  '{"keyword":"synthetic grid","size":3,"spacingM":500,"latitude":10,"longitude":-20,"source":"dataforseo_google_maps_organic"}',
  (select jsonb_agg(jsonb_build_object('row', y, 'column', x, 'latitude', 10 - y * 0.005,
    'longitude', -20 + x * 0.005)) from generate_series(0,2) y cross join generate_series(0,2) x),
  'SyntheticRkWorker1', 'synthetic-quote', 'synthetic-quote', 1000, 'Synthetic tariff', true);

set local role service_role;
create temp table first_rank_lease as
select (value->>'job_id')::uuid id, (value->>'claim_token')::uuid token
from jsonb_array_elements(api.internal_meo_claim_due_rank_jobs(25, 'reliability-worker-a', 30));
select is((select count(*) from first_rank_lease), 1::bigint, 'worker A claims the submitted rank task');
select ok((select lease_expires_at >= statement_timestamp() + interval '55 seconds'
  from private.integration_jobs where id = (select id from first_rank_lease)), 'a short caller lease is raised past the run budget');
select is(jsonb_array_length(api.internal_meo_geo_grid_claim(25, 'reliability-worker-a', 30)), 3,
  'worker A can hold four total claims across both queues');
select is(jsonb_array_length(api.internal_meo_geo_grid_claim(25, 'reliability-worker-b', 30)), 2,
  'worker B can claim only the remaining shared provider slots');
select is(jsonb_array_length(api.internal_meo_geo_grid_claim(25, 'reliability-worker-b', 30)), 0,
  'the shared provider cap also covers overlapping invocations');

update private.integration_jobs set lease_expires_at = clock_timestamp() - interval '1 second'
where id = (select id from first_rank_lease);
create temp table next_rank_lease as
select (value->>'job_id')::uuid id, (value->>'claim_token')::uuid token, value->>'provider_task_id' task
from jsonb_array_elements(api.internal_meo_claim_due_rank_jobs(25, 'reliability-worker-b', 30));
select is((select task from next_rank_lease), 'synthetic-worker-task', 'only the same accepted provider task can be polled');
select isnt((select token from next_rank_lease), (select token from first_rank_lease), 'reclaim rotates the token');
select throws_ok($$select api.internal_meo_fail_rank_job(id, token, 'SYNTHETIC', false,
    statement_timestamp() + interval '1 minute') from first_rank_lease$$,
  'P0001', 'WORKER_CLAIM_INVALID_OR_EXPIRED', 'old worker cannot reschedule the replacement lease');
select throws_ok($$select api.internal_meo_complete_rank_job(id, token, null,
    statement_timestamp(), array[]::text[]) from first_rank_lease$$,
  'P0001', 'WORKER_CLAIM_INVALID_OR_EXPIRED', 'old worker cannot settle the replacement lease');

update private.integration_jobs set attempt_count = max_attempts, lease_expires_at = clock_timestamp() - interval '1 second'
where id = (select id from next_rank_lease);
select is(api.internal_meo_claim_due_rank_jobs(25, 'reliability-worker-b', 30), '[]'::jsonb,
  'an expired final attempt cannot be claimed again');
select is((select status from private.integration_jobs where id = (select id from next_rank_lease)),
  'dead_letter', 'expired final attempt reaches a terminal state with its measurement');
reset role;

select ok(not has_function_privilege('authenticated', 'private.meo_dataforseo_claim_limit(integer,text)', 'execute'),
  'only the worker service can use the admission gate');
select * from finish();
rollback;
