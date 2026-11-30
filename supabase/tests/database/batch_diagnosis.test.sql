begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

insert into auth.users (id, email, is_anonymous) values
  ('ba700000-0000-4000-8000-000000000001', 'batch-owner@example.test', false),
  ('ba700000-0000-4000-8000-000000000002', 'batch-other@example.test', false),
  ('ba700000-0000-4000-8000-000000000003', 'batch-admin@example.test', false);
insert into auth.sessions (id, user_id)
select replace(id::text, '-8000-', '-8100-')::uuid, id
from auth.users where id::text like 'ba700000-%';

insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, website_url)
select ('ba700000-0000-4000-8000-0000000000' || (10 + i))::uuid,
  'ba700000-0000-4000-8000-000000000001', i, 'batch-diagnosis-store-' || i,
  'Synthetic store ' || i, 'https://shop.example'
from generate_series(1,12) i;
insert into api.stores (id, owner_id, owner_store_slot, public_slug, name)
values ('ba700000-0000-4000-8000-000000000090', 'ba700000-0000-4000-8000-000000000002',
  1, 'batch-diagnosis-other-tenant', 'Other tenant');

insert into private.zero_meo_store_members (organization_id, store_id, user_id, role)
select organization_id, store_id, 'ba700000-0000-4000-8000-000000000003', 'admin'
from private.zero_meo_store_workspaces
where store_id = 'ba700000-0000-4000-8000-000000000011';

insert into api.interview_sessions (id, store_id, rating, interview_complete, structured_answers_json)
select ('ba700000-0000-4000-8200-00000000000' || i)::uuid,
  'ba700000-0000-4000-8000-000000000011', case when i = 2 then 1 else 4 end, true,
  '{"schemaVersion":3,"answers":{"q_000000000005":{"type":"long_text","value":"Synthetic private response"}}}'
from generate_series(1,3) i;
insert into private.developer_api_survey_consent (session_id, location_id, question_id, withdrawal_hash, disclosure_version)
values ('ba700000-0000-4000-8200-000000000001', 'ba700000-0000-4000-8000-000000000011',
  'q_000000000005', repeat('1',64), 1);
insert into private.developer_api_evidence (id, location_id, kind, observed_at, facts)
values ('ba700000-0000-4000-8300-000000000001', 'ba700000-0000-4000-8000-000000000011',
  'owned_profile', '2026-11-01T00:00:00Z', '{"metric":"hours","state":"missing","extra":"Synthetic private facts"}');

select ok(not has_function_privilege('anon','api.batch_diagnosis_generate(uuid[],uuid)','execute'), 'generation requires authentication');
select ok(not has_schema_privilege('authenticated','private','usage'), 'private ledger stays inaccessible');
select ok(not has_function_privilege('authenticated','private.batch_diagnosis_current(uuid,uuid,uuid)','execute'),
  'callers cannot supply an actor to the diagnostic helper');

set local role authenticated;
set local request.jwt.claims = '{"sub":"ba700000-0000-4000-8000-000000000001","session_id":"ba700000-0000-4000-8100-000000000001"}';
select is(jsonb_array_length(api.batch_diagnosis_stores()->'storeIds'), 10, 'first authorized store page is bounded');
select is(jsonb_array_length(api.batch_diagnosis_stores((api.batch_diagnosis_stores()->>'nextCursor')::uuid)->'storeIds'),
  2, 'all remaining authorized stores can be paged');
select throws_ok($$select api.batch_diagnosis_generate(
  array_fill('ba700000-0000-4000-8000-000000000011'::uuid,array[11]), gen_random_uuid())$$,
  '22023','INVALID_BATCH_DIAGNOSIS_CHUNK','server rejects oversized chunks');
select throws_ok($$select api.batch_diagnosis_generate(
  array['ba700000-0000-4000-8000-000000000011'::uuid,'ba700000-0000-4000-8000-000000000011'], gen_random_uuid())$$,
  '22023','INVALID_BATCH_DIAGNOSIS_CHUNK','server rejects duplicate stores');

select set_config('fixture.batch', api.batch_diagnosis_generate(
  array['ba700000-0000-4000-8000-000000000090'::uuid, 'ba700000-0000-4000-8000-000000000012',
        'ba700000-0000-4000-8000-000000000011'], 'ba700000-0000-4000-8400-000000000001')::text, true);
select is(current_setting('fixture.batch')::jsonb#>>'{items,0,status}', 'success', 'known eligible evidence generates a report');
select is(current_setting('fixture.batch')::jsonb#>>'{items,1,status}', 'unknown', 'no evidence returns unknown');
select is(current_setting('fixture.batch')::jsonb#>>'{items,2,status}', 'denied', 'foreign store denied without aborting peers');
select is(current_setting('fixture.batch')::jsonb#>>'{items,0,report,feedback,feedbackCount}', '1', 'only opted-in QR responses counted');
select is(current_setting('fixture.batch')::jsonb#>>'{items,0,report,feedback,averageRating}', '4.00', 'unconsented rating excluded');
select is(jsonb_array_length(current_setting('fixture.batch')::jsonb#>'{items,0,report,checks}'), 1, 'unknown checks omitted');
select is(current_setting('fixture.batch')::jsonb#>>'{items,0,report,checks,0,evidenceId}',
  'ba700000-0000-4000-8300-000000000001', 'known check is traceable to its source');
select ok(current_setting('fixture.batch') not like '%Synthetic private%'
  and current_setting('fixture.batch') not like '%Other tenant%'
  and current_setting('fixture.batch') not like '%fingerprint%', 'no raw, tenant or fingerprint data is returned');

select is(api.batch_diagnosis_generate(
  array['ba700000-0000-4000-8000-000000000011'::uuid,'ba700000-0000-4000-8000-000000000012',
        'ba700000-0000-4000-8000-000000000090'], 'ba700000-0000-4000-8400-000000000001'),
  current_setting('fixture.batch')::jsonb, 'reordered retry reuses the exact report');
select throws_ok($$select api.batch_diagnosis_generate(array['ba700000-0000-4000-8000-000000000011'::uuid],
  'ba700000-0000-4000-8400-000000000001')$$, 'P0001','IDEMPOTENCY_KEY_REUSED','key cannot change the store set');

set local request.jwt.claims = '{"sub":"ba700000-0000-4000-8000-000000000002","session_id":"ba700000-0000-4000-8100-000000000002"}';
select throws_ok($$select api.batch_diagnosis_read((current_setting('fixture.batch')::jsonb->>'chunkId')::uuid)$$,
  '42501','BATCH_DIAGNOSIS_FORBIDDEN','another actor cannot read the chunk');
set local request.jwt.claims = '{"sub":"ba700000-0000-4000-8000-000000000001","session_id":"ba700000-0000-4000-8100-000000000002"}';
select throws_ok('select api.batch_diagnosis_stores()', '42501','BATCH_DIAGNOSIS_FORBIDDEN','session must belong to the actor');

reset role;
select is((select count(*) from private.request_idempotency where result_json->>'type' = 'batch_diagnosis_v1'),
  1::bigint, 'replay writes only one operation');
select ok((select result_json::text not like '%averageRating%' and result_json::text not like '%Synthetic%'
  from private.request_idempotency where result_json->>'type' = 'batch_diagnosis_v1'), 'ledger stores no report data or names');
select ok(api.internal_withdraw_developer_survey_v1(repeat('1',64)), 'existing withdrawal path revokes the source');
insert into private.developer_api_survey_consent (session_id, location_id, withdrawal_hash, disclosure_version)
values ('ba700000-0000-4000-8200-000000000003', 'ba700000-0000-4000-8000-000000000011', repeat('3',64), 1);

set local role authenticated;
set local request.jwt.claims = '{"sub":"ba700000-0000-4000-8000-000000000001","session_id":"ba700000-0000-4000-8100-000000000001"}';
select is(api.batch_diagnosis_read((current_setting('fixture.batch')::jsonb->>'chunkId')::uuid)#>>'{items,0,status}',
  'unknown', 'withdrawal invalidates a report even if replaced with an equal rating');
select ok(not ((api.batch_diagnosis_read((current_setting('fixture.batch')::jsonb->>'chunkId')::uuid)#>'{items,0}') ? 'report'),
  'invalidated read never returns the old report');
select is(api.batch_diagnosis_generate(
  array['ba700000-0000-4000-8000-000000000011'::uuid,'ba700000-0000-4000-8000-000000000012',
        'ba700000-0000-4000-8000-000000000090'], 'ba700000-0000-4000-8400-000000000001')#>>'{items,0,status}',
  'unknown', 'replay also rechecks consent');

set local request.jwt.claims = '{"sub":"ba700000-0000-4000-8000-000000000003","session_id":"ba700000-0000-4000-8100-000000000003"}';
select set_config('fixture.admin_batch', api.batch_diagnosis_generate(
  array['ba700000-0000-4000-8000-000000000011'::uuid], 'ba700000-0000-4000-8400-000000000002')::text, true);
select is(current_setting('fixture.admin_batch')::jsonb#>>'{items,0,status}', 'success', 'currently authorized admin can generate');
reset role;
update private.zero_meo_store_members set status = 'suspended'
where user_id = 'ba700000-0000-4000-8000-000000000003';

set local role authenticated;
set local request.jwt.claims = '{"sub":"ba700000-0000-4000-8000-000000000003","session_id":"ba700000-0000-4000-8100-000000000003"}';
select is(api.batch_diagnosis_read((current_setting('fixture.admin_batch')::jsonb->>'chunkId')::uuid)#>>'{items,0,status}',
  'denied', 'revoked store membership denies reads');
select is(api.batch_diagnosis_generate(array['ba700000-0000-4000-8000-000000000011'::uuid],
  'ba700000-0000-4000-8400-000000000002')#>>'{items,0,status}', 'denied', 'revoked store membership denies replays');
select is(api.batch_diagnosis_stores()->'storeIds', '[]'::jsonb, 'discovery excludes revoked stores');
reset role;

select * from finish();
rollback;
