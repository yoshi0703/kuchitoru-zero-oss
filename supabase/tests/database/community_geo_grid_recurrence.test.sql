begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data) values
  ('fa000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'schedule-owner@example.test', '{}', '{}'),
  ('fa000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'schedule-reader@example.test', '{}', '{}'),
  ('fa000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'schedule-other@example.test', '{}', '{}');
insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, status, google_place_id) values
  ('fa000000-0000-4000-8000-000000000010', 'fa000000-0000-4000-8000-000000000001', 1,
    'synthetic-schedule', 'Synthetic schedule store', 'draft', 'SyntheticSchedule01'),
  ('fa000000-0000-4000-8000-000000000020', 'fa000000-0000-4000-8000-000000000003', 1,
    'synthetic-other-schedule', 'Synthetic other store', 'draft', 'SyntheticSchedule02');
insert into private.zero_meo_store_members (organization_id, store_id, user_id, role)
select organization_id, store_id, 'fa000000-0000-4000-8000-000000000002', 'analyst'
from private.zero_meo_store_workspaces where store_id = 'fa000000-0000-4000-8000-000000000010';
insert into private.meo_provider_connections (store_id, provider, credential_ciphertext, credential_iv, key_version, status)
select id, 'dataforseo', repeat('q', 24), repeat('s', 16), 1, 'active'
from api.stores where id in ('fa000000-0000-4000-8000-000000000010', 'fa000000-0000-4000-8000-000000000020');

create function pg_temp.spec() returns jsonb language sql as $$
  select '{"keyword":"synthetic search","size":3,"spacingM":500,"latitude":10,"longitude":-20,"source":"dataforseo_google_maps_organic"}'::jsonb;
$$;
create function pg_temp.points() returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('row', row_index, 'column', column_index,
    'latitude', 10 - row_index * 0.005, 'longitude', -20 + column_index * 0.005))
  from generate_series(0, 2) row_index cross join generate_series(0, 2) column_index;
$$;
create function pg_temp.enable_schedule(
  p_actor uuid default 'fa000000-0000-4000-8000-000000000001',
  p_store uuid default 'fa000000-0000-4000-8000-000000000010',
  p_target text default 'SyntheticSchedule01',
  p_key text default 'a', p_request text default 'b', p_frequency text default 'daily',
  p_expiry timestamptz default clock_timestamp() + interval '20 days',
  p_runs integer default 1, p_consent boolean default true, p_quote text default repeat('c', 64)
) returns jsonb language sql as $$
  select api.internal_meo_geo_grid_schedule_enable(p_actor, p_store, repeat(p_key, 64), repeat(p_request, 64),
    pg_temp.spec(), pg_temp.points(), p_target, p_quote, repeat('c', 64), 1000, 'Synthetic tariff',
    p_frequency, p_expiry, p_runs, p_consent, true);
$$;
create function pg_temp.enable_other(p_key text) returns jsonb language sql as $$
  select pg_temp.enable_schedule('fa000000-0000-4000-8000-000000000003',
    'fa000000-0000-4000-8000-000000000020', 'SyntheticSchedule02', p_key => p_key, p_runs => 3);
$$;

select ok(not has_table_privilege('authenticated', 'private.meo_geo_grid_schedules', 'select'),
  'consent is server-only');
select ok(not has_function_privilege('authenticated', 'api.internal_meo_geo_grid_schedule_disable(uuid,uuid,uuid)', 'execute'),
  'clients cannot spoof the actor or revoke through the Data API');
select ok(not has_function_privilege('anon', 'api.internal_meo_geo_grid_schedule_due(integer,integer,text)', 'execute'),
  'only the worker service role can reserve a due occurrence');

set local role service_role;
select is(api.internal_meo_geo_grid_schedule_get(
  'fa000000-0000-4000-8000-000000000001', 'fa000000-0000-4000-8000-000000000010'),
  null::jsonb, 'recurrence is off until a grant exists');
select throws_ok($$select pg_temp.enable_schedule(p_consent => false)$$,
  'P0001', 'GRID_SCHEDULE_CONSENT_REQUIRED', 'explicit owner consent is required');
select throws_ok($$select pg_temp.enable_schedule(p_actor => 'fa000000-0000-4000-8000-000000000002')$$,
  'P0001', 'GRID_OWNER_REQUIRED', 'an analyst cannot authorize charges');
select throws_ok($$select api.internal_meo_geo_grid_schedule_get(
  'fa000000-0000-4000-8000-000000000003', 'fa000000-0000-4000-8000-000000000010')$$,
  'P0001', 'GRID_OWNER_REQUIRED', 'an outsider cannot read another store grant');
select throws_ok($$select pg_temp.enable_schedule()$$, 'P0001', 'GRID_BUDGET_REQUIRED',
  'an authorization needs a configured store budget');
select api.internal_meo_geo_grid_set_budget(
  'fa000000-0000-4000-8000-000000000001', 'fa000000-0000-4000-8000-000000000010', 18000);
select api.internal_meo_geo_grid_set_budget(
  'fa000000-0000-4000-8000-000000000003', 'fa000000-0000-4000-8000-000000000020', 15000);
select throws_ok($$select pg_temp.enable_schedule(p_quote => repeat('d',64))$$,
  'P0001', 'GRID_QUOTE_CHANGED', 'only the exact current quote can be authorized');
select throws_ok($$select pg_temp.enable_schedule(p_frequency => 'hourly')$$,
  'P0001', 'INVALID_GRID_SCHEDULE', 'unsupported frequencies fail');
select throws_ok($$select pg_temp.enable_schedule(p_runs => 31)$$,
  'P0001', 'INVALID_GRID_SCHEDULE', 'consent has a hard reservation cap');
select throws_ok($$select pg_temp.enable_schedule(p_expiry => clock_timestamp() + interval '12 hours')$$,
  'P0001', 'INVALID_GRID_SCHEDULE', 'consent must extend beyond the first occurrence');

create temp table schedule_receipt as select pg_temp.enable_schedule() as value;
select is((select value->>'status' from schedule_receipt), 'enabled', 'owner explicitly enables a schedule');
select is(pg_temp.enable_schedule()->>'id', (select value->>'id' from schedule_receipt), 'authorization retry is idempotent');
select throws_ok($$select pg_temp.enable_schedule(p_request => 'e')$$,
  'P0001', 'IDEMPOTENCY_KEY_REUSED', 'changed replay cannot replace consent');
select throws_ok($$select pg_temp.enable_schedule(p_key => 'e')$$,
  'P0001', 'GRID_SCHEDULE_ALREADY_ENABLED', 'multiple active grants per store are rejected');
select is(api.internal_meo_geo_grid_schedule_due(10, 1000, 'Synthetic tariff'), 0, 'approval never reserves an immediate run');

create temp table due_occurrence as
select clock_timestamp() - interval '1 minute' as value;
update private.meo_geo_grid_schedules set
  authorized_at = (select value from due_occurrence) - interval '24 hours',
  next_occurrence_at = (select value from due_occurrence)
where store_id = 'fa000000-0000-4000-8000-000000000010';
select is(api.internal_meo_geo_grid_schedule_due(10, 1000, 'Synthetic tariff'), 1, 'first due occurrence reserves work');
select is(api.internal_meo_geo_grid_schedule_due(10, 1000, 'Synthetic tariff'), 0, 'repeated ticks do not reserve again');
select is((select count(*)::int from private.meo_geo_grid_runs where occurrence_at = (select value from due_occurrence)),
  1, 'one occurrence produces exactly one persistent reservation');
select is((select count(*)::int from private.meo_geo_grid_points), 9, 'existing grid reservation creates nine points');
select is(api.internal_meo_geo_grid_schedule_get(
  'fa000000-0000-4000-8000-000000000001', 'fa000000-0000-4000-8000-000000000010')->>'status',
  'limit_reached', 'one reservation consumes the configured maximum');
select is(api.internal_meo_geo_grid_get_budget(
  'fa000000-0000-4000-8000-000000000001', 'fa000000-0000-4000-8000-000000000010')->>'reservedUsdMicros',
  '9000', 'recurring jobs reserve against the existing daily ledger');

create temp table claims as
select (value->>'job_id')::uuid id, (value->>'claim_token')::uuid token, row_number() over () n,
  (value->>'recurring')::boolean recurring
from jsonb_array_elements(api.internal_meo_geo_grid_claim_with_schedule(3, 'synthetic-recurrence-worker', 180));
select ok((select count(*) = 3 and bool_and(recurring) from claims), 'production claims mark only recurring jobs for the new permit path');
select is((select api.internal_meo_geo_grid_prepare(id, token, 1000, 'Synthetic tariff')->>'reason'
  from claims where n = 1), 'GRID_SUBMISSION_UNKNOWN', 'legacy workers quarantine without receiving a credential');
select ok((select bool_and(api.internal_meo_geo_grid_recurring_prepare(id, token, 1000, 'Synthetic tariff') ? 'connection')
  from claims), 'current worker can prepare recurring points');
select is((select api.internal_meo_geo_grid_recurring_authorize_dispatch(id, token, 1000, 'Synthetic tariff')->>'allowed'
  from claims where n = 1), 'true', 'last reserved run can acquire a live one-shot dispatch permit');
select is((select api.internal_meo_geo_grid_recurring_authorize_dispatch(id, token, 1000, 'Synthetic tariff')->>'reason'
  from claims where n = 1), 'GRID_SUBMISSION_UNKNOWN', 'same job cannot acquire the permit twice');
select is((select api.internal_meo_geo_grid_settle(id, token, 'provider_submitted', p_task_id => 'synthetic-task')
  from claims where n = 1), 'provider_submitted', 'persist the provider receipt');
select throws_ok(format($$select api.internal_meo_geo_grid_schedule_disable(%L, %L, %L)$$,
  'fa000000-0000-4000-8000-000000000003', 'fa000000-0000-4000-8000-000000000020',
  (select value->>'id' from schedule_receipt)), 'P0001', 'GRID_SCHEDULE_NOT_FOUND',
  'an owner cannot disable another store grant by ID');

reset role;
update private.zero_feature_rollouts set kill_switch = true where feature_key = 'meo_rank';
set local role service_role;
select is(api.internal_meo_geo_grid_schedule_disable(
  'fa000000-0000-4000-8000-000000000001', 'fa000000-0000-4000-8000-000000000010',
  (select (value->>'id')::uuid from schedule_receipt))->>'stopReason',
  'GRID_SCHEDULE_REVOKED', 'owner can disable even when the rollout is paused');
reset role;
update private.zero_feature_rollouts set kill_switch = false where feature_key = 'meo_rank';
set local role service_role;
select is((select api.internal_meo_geo_grid_recurring_authorize_dispatch(id, token, 1000, 'Synthetic tariff')->>'reason'
  from claims where n = 2), 'GRID_SCHEDULE_REVOKED', 'disable blocks an already prepared but unpermitted point');
select is(pg_temp.enable_schedule()->>'status', 'stopped', 'retrying the original authorization cannot reactivate it');
update private.integration_jobs set lease_expires_at = clock_timestamp() - interval '1 second'
  where id = (select id from claims where n = 3);
update private.integration_jobs set available_at = clock_timestamp() - interval '1 second'
  where id = (select id from claims where n = 1);
create temp table recovered_claims as
select value from jsonb_array_elements(api.internal_meo_geo_grid_claim(10, 'synthetic-restart-worker', 180));
select is((select status from private.integration_jobs where id = (select id from claims where n = 3)),
  'attention_required', 'recovery never repeats a submit with a durable marker');
select is((select value->>'stage' from recovered_claims where value->>'job_id' = (select id::text from claims where n = 1)),
  'poll', 'a known provider receipt can still be polled after revoke');
select ok((select api.internal_meo_geo_grid_prepare((value->>'job_id')::uuid, (value->>'claim_token')::uuid,
    1000, 'Synthetic tariff') ? 'connection'
  from recovered_claims where value->>'job_id' = (select id::text from claims where n = 1)),
  'read-only poll retains normal connection checks');
select is((select api.internal_meo_geo_grid_complete((value->>'job_id')::uuid, (value->>'claim_token')::uuid, null, null, 0)
  from recovered_claims where value->>'job_id' = (select id::text from claims where n = 1)),
  'completed', 'a poll can settle genuine no-rank evidence');
select ok((select position is null and observed_at is not null and organic_results = 0
  from private.meo_geo_grid_points where job_id = (select id from claims where n = 1)),
  'recurrence never fabricates an organic rank');

create temp table other_grant as select pg_temp.enable_other('a') as value;
select is(api.internal_meo_geo_grid_schedule_due(10, 1000, 'Changed reference'), 0,
  'tariff reference drift stops consent even before the first occurrence');
select is(api.internal_meo_geo_grid_schedule_get(
  'fa000000-0000-4000-8000-000000000003', 'fa000000-0000-4000-8000-000000000020')->>'stopReason',
  'GRID_TARIFF_CHANGED', 'tariff stop is durable');
select is(api.internal_meo_geo_grid_schedule_due(10, 1000, 'Synthetic tariff'), 0,
  'returning to the old tariff does not reactivate consent');
select is(pg_temp.enable_other('b')->>'status', 'enabled', 'an owner may grant fresh consent');
select is(api.internal_meo_geo_grid_schedule_disable(
  'fa000000-0000-4000-8000-000000000003', 'fa000000-0000-4000-8000-000000000020',
  (select (value->>'id')::uuid from other_grant))->>'status',
  'stopped', 'retrying disable for the old ID leaves replacement consent alone');

update private.meo_geo_grid_schedules set authorized_at = clock_timestamp() - interval '97 hours',
  next_occurrence_at = clock_timestamp() - interval '73 hours'
where store_id = 'fa000000-0000-4000-8000-000000000020' and stopped_at is null;
select is(api.internal_meo_geo_grid_schedule_due(10, 1000, 'Synthetic tariff'), 0, 'outage outside the recovery window is skipped');
select is((select last_result from private.meo_geo_grid_schedules
  where store_id = 'fa000000-0000-4000-8000-000000000020' and stopped_at is null),
  'GRID_SCHEDULE_WINDOW_MISSED', 'downtime skip advances the schedule without a catch-up burst');

select api.internal_meo_geo_grid_enqueue(
  'fa000000-0000-4000-8000-000000000003', 'fa000000-0000-4000-8000-000000000020',
  repeat('e', 64), repeat('f', 64), pg_temp.spec(), pg_temp.points(), 'SyntheticSchedule02', repeat('c',64),
  repeat('c',64), 1000, 'Synthetic tariff', true);
update private.integration_jobs set status = 'failed'
  where store_id = 'fa000000-0000-4000-8000-000000000020' and job_type = 'geo_grid_point';
update private.meo_geo_grid_schedules set next_occurrence_at = clock_timestamp() - interval '1 minute'
  where store_id = 'fa000000-0000-4000-8000-000000000020' and stopped_at is null;
select is(api.internal_meo_geo_grid_schedule_due(10, 1000, 'Synthetic tariff'), 0, 'manual spend blocks a recurring reservation at the shared budget cap');
select is((select last_result from private.meo_geo_grid_schedules
  where store_id = 'fa000000-0000-4000-8000-000000000020' and stopped_at is null),
  'GRID_BUDGET_LIMIT', 'budget block is recorded without creating a charge');
select is((select count(*)::int from private.meo_geo_grid_runs where store_id = 'fa000000-0000-4000-8000-000000000020'),
  1, 'only the one-off reservation exists');

select api.internal_meo_geo_grid_set_budget(
  'fa000000-0000-4000-8000-000000000003', 'fa000000-0000-4000-8000-000000000020', 20000);
update private.meo_geo_grid_schedules set next_occurrence_at = clock_timestamp() - interval '30 seconds'
  where store_id = 'fa000000-0000-4000-8000-000000000020' and stopped_at is null;
select is(api.internal_meo_geo_grid_schedule_due(10, 1000, 'Synthetic tariff'), 1, 'a later occurrence fits the new cap');
-- The worker cap can leave older, revoked fixture points queued. Keep this
-- claim focused on the new occurrence so it tests tariff drift after prepare.
update private.integration_jobs set available_at = clock_timestamp() + interval '1 hour'
  where store_id = 'fa000000-0000-4000-8000-000000000010' and job_type = 'geo_grid_point'
    and status in ('queued', 'retry_scheduled');
create temp table tariff_claim as
select (value->>'job_id')::uuid id, (value->>'claim_token')::uuid token, (value->>'store_id')::uuid store_id
from jsonb_array_elements(api.internal_meo_geo_grid_claim(1, 'synthetic-tariff-worker', 180));
select is((select store_id from tariff_claim), 'fa000000-0000-4000-8000-000000000020'::uuid,
  'the tariff-drift claim belongs to fixture store B');
select ok((select api.internal_meo_geo_grid_recurring_prepare(id, token, 1000, 'Synthetic tariff') ? 'connection'
  from tariff_claim), 'the original price still passes initial preparation');
select is((select api.internal_meo_geo_grid_recurring_authorize_dispatch(id, token, 1001, 'Synthetic tariff')->>'reason'
  from tariff_claim), 'GRID_TARIFF_CHANGED', 'price drift after preparation blocks the final paid permit');
select ok((select recurring_dispatch_authorized_at is null
  from private.meo_geo_grid_points where job_id = (select id from tariff_claim)),
  'tariff drift creates no dispatch permit');
select is((select stop_reason from private.meo_geo_grid_schedules where store_id = 'fa000000-0000-4000-8000-000000000020'
  and key_hash = repeat('b',64)), 'GRID_TARIFF_CHANGED', 'the final dispatch guard persists the tariff stop');

select * from finish();
rollback;
