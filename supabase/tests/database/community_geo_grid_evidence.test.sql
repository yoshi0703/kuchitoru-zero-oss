begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data)
values
  ('fd000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'synthetic-grid-owner@example.test', '{}', '{}'),
  ('fd000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'synthetic-grid-analyst@example.test', '{}', '{}'),
  ('fd000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'synthetic-grid-outsider@example.test', '{}', '{}');
insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, status, google_place_id)
values ('fd000000-0000-4000-8000-000000000010', 'fd000000-0000-4000-8000-000000000001',
  1, 'synthetic-grid-fixture', 'Synthetic Grid', 'draft', 'SyntheticPlace001');
insert into private.zero_meo_store_members (organization_id, store_id, user_id, role)
select organization_id, store_id, 'fd000000-0000-4000-8000-000000000002', 'analyst'
from private.zero_meo_store_workspaces where store_id = 'fd000000-0000-4000-8000-000000000010';
insert into private.meo_provider_connections (
  store_id, provider, credential_ciphertext, credential_iv, key_version, status
) values ('fd000000-0000-4000-8000-000000000010', 'dataforseo', repeat('q', 24), repeat('s', 16), 1, 'active');
insert into private.meo_gbp_profiles (store_id, profile, source)
values ('fd000000-0000-4000-8000-000000000010', '{"name":"Synthetic Grid"}', 'manual');
insert into private.meo_aio_jsonld_snapshots (store_id, schema_type, document, validation_errors, status)
values ('fd000000-0000-4000-8000-000000000010', 'LocalBusiness',
  '{"@context":"https://schema.org","@type":"LocalBusiness","name":"Synthetic Grid"}', '[]', 'valid');

create function pg_temp.enqueue_grid(
  p_actor uuid default 'fd000000-0000-4000-8000-000000000001', p_key text default 'a',
  p_request text default 'b', p_quote text default 'quoted', p_current text default 'quoted',
  p_rate integer default 1234, p_enabled boolean default true, p_size integer default 3
) returns jsonb language sql as $$
  select api.internal_meo_geo_grid_enqueue(
    p_actor, 'fd000000-0000-4000-8000-000000000010', repeat(p_key, 64), repeat(p_request, 64),
    jsonb_build_object('keyword', 'synthetic search', 'size', p_size, 'spacingM', 500,
      'latitude', 10, 'longitude', -20, 'source', 'dataforseo_google_maps_organic'),
    (select jsonb_agg(jsonb_build_object('row', row_index, 'column', col_index,
      'latitude', 10 - row_index * 0.005, 'longitude', -20 + col_index * 0.005))
      from generate_series(0, p_size - 1) row_index cross join generate_series(0, p_size - 1) col_index),
    'SyntheticPlace001', p_quote, p_current, p_rate, 'Synthetic modeled tariff', p_enabled
  );
$$;

select ok(not has_table_privilege('authenticated', 'private.meo_geo_grid_points', 'select'), 'points are server-only');
select ok(not has_function_privilege('anon', 'api.internal_meo_geo_grid_claim(integer,text,integer)', 'execute'),
  'anonymous role cannot claim jobs');
select ok(not has_function_privilege('authenticated', 'api.internal_meo_local_audit_inputs(uuid,uuid)', 'execute'),
  'authenticated clients cannot call the audit RPC directly');

set local role service_role;
select is(api.internal_meo_geo_grid_access(
  'fd000000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000010')->>'canSubmit',
  'false', 'analyst can preview with no spending authority');
select throws_ok($$select pg_temp.enqueue_grid('fd000000-0000-4000-8000-000000000002')$$,
  'P0001', 'GRID_OWNER_REQUIRED', 'analyst cannot enqueue paid work');
select throws_ok($$select api.internal_meo_geo_grid_list(
  'fd000000-0000-4000-8000-000000000003', 'fd000000-0000-4000-8000-000000000010')$$,
  'P0001', 'STORE_ACCESS_DENIED', 'outsider cannot read grid history');
select throws_ok($$select api.internal_meo_local_audit_inputs(
  'fd000000-0000-4000-8000-000000000003', 'fd000000-0000-4000-8000-000000000010')$$,
  'P0001', 'STORE_ACCESS_DENIED', 'outsider cannot read owned audit sources');
select is(api.internal_meo_local_audit_inputs(
  'fd000000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000010') #>> '{jsonLd,document,name}',
  'Synthetic Grid', 'auditor gets a saved JSON-LD snapshot with provenance');
select is(api.internal_meo_local_audit_inputs(
  'fd000000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000010') #>> '{profile,source}',
  'manual', 'auditor gets the saved profile input source');
select throws_ok($$select pg_temp.enqueue_grid(p_current => null, p_rate => null)$$,
  'P0001', 'GRID_TARIFF_UNAVAILABLE', 'tariff missing blocks enqueuing');
select throws_ok($$select pg_temp.enqueue_grid(p_quote => 'stale')$$,
  'P0001', 'GRID_QUOTE_CHANGED', 'quote changes require a new preview');
select throws_ok($$select pg_temp.enqueue_grid(p_enabled => false)$$,
  'P0001', 'GRID_WORKER_DISABLED', 'disabled scheduler blocks enqueuing');
select is(pg_temp.enqueue_grid()->>'replayed', 'false', 'first request reserves the run');
select is(pg_temp.enqueue_grid(p_current => null, p_rate => null)->>'replayed', 'true',
  'identical retry returns its run when the tariff is later unavailable');
select throws_ok($$select pg_temp.enqueue_grid(p_request => 'c')$$,
  'P0001', 'IDEMPOTENCY_KEY_REUSED', 'reused key with different request is rejected');
select throws_ok($$select pg_temp.enqueue_grid(p_key => 'd')$$,
  'P0001', 'GRID_ALREADY_RUNNING', 'store cannot queue overlapping runs');
select is((select count(*)::int from private.meo_geo_grid_points), 9, 'one job per grid point');
select is((select sum(point_count)::int from private.meo_geo_grid_runs), 9, 'only one budget reservation');
select is(api.internal_meo_geo_grid_list(
  'fd000000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000010') #>> '{0,tariff,totalUsdMicros}',
  '11106', 'readers see the modeled price');

create temp table geo_claims as
select value as job from jsonb_array_elements(api.internal_meo_geo_grid_claim(4, 'synthetic-grid-worker', 30));
select is((select count(*)::int from geo_claims), 4, 'worker claim is bounded');
select ok((select bool_and(job->>'stage' = 'submit') from geo_claims), 'new jobs require provider submission');
create temp view geo_ordered as
select (job->>'job_id')::uuid id, (job->>'claim_token')::uuid token, row_number() over () n from geo_claims;
select is((select api.internal_meo_geo_grid_prepare(id, token, null, null)->>'reason' from geo_ordered where n = 1),
  'GRID_TARIFF_CHANGED', 'worker rechecks the tariff prior to paid submission');
select ok((select api.internal_meo_geo_grid_prepare(id, token, 1234, 'Synthetic modeled tariff') ? 'connection'
  from geo_ordered where n = 1), 'worker acquires the owner BYOK connection and records dispatch');
select is((select api.internal_meo_geo_grid_prepare(id, token, 1234, 'Synthetic modeled tariff')->>'reason'
  from geo_ordered where n = 1), 'GRID_SUBMISSION_UNKNOWN', 'same paid claim cannot dispatch twice');
select is((select api.internal_meo_geo_grid_settle(id, token, 'retry_scheduled', 'GRID_PROVIDER_THROTTLED',
  statement_timestamp() + interval '2 minutes') from geo_ordered where n = 1),
  'retry_scheduled', 'a confirmed throttle can safely retry');
select is((select api.internal_meo_geo_grid_prepare(id, token, 1234, 'Synthetic modeled tariff')->>'reason'
  from geo_ordered where n = 2), 'GRID_COOLDOWN_ACTIVE', 'other points honor the run cooldown');
select is(jsonb_array_length(api.internal_meo_geo_grid_claim(4, 'synthetic-grid-worker', 30)), 0,
  'unclaimed points honor the run cooldown');

update private.meo_geo_grid_runs set blocked_until = null;
select ok((select api.internal_meo_geo_grid_prepare(id, token, 1234, 'Synthetic modeled tariff') ? 'connection'
  from geo_ordered where n = 2), 'other point can dispatch after cooldown');
select is((select api.internal_meo_geo_grid_settle(id, token, 'provider_submitted', p_task_id => 'synthetic-task-02')
  from geo_ordered where n = 2), 'provider_submitted', 'accepted task is recorded');
select ok((select api.internal_meo_geo_grid_prepare(id, token, 1234, 'Synthetic modeled tariff') ? 'connection'
  from geo_ordered where n = 3), 'a paid claim records a durable dispatch marker');
update private.integration_jobs set lease_expires_at = statement_timestamp() - interval '1 second'
where id in (select id from geo_ordered where n in (3,4));
update private.integration_jobs set available_at = statement_timestamp() - interval '1 second' where status = 'provider_submitted';
create temp table poll_claim as
select value as job from jsonb_array_elements(api.internal_meo_geo_grid_claim(1, 'synthetic-grid-worker', 30));
select is((select job->>'stage' from poll_claim), 'poll', 'provider task is polled instead of submitted again');
select is((select status from private.integration_jobs join geo_ordered on integration_jobs.id = geo_ordered.id where n = 3),
  'attention_required', 'ambiguous paid submission cannot be retried after the lease expires');
select is((select status from private.integration_jobs join geo_ordered on integration_jobs.id = geo_ordered.id where n = 4),
  'retry_scheduled', 'unstarted expired claim can retry safely');
select ok((select api.internal_meo_geo_grid_prepare((job->>'job_id')::uuid, (job->>'claim_token')::uuid, null, null)
  ? 'connection' from poll_claim), 'a previously paid task can be polled after removing the tariff');
select is((select api.internal_meo_geo_grid_settle((job->>'job_id')::uuid, (job->>'claim_token')::uuid, 'completed',
   p_position => null, p_organic_results => 4) from poll_claim), 'completed', 'empty rank records the poll observation');
select ok((select observed_at is not null and position is null and organic_results = 4
  from private.meo_geo_grid_points where job_id = (select (job->>'job_id')::uuid from poll_claim)),
  'no synthetic rank is stored when the target was not observed');

update private.integration_jobs set status = 'failed' where status in ('queued','retry_scheduled');
update private.meo_geo_grid_runs set created_at = statement_timestamp() - interval '1 day';
update private.meo_geo_grid_points set observed_at = statement_timestamp() - interval '23 hours', position = 8
where observed_at is not null;
select is(pg_temp.enqueue_grid(p_key => 'd')->>'replayed', 'false', 'a follow-up measurement can be queued');
update private.integration_jobs set status = 'completed', provider_task_id = 'synthetic-task-followup'
where status = 'queued' and id in (
  select point.job_id from private.meo_geo_grid_points point join private.meo_geo_grid_runs run on run.id = point.run_id
  where run.key_hash = repeat('d', 64)
  and (point.row_index, point.column_index) in (
    select row_index, column_index from private.meo_geo_grid_points where position = 8
  )
);
update private.meo_geo_grid_points set observed_at = statement_timestamp(), position = 5, organic_results = 7
where job_id in (select id from private.integration_jobs where provider_task_id = 'synthetic-task-followup');
create temp table geo_details as select api.internal_meo_geo_grid_detail(
  'fd000000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000010', id
) as detail from private.meo_geo_grid_runs where key_hash = repeat('d', 64);
select is((select point->>'change' from geo_details, jsonb_array_elements(detail->'points') point where point->>'position' = '5'),
  '3', 'only matching locations with observed ranks produce a delta');
select is((select count(*)::int from geo_details, jsonb_array_elements(detail->'points') point where point->>'change' is null),
  8, 'unmeasured points keep their deltas unknown');
select is((select point->>'previousProviderTaskId' from geo_details, jsonb_array_elements(detail->'points') point
  where point->>'position' = '5'), 'synthetic-task-02', 'comparison retains the underlying prior task');
update private.integration_jobs set status = 'failed' where status = 'queued';
select throws_ok($$select pg_temp.enqueue_grid(p_key => 'e', p_size => 7)$$,
  'P0001', 'GRID_DAILY_LIMIT', 'previous reservations count toward the store point budget');
select throws_ok($$select pg_temp.enqueue_grid(p_key => 'e', p_size => 4)$$,
  'P0001', 'INVALID_GRID_PLAN', 'unsupported dimensions are rejected');
reset role;

select * from finish();
rollback;
