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
  1, 'synthetic-grid-fixture', 'Unverified store settings', 'draft', 'SyntheticPlace001'),
  ('fd000000-0000-4000-8000-000000000020', 'fd000000-0000-4000-8000-000000000003',
  1, 'synthetic-other-fixture', 'Other store settings', 'draft', 'SyntheticPlace002');
insert into private.zero_meo_store_members (organization_id, store_id, user_id, role)
select organization_id, store_id, 'fd000000-0000-4000-8000-000000000002', 'analyst'
from private.zero_meo_store_workspaces where store_id = 'fd000000-0000-4000-8000-000000000010';
insert into private.meo_provider_connections (
  store_id, provider, credential_ciphertext, credential_iv, key_version, status
) values ('fd000000-0000-4000-8000-000000000010', 'dataforseo', repeat('q', 24), repeat('s', 16), 1, 'active'),
  ('fd000000-0000-4000-8000-000000000020', 'dataforseo', repeat('r', 24), repeat('t', 16), 1, 'active');
insert into private.meo_gbp_profiles (store_id, profile, source)
values ('fd000000-0000-4000-8000-000000000010', '{"name":"QUARANTINED_GBP","phone":"0300001234"}', 'google_business'),
  ('fd000000-0000-4000-8000-000000000020', '{"name":"QUARANTINED_OTHER_MANUAL"}', 'manual');
insert into private.meo_aio_jsonld_snapshots (store_id, schema_type, document, validation_errors, status)
values ('fd000000-0000-4000-8000-000000000010', 'LocalBusiness',
  '{"@context":"https://schema.org","@type":"LocalBusiness","name":"QUARANTINED_JSONLD"}', '[]', 'valid');

create function pg_temp.enqueue_grid(
  p_actor uuid default 'fd000000-0000-4000-8000-000000000001', p_key text default 'a',
  p_request text default 'b', p_quote text default 'quoted', p_current text default 'quoted',
  p_rate integer default 1234, p_enabled boolean default true, p_size integer default 3,
  p_store uuid default 'fd000000-0000-4000-8000-000000000010',
  p_target text default 'SyntheticPlace001', p_competitor text default 'SyntheticRival01'
) returns jsonb language sql as $$
  select api.internal_meo_geo_grid_enqueue(
    p_actor, p_store, repeat(p_key, 64), repeat(p_request, 64),
    jsonb_strip_nulls(jsonb_build_object('keyword', 'synthetic search', 'size', p_size, 'spacingM', 500,
      'latitude', 10, 'longitude', -20, 'source', 'dataforseo_google_maps_organic', 'competitorPlaceId', p_competitor)),
    (select jsonb_agg(jsonb_build_object('row', row_index, 'column', col_index,
      'latitude', 10 - row_index * 0.005, 'longitude', -20 + col_index * 0.005))
      from generate_series(0, p_size - 1) row_index cross join generate_series(0, p_size - 1) col_index),
    p_target, p_quote, p_current, p_rate, 'Synthetic modeled tariff', p_enabled
  );
$$;

select ok(not has_table_privilege('authenticated', 'private.meo_geo_grid_points', 'select'), 'points are server-only');
select ok(not has_function_privilege('anon', 'api.internal_meo_geo_grid_claim(integer,text,integer)', 'execute'),
  'anonymous role cannot claim jobs');
select ok(not has_function_privilege('authenticated', 'api.internal_meo_local_audit_inputs(uuid,uuid)', 'execute'),
  'authenticated clients cannot call the audit RPC directly');

select ok(not has_any_column_privilege('service_role', 'private.meo_gbp_profiles', 'select'),
  'service role lost direct profile table and column reads');
select ok(not has_any_column_privilege('service_role', 'private.meo_aio_jsonld_snapshots', 'select'),
  'service role lost direct snapshot table and column reads');
select ok(not has_table_privilege('authenticated', 'private.meo_local_audit_first_party', 'select'),
  'attested evidence is reachable through scoped RPCs only');
select ok(not has_function_privilege('authenticated',
  'api.internal_meo_local_audit_save(uuid,uuid,uuid,jsonb,jsonb,boolean,boolean,timestamptz,text,text)', 'execute'),
  'authenticated clients cannot spoof the audit save actor through the Data API');

create function pg_temp.save_audit(
  p_actor uuid default 'fd000000-0000-4000-8000-000000000001',
  p_store uuid default 'fd000000-0000-4000-8000-000000000010',
  p_verified boolean default false, p_attested boolean default true,
  p_revision uuid default null, p_key text default 'a', p_request text default 'b',
  p_settings_version timestamptz default null
) returns jsonb language sql as $$
  select api.internal_meo_local_audit_save(p_actor, p_store, p_revision, '{"phone":"0300009876"}',
    '{"@type":"LocalBusiness","telephone":"0300009876"}', p_verified, p_attested,
    coalesce(p_settings_version, (select updated_at from api.stores where id = p_store)),
    repeat(p_key, 64), repeat(p_request, 64));
$$;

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
  'fd000000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000010'),
  '{"canEdit":false,"record":null,"settingsVersion":null,"settingsToConfirm":null}'::jsonb, 'quarantined GBP and JSON-LD are invisible before first-party entry');
select is(api.internal_meo_local_audit_inputs(
  'fd000000-0000-4000-8000-000000000003', 'fd000000-0000-4000-8000-000000000020')->>'record',
  null::text, 'a manual label in the other store does not establish provenance');
select is(api.internal_meo_local_audit_inputs(
  'fd000000-0000-4000-8000-000000000001', 'fd000000-0000-4000-8000-000000000010')->'settingsToConfirm',
  '{"name":"Unverified store settings","address":null,"website":null}'::jsonb,
  'only the owner receives the exact store settings to attest to');
select throws_ok($$select pg_temp.save_audit(p_actor => 'fd000000-0000-4000-8000-000000000002')$$,
  'P0001', 'AUDIT_OWNER_REQUIRED', 'analysts cannot attest first-party evidence');
select throws_ok($$select pg_temp.save_audit(p_store => 'fd000000-0000-4000-8000-000000000020')$$,
  'P0001', 'STORE_ACCESS_DENIED', 'the owner of one store cannot write in another');
select throws_ok($$select pg_temp.save_audit(p_attested => false)$$,
  'P0001', 'AUDIT_ATTESTATION_REQUIRED', 'missing explicit attestation fails closed');
create temp table audit_first as select pg_temp.save_audit() as result;
select is((select result #>> '{record,nap,phone}' from audit_first),
  '0300009876', 'new owner-entered NAP persists');
select is((select result #>> '{record,jsonLd,telephone}' from audit_first),
  '0300009876', 'new owner-supplied JSON-LD persists');
select is((select result #> '{record,attestedSettings}' from audit_first),
  '{}'::jsonb, 'unverified store fields do not enter the audit');
select ok((select result #>> '{record,provenance,basis}' = 'owner_attestation'
  and result #>> '{record,provenance,firstParty}' is null
  and result #>> '{record,provenance,source}' = 'owner_attested_audit'
  and result #>> '{record,provenance,timestamp}' is not null from audit_first),
  'database generates provenance for the attested input');
select is(pg_temp.save_audit() #>> '{record,revision}', (select result #>> '{record,revision}' from audit_first),
  'exact replays retain the attested revision');
select throws_ok($$select pg_temp.save_audit(p_request => 'c')$$,
  'P0001', 'IDEMPOTENCY_KEY_REUSED', 'changed replay cannot replace evidence');
select throws_ok($$select pg_temp.save_audit(p_key => 'c')$$,
  'P0001', 'AUDIT_REVISION_CONFLICT', 'stale forms cannot overwrite first-party evidence');
select throws_ok($$select pg_temp.save_audit(p_verified => true, p_key => 'c',
  p_revision => (select (result #>> '{record,revision}')::uuid from audit_first),
  p_settings_version => '2000-01-01 UTC')$$,
  'P0001', 'AUDIT_SETTINGS_CHANGED', 'stale settings cannot be attested by a saved form');
select is(pg_temp.save_audit(p_verified => true, p_key => 'c',
  p_revision => (select (result #>> '{record,revision}')::uuid from audit_first)) #>> '{record,attestedSettings,name}',
  'Unverified store settings', 'store fields only enter after explicit owner verification');
update api.stores set name = 'New store settings' where id = 'fd000000-0000-4000-8000-000000000010';
select is(api.internal_meo_local_audit_inputs(
  'fd000000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000010') #> '{record,attestedSettings}',
  '{}'::jsonb, 'changing a verified value invalidates that value');
select is(api.internal_meo_local_audit_inputs(
  'fd000000-0000-4000-8000-000000000003', 'fd000000-0000-4000-8000-000000000020')->>'record',
  null::text, 'evidence is never reused in the other store');
select throws_ok($$select pg_temp.enqueue_grid(p_current => null, p_rate => null)$$,
  'P0001', 'GRID_TARIFF_UNAVAILABLE', 'tariff missing blocks enqueuing');
select throws_ok($$select pg_temp.enqueue_grid(p_quote => 'stale')$$,
  'P0001', 'GRID_QUOTE_CHANGED', 'quote changes require a new preview');
select throws_ok($$select pg_temp.enqueue_grid(p_enabled => false)$$,
  'P0001', 'GRID_WORKER_DISABLED', 'disabled scheduler blocks enqueuing');
select throws_ok($$select pg_temp.enqueue_grid()$$,
  'P0001', 'GRID_BUDGET_REQUIRED', 'tariff alone does not authorize a paid run');
select throws_ok($$select api.internal_meo_geo_grid_set_budget(
  'fd000000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000010', 30000)$$,
  'P0001', 'GRID_OWNER_REQUIRED', 'only the selected store owner can change the cap');
select is(api.internal_meo_geo_grid_set_budget(
  'fd000000-0000-4000-8000-000000000001', 'fd000000-0000-4000-8000-000000000010', 30000)->>'dailyUsdMicros',
  '30000', 'owner cap is stored in exact micros');
select throws_ok($$select pg_temp.enqueue_grid(p_competitor => 'SyntheticPlace001')$$,
  'P0001', 'INVALID_GRID_COMPETITOR', 'a competitor cannot duplicate the target');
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
update private.meo_geo_grid_runs set budget_reserved = false;
select is((select api.internal_meo_geo_grid_prepare(id, token, 1234, 'Synthetic modeled tariff')->>'reason'
  from geo_ordered where n = 1), 'GRID_BUDGET_UNRESERVED', 'previously unbudgeted jobs cannot begin a paid dispatch');
update private.meo_geo_grid_runs set budget_reserved = true;
select ok((select api.internal_meo_geo_grid_prepare(id, token, 1234, 'Synthetic modeled tariff') ? 'connection'
  from geo_ordered where n = 1), 'worker acquires the owner BYOK connection and records dispatch');
select is((select api.internal_meo_geo_grid_prepare(id, token, 1234, 'Synthetic modeled tariff')->>'reason'
  from geo_ordered where n = 1), 'GRID_SUBMISSION_UNKNOWN', 'same paid claim cannot dispatch twice');
select throws_ok($$select api.internal_meo_geo_grid_settle(id, token, 'retry_scheduled', 'GRID_PROVIDER_THROTTLED',
  statement_timestamp() + interval '2 minutes') from geo_ordered where n = 1$$,
  'P0001', 'INVALID_GRID_RETRY', 'database rejects a retry of a potentially charged POST after 429');
select is((select api.internal_meo_geo_grid_settle(id, token, 'attention_required', 'GRID_SUBMISSION_THROTTLED_UNKNOWN',
  statement_timestamp() + interval '2 minutes') from geo_ordered where n = 1),
  'attention_required', 'submit throttle is terminal and gives the run a cooldown');
select ok((select dispatch_started_at is not null from private.meo_geo_grid_points point
  join geo_ordered on point.job_id = geo_ordered.id where n = 1),
  'ambiguous paid dispatch keeps its marker');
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
select is((select api.internal_meo_geo_grid_settle((job->>'job_id')::uuid, (job->>'claim_token')::uuid,
  'retry_scheduled', 'GRID_PROVIDER_THROTTLED', statement_timestamp() + interval '2 minutes') from poll_claim),
  'retry_scheduled', 'a 429 on the read-only poll can retry');
update private.meo_geo_grid_runs set blocked_until = null;
update private.integration_jobs set available_at = statement_timestamp() - interval '1 second'
where provider_task_id = 'synthetic-task-02';
truncate poll_claim;
insert into poll_claim
select value from jsonb_array_elements(api.internal_meo_geo_grid_claim(1, 'synthetic-grid-worker', 30));
select is((select job->>'provider_task_id' from poll_claim), 'synthetic-task-02',
  'poll retry uses the same provider task ID');
select is((select status from private.integration_jobs join geo_ordered on integration_jobs.id = geo_ordered.id where n = 1),
  'attention_required', 'an ambiguous POST is still terminal after the cooldown');
select is((select api.internal_meo_geo_grid_complete((job->>'job_id')::uuid, (job->>'claim_token')::uuid,
   null, 7, 4) from poll_claim), 'completed', 'empty rank records the poll observation');
select ok((select observed_at is not null and position is null and organic_results = 4
  from private.meo_geo_grid_points where job_id = (select (job->>'job_id')::uuid from poll_claim)),
  'no synthetic rank is stored when the target was not observed');

select is((select competitor_position from private.meo_geo_grid_points
  where job_id = (select (job->>'job_id')::uuid from poll_claim)), 7, 'same provider observation records the competitor');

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
update private.meo_geo_grid_points set observed_at = statement_timestamp(), position = 5, organic_results = 7, competitor_position = 9
where job_id in (select id from private.integration_jobs where provider_task_id = 'synthetic-task-followup');
create temp table geo_details as select api.internal_meo_geo_grid_detail(
  'fd000000-0000-4000-8000-000000000002', 'fd000000-0000-4000-8000-000000000010', id
) as detail from private.meo_geo_grid_runs where key_hash = repeat('d', 64);
select is((select point->>'change' from geo_details, jsonb_array_elements(detail->'points') point where point->>'position' = '5'),
  '3', 'only matching locations with observed ranks produce a delta');
select is((select count(*)::int from geo_details, jsonb_array_elements(detail->'points') point where point->>'change' is null),
  8, 'unmeasured points keep their deltas unknown');
select is((select point->>'competitorChange' from geo_details, jsonb_array_elements(detail->'points') point where point->>'position' = '5'),
  '-2', 'two observed competitor ranks produce a signed comparison');
select is((select point->>'previousProviderTaskId' from geo_details, jsonb_array_elements(detail->'points') point
  where point->>'position' = '5'), 'synthetic-task-02', 'comparison retains the underlying prior task');
update private.integration_jobs set status = 'failed' where status = 'queued';
select throws_ok($$select pg_temp.enqueue_grid(p_key => 'e', p_size => 7)$$,
  'P0001', 'GRID_DAILY_LIMIT', 'previous reservations count toward the store point budget');
select throws_ok($$select pg_temp.enqueue_grid(p_key => 'e', p_size => 4)$$,
  'P0001', 'INVALID_GRID_PLAN', 'unsupported dimensions are rejected');
select throws_ok($$select pg_temp.enqueue_grid(p_key => 'e')$$,
  'P0001', 'GRID_BUDGET_LIMIT', 'completed and failed repeated requests count toward modeled spend');
select throws_ok($$select api.internal_meo_geo_grid_set_budget(
  'fd000000-0000-4000-8000-000000000001', 'fd000000-0000-4000-8000-000000000010', 22000)$$,
  'P0001', 'GRID_BUDGET_BELOW_RESERVED', 'budget edits cannot undercut existing reservations');
select throws_ok($$select pg_temp.enqueue_grid(p_actor => 'fd000000-0000-4000-8000-000000000003',
  p_store => 'fd000000-0000-4000-8000-000000000020', p_target => 'SyntheticPlace002', p_competitor => null)$$,
  'P0001', 'GRID_BUDGET_REQUIRED', 'the other store does not inherit the first cap');
select is(api.internal_meo_geo_grid_set_budget(
  'fd000000-0000-4000-8000-000000000003', 'fd000000-0000-4000-8000-000000000020', 11106)->>'reservedUsdMicros',
  '0', 'the other store has independent reservations');
select is(pg_temp.enqueue_grid(p_actor => 'fd000000-0000-4000-8000-000000000003',
  p_store => 'fd000000-0000-4000-8000-000000000020', p_target => 'SyntheticPlace002', p_competitor => null)->>'replayed',
  'false', 'a quote that exactly fits the other store cap is accepted with no competitor');
reset role;

select * from finish();
rollback;
