begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data)
values ('fb000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'synthetic-rollout-owner@example.test', '{}', '{}'),
  ('fb000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'synthetic-rollout-reader@example.test', '{}', '{}');
insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, status, google_place_id) values
  ('fb000000-0000-4000-8000-000000000010', 'fb000000-0000-4000-8000-000000000001', 1,
    'synthetic-prepared-rollout', 'Synthetic prepared grid', 'draft', 'SyntheticRollout01'),
  ('fb000000-0000-4000-8000-000000000020', 'fb000000-0000-4000-8000-000000000001', 2,
    'synthetic-due-rollout', 'Synthetic due grid', 'draft', 'SyntheticRollout02');
insert into private.meo_provider_connections (store_id, provider, credential_ciphertext, credential_iv, key_version, status)
select id, 'dataforseo', repeat('q', 24), repeat('s', 16), 1, 'active'
from api.stores where id in ('fb000000-0000-4000-8000-000000000010', 'fb000000-0000-4000-8000-000000000020');

create function pg_temp.grant_grid(p_store uuid, p_place text, p_key text default 'a')
returns jsonb language sql as $$
  select api.internal_meo_geo_grid_schedule_enable(
    'fb000000-0000-4000-8000-000000000001', p_store, repeat(p_key, 64), repeat('b', 64),
    '{"keyword":"synthetic rollout","size":3,"spacingM":500,"source":"dataforseo_google_maps_organic"}',
    (select jsonb_agg(jsonb_build_object('row', r, 'column', c, 'latitude', 10-r*0.005, 'longitude', -20+c*0.005))
      from generate_series(0, 2) r cross join generate_series(0, 2) c),
    p_place, repeat('c',64), repeat('c',64), 1000, 'Synthetic tariff',
    'daily', clock_timestamp() + interval '4 days', 2, true, true);
$$;
create function pg_temp.rank_state(p_state text, p_kill_switch boolean default false)
returns jsonb language sql as $$
  select api.internal_set_zero_feature_rollout(
    'meo_rank', p_state, null, 'owner_provider', p_kill_switch, 'synthetic-rollout-operator');
$$;
create function pg_temp.schedule(p_store uuid) returns jsonb language sql as $$
  select api.internal_meo_geo_grid_schedule_get('fb000000-0000-4000-8000-000000000001', p_store);
$$;

select ok(not has_function_privilege('authenticated', 'private.meo_geo_grid_current_rollout_epoch()', 'execute'),
  'the rollout epoch is server-only');
set local role service_role;
select pg_temp.rank_state('available');
select api.internal_meo_geo_grid_set_budget('fb000000-0000-4000-8000-000000000001',
  'fb000000-0000-4000-8000-000000000010', 20000);
select api.internal_meo_geo_grid_set_budget('fb000000-0000-4000-8000-000000000001',
  'fb000000-0000-4000-8000-000000000020', 20000);
select pg_temp.grant_grid('fb000000-0000-4000-8000-000000000010', 'SyntheticRollout01');
select pg_temp.grant_grid('fb000000-0000-4000-8000-000000000020', 'SyntheticRollout02');
update private.meo_geo_grid_schedules set authorized_at = clock_timestamp() - interval '25 hours',
  next_occurrence_at = clock_timestamp() - interval '1 minute'
where store_id = 'fb000000-0000-4000-8000-000000000010';
select is(api.internal_meo_geo_grid_schedule_due(5, 1000, 'Synthetic tariff'), 1, 'one occurrence is reserved before the pause');
create temp table prepared_claim as
select (value->>'job_id')::uuid id, (value->>'claim_token')::uuid token
from jsonb_array_elements(api.internal_meo_geo_grid_claim_with_schedule(1, 'synthetic-rollout-worker', 180));
select ok((select api.internal_meo_geo_grid_recurring_prepare(id, token, 1000, 'Synthetic tariff') ? 'connection'
  from prepared_claim), 'one point finishes preparation before the pause');

select pg_temp.rank_state('paused');
select is(pg_temp.schedule('fb000000-0000-4000-8000-000000000010')->>'status',
  'stopped', 'owner can read stopped status with Rank paused');
select is(pg_temp.schedule('fb000000-0000-4000-8000-000000000020')->>'nextOccurrenceAt',
  null::text, 'the paused grant has no next occurrence');
select throws_ok($$select pg_temp.grant_grid('fb000000-0000-4000-8000-000000000020', 'SyntheticRollout02', 'd')$$,
  'P0001', 'FEATURE_PAUSED', 'new authorization remains feature-gated during pause');
select throws_ok($$select api.internal_meo_geo_grid_schedule_get(
    'fb000000-0000-4000-8000-000000000002', 'fb000000-0000-4000-8000-000000000020')$$,
  'P0001', 'GRID_OWNER_REQUIRED', 'the independent read remains owner-only');
select pg_temp.rank_state('available');
-- No worker ran in the paused state.
select is(pg_temp.schedule('fb000000-0000-4000-8000-000000000010')->>'stopReason',
  'GRID_SCHEDULE_ROLLOUT_CHANGED', 'restoring Rank cannot reactivate the prior grant');
select is((select api.internal_meo_geo_grid_recurring_authorize_dispatch(id, token, 1000, 'Synthetic tariff')->>'reason'
  from prepared_claim), 'GRID_SCHEDULE_ROLLOUT_CHANGED', 'prepared paid dispatch is rejected after an unobserved pause');
select ok((select recurring_dispatch_authorized_at is null
  from private.meo_geo_grid_points where job_id = (select id from prepared_claim)), 'no paid permit was issued');

update private.meo_geo_grid_schedules set authorized_at = clock_timestamp() - interval '25 hours',
  next_occurrence_at = clock_timestamp() - interval '1 minute'
where store_id = 'fb000000-0000-4000-8000-000000000020';
select is(api.internal_meo_geo_grid_schedule_due(5, 1000, 'Synthetic tariff'), 0, 'restoration cannot silently reserve a missed grant');
select is((select count(*)::integer from private.meo_geo_grid_runs where store_id = 'fb000000-0000-4000-8000-000000000020'),
  0, 'no reservation was created for the second store');

select pg_temp.rank_state('hidden');
select is(api.internal_meo_geo_grid_schedule_disable(
  'fb000000-0000-4000-8000-000000000001', 'fb000000-0000-4000-8000-000000000020',
  (pg_temp.schedule('fb000000-0000-4000-8000-000000000020')->>'id')::uuid)->>'stopReason',
  'GRID_SCHEDULE_REVOKED', 'owner can explicitly revoke an invalidated grant while Rank is hidden');
select pg_temp.rank_state('available');
select is(pg_temp.grant_grid('fb000000-0000-4000-8000-000000000020', 'SyntheticRollout02', 'e')->>'status',
  'enabled', 'a fresh owner grant can start again after restoration');
select pg_temp.rank_state('available');
select is(pg_temp.schedule('fb000000-0000-4000-8000-000000000020')->>'status',
  'enabled', 'saving the same eligible rollout preserves fresh consent');
select pg_temp.rank_state('available', true);
select pg_temp.rank_state('available', false);
select is(pg_temp.schedule('fb000000-0000-4000-8000-000000000020')->>'stopReason',
  'GRID_SCHEDULE_ROLLOUT_CHANGED', 'a transient emergency kill switch is equally durable');

select * from finish();
rollback;
