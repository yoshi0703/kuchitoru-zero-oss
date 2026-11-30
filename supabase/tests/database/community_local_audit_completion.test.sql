begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

insert into auth.users (id, aud, role, email, email_confirmed_at, is_anonymous)
values
  ('ac000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'audit-owner@example.test', now(), false),
  ('ac000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'audit-analyst@example.test', now(), false),
  ('ac000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'audit-outsider@example.test', now(), false);
insert into auth.sessions (id, user_id)
values
  ('ac000000-0000-4000-8000-000000000011', 'ac000000-0000-4000-8000-000000000001'),
  ('ac000000-0000-4000-8000-000000000012', 'ac000000-0000-4000-8000-000000000002'),
  ('ac000000-0000-4000-8000-000000000013', 'ac000000-0000-4000-8000-000000000003');
insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, status, website_url)
values
  ('ac000000-0000-4000-8000-000000000020', 'ac000000-0000-4000-8000-000000000001',
    1, 'audit-receipt-tenant', 'Synthetic shop', 'draft', 'https://shop.example.test/store'),
  ('ac000000-0000-4000-8000-000000000030', 'ac000000-0000-4000-8000-000000000003',
    1, 'audit-receipt-other', 'Synthetic other shop', 'draft', 'https://other.example.test');
insert into private.zero_meo_store_members (organization_id, store_id, user_id, role)
select organization_id, store_id, 'ac000000-0000-4000-8000-000000000002', 'analyst'
from private.zero_meo_store_workspaces where store_id = 'ac000000-0000-4000-8000-000000000020';

create function pg_temp.completion(
  p_record jsonb, p_source_version text default null, p_confirmed boolean default false,
  p_actor uuid default 'ac000000-0000-4000-8000-000000000001',
  p_session uuid default 'ac000000-0000-4000-8000-000000000011',
  p_store uuid default 'ac000000-0000-4000-8000-000000000020'
) returns jsonb language sql as $$
  select api.internal_meo_local_audit_completion(p_actor, p_store, p_session, p_record, p_confirmed, p_source_version,
    case when p_confirmed then array[
      'address', 'phone', 'website', 'faq', 'live_website_jsonld',
      'search_indexing', 'external_citations', 'ai_visibility'
    ] end);
$$;

select ok(not has_function_privilege('authenticated',
  'api.internal_meo_local_audit_completion(uuid,uuid,uuid,jsonb,boolean,text,text[])', 'execute'),
  'browser roles cannot impersonate the executor');
select ok(not has_table_privilege('service_role', 'private.meo_local_audit_completions', 'UPDATE,DELETE,TRUNCATE'),
  'service role cannot rewrite or remove immutable records directly');

set local role service_role;
select is(pg_temp.completion(null), null::jsonb, 'a store with no evidence has no eligible completion');
create temp table audit_source as
select api.internal_meo_local_audit_faq_save(
  'ac000000-0000-4000-8000-000000000001', 'ac000000-0000-4000-8000-000000000020', null,
  '{"name":"Synthetic shop"}', '{"name":"Synthetic shop"}', false, true, null,
  repeat('a', 64), repeat('b', 64),
  '{"sourceUrl":"https://shop.example.test/faq","question":"Where is the entrance?","answer":"Use Oak Street."}'
)->'record' as record;
create temp table audit_before as select pg_temp.completion(record) as result from audit_source;
select is((select result->>'receipt' from audit_before), null::text, 'a saved input and a read do not create a receipt');
select ok((select result->>'sourceVersion' is not null from audit_before), 'read binds confirmation to the current source');
select throws_ok($$ select pg_temp.completion(record, repeat('0',64), true) from audit_source $$,
  'P0001', 'AUDIT_SOURCE_CHANGED', 'confirmation with a stale version is rejected');
select throws_ok($$ select pg_temp.completion(record, null, true,
    'ac000000-0000-4000-8000-000000000001', 'ac000000-0000-4000-8000-000000000013') from audit_source $$,
  'P0001', 'AUDIT_SESSION_REQUIRED', 'session must belong to the executor');
select throws_ok($$ select pg_temp.completion(record, null, true,
    'ac000000-0000-4000-8000-000000000002', 'ac000000-0000-4000-8000-000000000012') from audit_source $$,
  'P0001', 'AUDIT_EXECUTOR_REQUIRED', 'a store analyst cannot execute');
select throws_ok($$ select pg_temp.completion(record, p_confirmed => true,
    p_store => 'ac000000-0000-4000-8000-000000000030') from audit_source $$,
  'P0001', 'AUDIT_EXECUTOR_REQUIRED', 'another tenant cannot execute on the source store');
select throws_ok($$ select pg_temp.completion(record, p_confirmed => true,
    p_actor => 'ac000000-0000-4000-8000-000000000003', p_session => 'ac000000-0000-4000-8000-000000000013',
    p_store => 'ac000000-0000-4000-8000-000000000030') from audit_source $$,
  'P0001', 'AUDIT_SOURCE_CHANGED', 'owner cannot use another store’s evidence in their own store');

create temp table audit_done as
select pg_temp.completion(record, result->>'sourceVersion', true)->'receipt' as receipt
from audit_source cross join audit_before;
select ok((select (receipt->>'id')::uuid is not null and (receipt->>'completedAt')::timestamptz is not null from audit_done),
  'execution records a database-generated ID and completion time');
select is((select receipt->>'storeId' from audit_done), 'ac000000-0000-4000-8000-000000000020', 'receipt binds the store');
select is((select receipt->>'evidenceRevision' from audit_done), (select record->>'revision' from audit_source),
  'receipt binds the exact owned revision');
select is((select receipt->'provenance'->>'source' from audit_done), 'owner_attested_audit', 'receipt preserves owned provenance');
select is((select receipt->'unassessable' from audit_done),
  '["address","phone","website","faq","live_website_jsonld","search_indexing","external_citations","ai_visibility"]'::jsonb,
  'unassessable items remain unknown');
select is((select pg_temp.completion(record, result->>'sourceVersion', true)->'receipt'
  from audit_source cross join audit_before), (select receipt from audit_done), 'retries preserve the entire receipt');
select is((select pg_temp.completion(record)->'receipt' from audit_source), (select receipt from audit_done),
  'eligible owner can read the stored receipt');
select is((select pg_temp.completion(record,
    p_actor => 'ac000000-0000-4000-8000-000000000002', p_session => 'ac000000-0000-4000-8000-000000000012')
  from audit_source), null::jsonb, 'store analyst cannot read the receipt');
select is((select pg_temp.completion(record, p_store => 'ac000000-0000-4000-8000-000000000030')
  from audit_source), null::jsonb, 'cross-tenant read returns no receipt');

reset role;
select is((select count(*) from private.meo_local_audit_completions), 1::bigint, 'only one immutable row exists after retry');
update api.stores set website_url = 'https://changed.example.test'
where id = 'ac000000-0000-4000-8000-000000000020';
set local role service_role;
select is(pg_temp.completion(api.internal_meo_local_audit_faq_inputs(
  'ac000000-0000-4000-8000-000000000001', 'ac000000-0000-4000-8000-000000000020')->'record')->>'receipt',
  null::text, 'registered website change hides the receipt for the previous source');
select throws_ok($$ select pg_temp.completion(record, result->>'sourceVersion', true) from audit_source cross join audit_before $$,
  'P0001', 'AUDIT_SOURCE_CHANGED', 'a replay does not expose a receipt for revoked evidence');

reset role;
update api.stores set website_url = 'https://shop.example.test/store'
where id = 'ac000000-0000-4000-8000-000000000020';
update api.stores set archived_at = now()
where id = 'ac000000-0000-4000-8000-000000000020';
set local role service_role;
select is((select pg_temp.completion(record) from audit_source), null::jsonb, 'archival removes current store access');
select throws_ok($$ select pg_temp.completion(record, result->>'sourceVersion', true) from audit_source cross join audit_before $$,
  'P0001', 'AUDIT_EXECUTOR_REQUIRED', 'the prior executor cannot replay while store access is revoked');
reset role;
update api.stores set archived_at = null
where id = 'ac000000-0000-4000-8000-000000000020';
delete from auth.sessions where id = 'ac000000-0000-4000-8000-000000000011';
set local role service_role;
select is((select pg_temp.completion(record) from audit_source), null::jsonb, 'sign-out revocation hides the persisted receipt');
select throws_ok($$ select pg_temp.completion(record, result->>'sourceVersion', true) from audit_source cross join audit_before $$,
  'P0001', 'AUDIT_SESSION_REQUIRED', 'sign-out revocation also blocks execution retries');
reset role;
select is((select count(*) from private.meo_local_audit_completions), 1::bigint, 'revocation leaves the recorded completion intact');

select * from finish();
rollback;
