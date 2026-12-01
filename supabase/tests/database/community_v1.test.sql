begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

select has_schema('api', 'Data API schema exists');
select has_schema('private', 'server-only schema exists');

select has_table('api', 'stores', 'stores are part of Community core');
select has_table('api', 'interview_sessions', 'interview sessions are part of Community core');
select has_table('api', 'interview_messages', 'interview messages are part of Community core');
select has_table('private', 'store_ai_provider_connections', 'owner provider credentials are stored server-side');
select has_table('private', 'meo_provider_connections', 'MEO provider credentials are stored server-side');
select has_table('private', 'zero_feature_rollouts', 'feature availability is stored server-side');
select has_table('private', 'store_runtime_limits', 'operational limits are stored without plan state');
select hasnt_table('private', 'ai_' || 'usage_events', 'Community does not persist installer-wide AI usage');
select hasnt_table('private', 'interview_monthly_' || 'usage', 'Community has no monthly interview quota ledger');
select hasnt_table('private', 'meo_instagram_' || 'settings', 'Community has no automatic posting settings');
select hasnt_column('private', 'service_usage', 'cost', 'provider cost is not persisted');
select hasnt_column('private', 'integration_jobs', 'provider_' || 'cost', 'rank job cost is not persisted');
select hasnt_column('api', 'interview_sessions', 'ai_' || 'quota_state', 'interview sessions have no installer quota state');
select hasnt_column('private', 'store_runtime_limits', 'plan_' || 'code', 'runtime limits are not a billing plan');

select is(
  (select count(*)::integer from private.zero_feature_rollouts),
  5,
  'all five Community capabilities are seeded'
);
select is(
  (
    select count(*)::integer
    from private.zero_feature_rollouts
    where configured_state = 'available' and not kill_switch
  ),
  5,
  'all Community capabilities are available by default'
);
select is(
  (
    select count(*)::integer
    from private.zero_feature_rollouts
    where execution_mode = 'owner_provider'
  ),
  2,
  'AI review replies and rank measurement use owner providers'
);
select is(
  (
    select count(*)::integer
    from private.zero_feature_rollouts
    where execution_mode = 'native'
  ),
  3,
  'non-AI Community capabilities run natively'
);

select ok(
  to_regprocedure('private.owner_exists(uuid)') is not null,
  'owner existence is the account gate'
);
select ok(
  to_regprocedure('api.internal_get_public_store(text)') is not null,
  'public store lookup is available'
);
select ok(
  to_regprocedure('api.internal_start_interview_session(uuid,uuid,text,text,text,text,text,timestamptz)') is not null,
  'public interview session creation is available'
);
select ok(
  to_regprocedure('api.internal_meo_reserve_ai_draft(uuid,uuid,text,text,integer,integer,text)') is not null,
  'owner-provider review draft reservation is available'
);
select ok(
  to_regprocedure('api.internal_meo_settle_ai_draft(uuid,text,text,text,text,text,jsonb)') is not null,
  'owner-provider draft settlement has no platform token metering parameters'
);
select ok(
  to_regprocedure('api.internal_meo_get_external_write_settings(uuid,uuid)') is not null
    and to_regprocedure('api.internal_meo_set_external_writes(uuid,uuid,boolean)') is not null,
  'external writes have an explicit owner-managed store gate'
);
select ok(
  to_regprocedure('api.internal_meo_claim_external_action(uuid,uuid,text,text,text)') is not null,
  'each confirmed external action is claimed and audited server-side'
);

select is(
  (
    select count(*)::integer
    from pg_class relation
    join pg_namespace namespace on namespace.oid = relation.relnamespace
    where namespace.nspname in ('api', 'private')
      and relation.relkind = 'r'
      and relation.relrowsecurity
  ),
  (
    select count(*)::integer
    from pg_class relation
    join pg_namespace namespace on namespace.oid = relation.relnamespace
    where namespace.nspname in ('api', 'private')
      and relation.relkind = 'r'
  ),
  'every Community table has row-level security enabled'
);
select ok(
  not has_schema_privilege('authenticated', 'private', 'USAGE'),
  'authenticated clients cannot use the private schema'
);
select ok(
  not has_schema_privilege('anon', 'api', 'USAGE'),
  'anonymous clients cannot call the Data API directly'
);
select ok(
  has_schema_privilege('service_role', 'private', 'USAGE'),
  'Edge Functions can use the private schema'
);

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
)
select
  '00000000-0000-0000-0000-000000000000'::uuid,
  role_user.id,
  'authenticated',
  'authenticated',
  role_user.email,
  '',
  statement_timestamp(),
  '{"provider":"email","providers":["email"]}'::jsonb,
  '{}'::jsonb,
  statement_timestamp(),
  statement_timestamp(),
  '', '', '', ''
from (values
  ('10000000-0000-4000-8000-000000000001'::uuid, 'owner-role-test@example.test'),
  ('10000000-0000-4000-8000-000000000002'::uuid, 'admin-role-test@example.test'),
  ('10000000-0000-4000-8000-000000000003'::uuid, 'editor-role-test@example.test'),
  ('10000000-0000-4000-8000-000000000004'::uuid, 'analyst-role-test@example.test')
) role_user(id, email);

insert into api.stores (
  id, owner_id, owner_store_slot, public_slug, name, status
) values (
  '10000000-0000-4000-8000-000000000010',
  '10000000-0000-4000-8000-000000000001',
  1,
  'external-write-role-test',
  'External Write Role Test',
  'draft'
);

insert into private.zero_meo_store_members (
  organization_id, store_id, user_id, role, created_by, updated_by
)
select
  workspace.organization_id,
  workspace.store_id,
  role_member.user_id,
  role_member.role,
  '10000000-0000-4000-8000-000000000001'::uuid,
  '10000000-0000-4000-8000-000000000001'::uuid
from private.zero_meo_store_workspaces workspace
cross join (values
  ('10000000-0000-4000-8000-000000000002'::uuid, 'admin'::text),
  ('10000000-0000-4000-8000-000000000003'::uuid, 'editor'::text),
  ('10000000-0000-4000-8000-000000000004'::uuid, 'analyst'::text)
) role_member(user_id, role)
where workspace.store_id = '10000000-0000-4000-8000-000000000010';

select throws_ok(
  $$select api.internal_meo_set_external_writes(
    '10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000010', true
  )$$,
  'P0001', 'GBP_POLICY_DISABLED',
  'owner cannot enable GBP external writes'
);

update private.zero_meo_store_workspaces set
  external_writes_enabled = true, approval_policy = 'two_person'
where store_id = '10000000-0000-4000-8000-000000000010';

select is(
  (api.internal_meo_get_external_write_settings(
    '10000000-0000-4000-8000-000000000003',
    '10000000-0000-4000-8000-000000000010'
  ) ->> 'can_execute')::boolean,
  false,
  'previously enabled settings do not permit a GBP write'
);
select is(
  (api.internal_zero_meo_workspace_authorize(
    '10000000-0000-4000-8000-000000000003',
    '10000000-0000-4000-8000-000000000010'
  ) ->> 'approval_required')::boolean,
  true,
  'synthetic editor is subject to two-person approval'
);
select throws_ok(
  format('select api.internal_meo_claim_external_action(%L, %L, %L, %L, %L)',
    actor, '10000000-0000-4000-8000-000000000010', action, repeat('1', 64), repeat('2', 64)),
  'P0001', 'GBP_POLICY_DISABLED',
  'GBP claim blocked for ' || actor || ' and ' || action
)
from (values
  ('10000000-0000-4000-8000-000000000001'),
  ('10000000-0000-4000-8000-000000000002'),
  ('10000000-0000-4000-8000-000000000003'),
  ('10000000-0000-4000-8000-000000000004')
) as actors(actor)
cross join (values ('review_reply'), ('gbp_post')) as actions(action);

select lives_ok(
  $$select api.internal_meo_set_external_writes(
    '10000000-0000-4000-8000-000000000002',
    '10000000-0000-4000-8000-000000000010', false
  )$$,
  'admin can clear an existing external write setting'
);

insert into private.meo_provider_connections (
  store_id, provider, credential_ciphertext, credential_iv, key_version,
  status, expires_at, location_name
) values (
  '10000000-0000-4000-8000-000000000010',
  'google_business', repeat('c', 24), repeat('i', 16), 1,
  'active', statement_timestamp() + interval '1 day',
  'accounts/test-account/locations/test-location'
);

select throws_ok(
  $$select api.internal_meo_get_connection(
    '10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000010', 'google_business'
  )$$,
  'P0001', 'GBP_POLICY_DISABLED',
  'saved GBP connection cannot be loaded for an API operation'
);
select is(
  api.internal_meo_get_connections(
    '10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000010'
  ) -> 0,
  '{"provider":"google_business","status":"active"}'::jsonb,
  'saved GBP connection exposes only local status for disconnection'
);

select throws_ok(
  $$select api.internal_meo_get_connection(
    '10000000-0000-4000-8000-000000000004',
    '10000000-0000-4000-8000-000000000010', 'google_business'
  )$$,
  'P0001', 'STORE_OPERATOR_REQUIRED',
  'analyst cannot use the saved provider connection'
);

insert into private.meo_review_inbox (
  store_id, provider, rating, review_text, reviewed_at
) values
  ('10000000-0000-4000-8000-000000000010', 'google_business', 5, 'synthetic tagged row', statement_timestamp()),
  ('10000000-0000-4000-8000-000000000010', 'manual', 4, 'synthetic unclassified row', statement_timestamp());

insert into private.meo_insight_snapshots (
  store_id, period_start, period_end, source, metrics
) values (
  '10000000-0000-4000-8000-000000000010', '2026-08-01', '2026-08-02',
  'google_business', '{"views":1}'::jsonb
);

insert into private.zero_meo_change_requests (
  id, organization_id, store_id, resource, action, payload, requested_by
)
select '10000000-0000-4000-8000-000000000011', organization_id, store_id,
  'insights', 'create', '{"source":"google_business","period_start":"2026-08-01","period_end":"2026-08-02","metrics":{"views":1}}',
  '10000000-0000-4000-8000-000000000003'
from private.zero_meo_store_workspaces
where store_id = '10000000-0000-4000-8000-000000000010';

insert into private.meo_gbp_profile_snapshots (
  id, store_id, source, profile
) values
  ('10000000-0000-4000-8000-000000000012', '10000000-0000-4000-8000-000000000010', 'google_business', '{"name":"synthetic GBP"}'),
  ('10000000-0000-4000-8000-000000000013', '10000000-0000-4000-8000-000000000010', 'manual', '{"name":"synthetic manual"}');
insert into private.meo_gbp_profile_snapshots (
  id, store_id, source, profile, base_snapshot_id
) values (
  '10000000-0000-4000-8000-000000000014', '10000000-0000-4000-8000-000000000010', 'restore',
  '{"name":"synthetic GBP"}', '10000000-0000-4000-8000-000000000012'
);

insert into private.meo_aio_citation_entries (
  store_id, source_name, source_type, consistency_status, url
) values
  ('10000000-0000-4000-8000-000000000010', 'Google Business Profile', 'directory', 'mismatch', null),
  ('10000000-0000-4000-8000-000000000010', 'Custom listing', 'map', 'mismatch', 'https://g.page/example'),
  ('10000000-0000-4000-8000-000000000010', 'Bing Places', 'map', 'mismatch', 'https://example.test/listing');

select is(
  api.internal_zero_meo_list('10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000010', 'aio_citations') -> 'items' -> 0 ->> 'source_name',
  'Bing Places', 'source projection preserves a non-GBP listing'
);
select is(
  jsonb_array_length(api.internal_zero_meo_list('10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000010', 'aio_citations') -> 'items'),
  1, 'GBP citation names and URLs are withheld before pagination'
);
select is(
  api.internal_zero_meo_workspace_snapshot('10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000010') -> 'counts' ->> 'citation_issues',
  '1', 'workspace totals exclude recognized GBP citation rows'
);
select throws_ok(
  $$select api.internal_zero_meo_mutate('10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000010', 'aio_citations', 'create', null,
    '{"source_name":"Other","source_type":"map","url":"https://maps.app.goo.gl/example"}')$$,
  'P0001', 'GBP_POLICY_DISABLED', 'generic storage rejects a known GBP source URL'
);

select throws_ok(
  $$select api.internal_zero_meo_list('10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000010', 'insights')$$,
  'P0001', 'GBP_POLICY_DISABLED', 'workspace SQL does not expose old GBP insights'
);
select throws_ok(
  $$select api.internal_zero_meo_list('10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000010', 'reviews')$$,
  'P0001', 'GBP_POLICY_DISABLED', 'workspace SQL does not expose old review rows'
);
select is(
  api.internal_zero_meo_list('10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000010', 'change_requests') -> 'items',
  '[]'::jsonb, 'workspace change list hides pending GBP payloads'
);
select is(
  api.internal_zero_meo_workspace_snapshot('10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000010') -> 'counts' ->> 'unread_reviews',
  '0', 'snapshot does not aggregate previous GBP or unclassified reviews'
);
select throws_ok(
  $$select api.internal_zero_meo_mutate('10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000010', 'change_requests', 'approve',
    '10000000-0000-4000-8000-000000000011')$$,
  'P0001', 'GBP_POLICY_DISABLED', 'older pending GBP mutation cannot be applied'
);
select ok(not has_function_privilege('authenticated', 'api.internal_meo_erase_gbp_data(uuid,uuid)', 'EXECUTE'),
  'authenticated direct REST callers cannot execute the erasure RPC');
select ok(not has_function_privilege('service_role', 'api.internal_meo_insight_history(uuid,uuid)', 'EXECUTE'),
  'the old insight history RPC is unavailable to the Edge service role');
select ok(not has_function_privilege('service_role', 'private.internal_zero_meo_list(uuid,uuid,text,text,integer,jsonb)', 'EXECUTE'),
  'the retired unfiltered workspace list is unavailable to the Edge service role');
select is(api.internal_meo_worker_enqueue_due() ->> 'gbp_insights_sync', '0',
  'old schedule RPC does not enqueue GBP work');
select is(api.internal_meo_worker_claim_due(), '[]'::jsonb, 'old scheduled claim RPC is inactive');

select throws_ok(
  $$select api.internal_meo_erase_gbp_data('10000000-0000-4000-8000-000000000003',
    '10000000-0000-4000-8000-000000000010')$$,
  'P0001', 'STORE_NOT_FOUND', 'nonowner cannot erase GBP data'
);
select lives_ok(
  $$select api.internal_meo_delete_connection('10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000010', 'google_business')$$,
  'owner can disconnect without a provider call'
);
select lives_ok(
  $$select api.internal_meo_erase_gbp_data('10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000010')$$,
  'owner can erase saved GBP data after disconnection'
);
select is(
  (select count(*) from private.meo_insight_snapshots
    where store_id = '10000000-0000-4000-8000-000000000010'),
  0::bigint, 'erasure removes persisted insights'
);
select is(
  (select array_agg(provider) from private.meo_review_inbox
    where store_id = '10000000-0000-4000-8000-000000000010'),
  array['manual'], 'erasure removes known-source reviews and leaves unclassified rows quarantined'
);

select is(
  (select array_agg(source) from private.meo_gbp_profile_snapshots
    where store_id = '10000000-0000-4000-8000-000000000010'),
  array['manual'], 'erasure follows GBP snapshot lineage and preserves independent profiles'
);
select is(
  (select array_agg(source_name) from private.meo_aio_citation_entries
    where store_id = '10000000-0000-4000-8000-000000000010'),
  array['Bing Places'], 'erasure removes identifiable GBP citation rows'
);

select lives_ok(
  $$select api.internal_meo_reserve_provider_call(
    '10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000010',
    repeat('a', 64), repeat('b', 64),
    'google_business_api', 'google_review_reply_write', 'native',
    60, 100, 100, 100, 100
  )$$,
  'owner can reserve the provider write'
);
select lives_ok(
  $$select api.internal_meo_reserve_provider_call(
    '10000000-0000-4000-8000-000000000002',
    '10000000-0000-4000-8000-000000000010',
    repeat('b', 64), repeat('c', 64),
    'google_business_api', 'google_review_reply_write', 'native',
    60, 100, 100, 100, 100
  )$$,
  'admin can reserve the provider write'
);
select lives_ok(
  $$select api.internal_meo_reserve_provider_call(
    '10000000-0000-4000-8000-000000000003',
    '10000000-0000-4000-8000-000000000010',
    repeat('c', 64), repeat('d', 64),
    'google_business_api', 'google_review_reply_write', 'native',
    60, 100, 100, 100, 100
  )$$,
  'editor can reserve the provider write'
);
select throws_ok(
  $$select api.internal_meo_reserve_provider_call(
    '10000000-0000-4000-8000-000000000004',
    '10000000-0000-4000-8000-000000000010',
    repeat('d', 64), repeat('e', 64),
    'google_business_api', 'google_review_reply_write', 'native',
    60, 100, 100, 100, 100
  )$$,
  'P0001', 'STORE_OPERATOR_REQUIRED',
  'analyst cannot reserve the provider write'
);

select * from finish();
rollback;
