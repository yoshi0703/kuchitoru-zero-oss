begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

insert into auth.users (id, email, is_anonymous) values
  ('ac000000-0000-4000-8000-000000000001', 'comparison-owner@example.test', false),
  ('ac000000-0000-4000-8000-000000000002', 'comparison-outsider@example.test', false),
  ('ac000000-0000-4000-8000-000000000003', 'comparison-admin@example.test', false),
  ('ac000000-0000-4000-8000-000000000004', 'comparison-anon@example.test', true);
insert into auth.sessions (id, user_id)
select replace(id::text, '-8000-', '-8100-')::uuid, id
from auth.users where id::text like 'ac000000-%';

insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, website_url)
select ('ac000000-0000-4000-8000-0000000000' || (10+i))::uuid,
  'ac000000-0000-4000-8000-000000000001', i, 'agency-comparison-store-' || i, 'Fixture ' || i, 'https://shop.example'
from generate_series(1,12) i;
insert into api.stores (id, owner_id, owner_store_slot, public_slug, name)
values ('ac000000-0000-4000-8000-000000000090', 'ac000000-0000-4000-8000-000000000002',
  1, 'agency-unrelated-tenant', 'Unrelated tenant');

insert into private.zero_meo_store_groups (id, organization_id, name)
select case when store_id = 'ac000000-0000-4000-8000-000000000011'
    then 'ac000000-0000-4000-8000-000000000091'::uuid
    else 'ac000000-0000-4000-8000-000000000092'::uuid end,
  organization_id, 'Comparison group'
from private.zero_meo_store_workspaces
where store_id in ('ac000000-0000-4000-8000-000000000011', 'ac000000-0000-4000-8000-000000000090');
insert into private.zero_meo_group_stores (organization_id, group_id, store_id)
select groups.organization_id, groups.id, workspace.store_id
from private.zero_meo_store_groups groups
join private.zero_meo_store_workspaces workspace using (organization_id)
where groups.id in ('ac000000-0000-4000-8000-000000000091', 'ac000000-0000-4000-8000-000000000092')
  and workspace.store_id in ('ac000000-0000-4000-8000-000000000011', 'ac000000-0000-4000-8000-000000000012',
    'ac000000-0000-4000-8000-000000000090');

insert into private.zero_meo_store_members (organization_id, store_id, user_id, role)
select organization_id, store_id, 'ac000000-0000-4000-8000-000000000003',
  case when store_id = 'ac000000-0000-4000-8000-000000000011' then 'admin' else 'analyst' end
from private.zero_meo_store_workspaces
where store_id in ('ac000000-0000-4000-8000-000000000011', 'ac000000-0000-4000-8000-000000000012');

insert into api.interview_sessions (id, store_id, rating, interview_complete, structured_answers_json)
values
  ('ac000000-0000-4000-8200-000000000001', 'ac000000-0000-4000-8000-000000000011', 4, true,
    '{"schemaVersion":3,"answers":{"q_000000000005":{"type":"long_text","value":"Synthetic private answer"}}}'),
  ('ac000000-0000-4000-8200-000000000002', 'ac000000-0000-4000-8000-000000000011', null, true, '{"schemaVersion":3}'),
  ('ac000000-0000-4000-8200-000000000003', 'ac000000-0000-4000-8000-000000000011', 1, true, '{"schemaVersion":3}'),
  ('ac000000-0000-4000-8200-000000000004', 'ac000000-0000-4000-8000-000000000011', 3, false, '{"schemaVersion":3}');
insert into private.developer_api_survey_consent (session_id, location_id, question_id, withdrawal_hash, disclosure_version)
values
  ('ac000000-0000-4000-8200-000000000001', 'ac000000-0000-4000-8000-000000000011', 'q_000000000005', repeat('a',64), 1),
  ('ac000000-0000-4000-8200-000000000002', 'ac000000-0000-4000-8000-000000000011', null, repeat('b',64), 1),
  ('ac000000-0000-4000-8200-000000000004', 'ac000000-0000-4000-8000-000000000011', null, repeat('c',64), 1);
insert into private.developer_api_evidence (id, location_id, kind, observed_at, facts)
values ('ac000000-0000-4000-8300-000000000001', 'ac000000-0000-4000-8000-000000000011',
  'owned_profile', '2026-11-01T00:00:00Z', '{"metric":"hours","state":"missing","extra":"Synthetic private facts"}');

select ok(not has_function_privilege('anon','api.agency_comparison(uuid,uuid,integer)','execute'),
  'anonymous role cannot execute comparison');
select ok(not has_schema_privilege('authenticated','private','usage'),
  'comparison does not open the private schema');

set local role authenticated;
set local request.jwt.claims = '{"sub":"ac000000-0000-4000-8000-000000000001","session_id":"ac000000-0000-4000-8100-000000000001"}';
select is(jsonb_array_length(api.agency_comparison(null,null,100)->'items'), 10, 'server clamps the page size');
select is(api.agency_comparison(null,null,100)->>'nextCursor', 'ac000000-0000-4000-8000-000000000020',
  'next cursor is the final visible store');
select is(jsonb_array_length(api.agency_comparison(null,'ac000000-0000-4000-8000-000000000020',10)->'items'), 2,
  'later pages contain only remaining authorized stores');
select is(api.agency_comparison(null,'ac000000-0000-4000-8000-000000000020',10)->'nextCursor', 'null'::jsonb,
  'last page has no next cursor');
select is(jsonb_array_length(api.agency_comparison('ac000000-0000-4000-8000-000000000091')->'items'), 2,
  'group filters authorized stores');
select throws_ok($$select api.agency_comparison('ac000000-0000-4000-8000-000000000092')$$,
  '42501', 'AGENCY_COMPARISON_FORBIDDEN', 'other tenants cannot be selected by group ID');
select is(api.agency_comparison()->'items'->0->>'feedbackCount', '2', 'only active completed opt-ins count');
select is(api.agency_comparison()->'items'->0->>'ratedCount', '1', 'unrated opt-ins do not count as ratings');
select is(api.agency_comparison()->'items'->0->>'averageRating', '4.00', 'rating mean excludes unconsented and incomplete submissions');
select ok(api.agency_comparison()::text not like '%Synthetic private%', 'raw feedback and evidence facts are excluded');
select is(api.agency_comparison()->'items'->0->'proposals'->0->>'evidenceId',
  'ac000000-0000-4000-8300-000000000001', 'proposal has a traceable evidence ID');
select is(api.agency_comparison()->'items'->0->'proposals'->0->>'metric', 'hours', 'proposal identifies the observed missing fact');

set local request.jwt.claims = '{"sub":"ac000000-0000-4000-8000-000000000002","session_id":"ac000000-0000-4000-8100-000000000002"}';
select is(jsonb_array_length(api.agency_comparison()->'items'), 1, 'other tenant sees only its own store');
select is(api.agency_comparison()->'items'->0->>'id', 'ac000000-0000-4000-8000-000000000090',
  'no foreign store is returned');
set local request.jwt.claims = '{"sub":"ac000000-0000-4000-8000-000000000003","session_id":"ac000000-0000-4000-8100-000000000003"}';
select is(jsonb_array_length(api.agency_comparison('ac000000-0000-4000-8000-000000000091')->'items'), 1,
  'group membership does not upgrade an analyst to Developer API access');
set local request.jwt.claims = '{"sub":"ac000000-0000-4000-8000-000000000004","session_id":"ac000000-0000-4000-8100-000000000004"}';
select throws_ok('select api.agency_comparison()', '42501', 'AGENCY_COMPARISON_FORBIDDEN',
  'anonymous sign-ins with the authenticated role are denied');
set local request.jwt.claims = '{"sub":"ac000000-0000-4000-8000-000000000001","session_id":"ac000000-0000-4000-8100-000000000002"}';
select throws_ok('select api.agency_comparison()', '42501', 'AGENCY_COMPARISON_FORBIDDEN',
  'sessions cannot be used for a different actor');

reset role;
insert into private.developer_api_tokens (member_id, token_hash, label, location_ids, scopes)
values
  ('ac000000-0000-4000-8000-000000000001', repeat('d',64), 'All fixture stores',
    array(select id from api.stores where owner_id = 'ac000000-0000-4000-8000-000000000001'), array['feedback:read']),
  ('ac000000-0000-4000-8000-000000000001', repeat('e',64), 'One fixture store',
    array['ac000000-0000-4000-8000-000000000011']::uuid[], array['feedback:read']),
  ('ac000000-0000-4000-8000-000000000001', repeat('f',64), 'Registry only',
    array['ac000000-0000-4000-8000-000000000011']::uuid[], array['locations:read']),
  ('ac000000-0000-4000-8000-000000000003', repeat('1',64), 'Current roles',
    array['ac000000-0000-4000-8000-000000000011','ac000000-0000-4000-8000-000000000012']::uuid[],
    array['feedback:read']);

select ok(not has_function_privilege('authenticated',
  'api.internal_developer_api_comparison_v1(text,uuid,uuid,integer)', 'execute'),
  'HTTP users cannot bypass the Edge token entry point');
select ok(not has_function_privilege('anon',
  'api.internal_developer_api_comparison_v1(text,uuid,uuid,integer)', 'execute'),
  'anonymous users cannot call the service-only RPC');
select ok(not has_function_privilege('service_role',
  'private.agency_comparison_page(uuid,uuid[],uuid,uuid,integer)', 'execute'),
  'the service cannot invoke the shared read without token validation');
set local role service_role;
select is(api.internal_developer_api_comparison_v1(repeat('0',64),null,null,10)->>'error',
  'UNAUTHORIZED', 'an unknown bearer is denied');
select is(api.internal_developer_api_comparison_v1(repeat('f',64),null,null,10)->>'error',
  'FORBIDDEN', 'the location registry scope is insufficient');
select is(api.internal_developer_api_comparison_v1(repeat('e',64),null,null,10),
  '{"data":[{"id":"ac000000-0000-4000-8000-000000000011","feedbackCount":2,"ratedCount":1,"averageRating":4}],"nextCursor":null}'::jsonb,
  'one-location token returns only that location and four aggregate fields');
select is(jsonb_array_length(api.internal_developer_api_comparison_v1(repeat('d',64),null,null,100)->'data'),
  10, 'multi-location token page is capped by SQL');
select is(api.internal_developer_api_comparison_v1(repeat('d',64),null,null,10)->>'nextCursor',
  'ac000000-0000-4000-8000-000000000020', 'page order and cursor match the dashboard');
select is(jsonb_array_length(api.internal_developer_api_comparison_v1(repeat('d',64),null,
  'ac000000-0000-4000-8000-000000000020',10)->'data'), 2, 'partial page contains the final two stores');
select is(api.internal_developer_api_comparison_v1(repeat('d',64),null,
  'ac000000-0000-4000-8000-000000000022',10), '{"data":[],"nextCursor":null}'::jsonb,
  'an authorized cursor past the last row gives an empty result');
select is(api.internal_developer_api_comparison_v1(repeat('e',64),null,
  'ac000000-0000-4000-8000-000000000012',10)->>'error', 'INVALID_CURSOR',
  'cursor cannot step outside the token location set');
select is(jsonb_array_length(api.internal_developer_api_comparison_v1(repeat('d',64),
  'ac000000-0000-4000-8000-000000000091',null,10)->'data'), 2,
  'group narrows the multi-location token');
select is(jsonb_array_length(api.internal_developer_api_comparison_v1(repeat('1',64),
  'ac000000-0000-4000-8000-000000000091',null,10)->'data'), 1,
  'live analyst role is excluded even if explicitly named by the token');
select is(api.internal_developer_api_comparison_v1(repeat('d',64),
  'ac000000-0000-4000-8000-000000000092',null,10)->>'error', 'FORBIDDEN',
  'a foreign tenant group is denied');
reset role;

select ok(api.internal_withdraw_developer_survey_v1(repeat('a',64)), 'existing receipt withdrawal succeeds');
update private.developer_api_evidence set retired_at = now() where id = 'ac000000-0000-4000-8300-000000000001';
update api.stores set archived_at = now() where id = 'ac000000-0000-4000-8000-000000000012';
update private.zero_meo_store_members set status = 'suspended'
where user_id = 'ac000000-0000-4000-8000-000000000003' and role = 'admin';

set local role authenticated;
set local request.jwt.claims = '{"sub":"ac000000-0000-4000-8000-000000000001","session_id":"ac000000-0000-4000-8100-000000000001"}';
select is(api.agency_comparison()->'items'->0->>'feedbackCount', '1', 'withdrawn consent is excluded on the next read');
select is(api.agency_comparison()->'items'->0->'averageRating', 'null'::jsonb, 'withdrawal removes the last rating');
select is(api.agency_comparison()->'items'->0->'proposals', '[]'::jsonb, 'retired evidence removes its suggestion');
select is(jsonb_array_length(api.agency_comparison('ac000000-0000-4000-8000-000000000091')->'items'), 1,
  'archiving a store removes it from its group results');
set local request.jwt.claims = '{"sub":"ac000000-0000-4000-8000-000000000003","session_id":"ac000000-0000-4000-8100-000000000003"}';
select is(api.agency_comparison()->'items', '[]'::jsonb, 'removed access leaves no store data');
select throws_ok($$select api.agency_comparison('ac000000-0000-4000-8000-000000000091')$$,
  '42501', 'AGENCY_COMPARISON_FORBIDDEN', 'removed access also hides the group');
reset role;

set local role service_role;
select is(api.internal_developer_api_comparison_v1(repeat('e',64),null,null,10)->'data'->0,
  '{"id":"ac000000-0000-4000-8000-000000000011","feedbackCount":1,"ratedCount":0,"averageRating":null}'::jsonb,
  'withdrawal removes the rating from the next token read');
select is(api.internal_developer_api_comparison_v1(repeat('1',64),null,null,10)->>'error',
  'FORBIDDEN', 'removing the last owner/admin grant denies an otherwise valid token');
reset role;
update private.developer_api_tokens set revoked_at = now() where token_hash = repeat('e',64);
update private.developer_api_tokens set rate_count = 120,
  rate_window = date_bin(interval '1 minute', clock_timestamp(), '2000-01-01 UTC'::timestamptz)
where token_hash = repeat('d',64);
set local role service_role;
select is(api.internal_developer_api_comparison_v1(repeat('e',64),null,null,10)->>'error',
  'UNAUTHORIZED', 'revoked tokens cannot read the comparison');
select is(api.internal_developer_api_comparison_v1(repeat('d',64),null,null,10)->>'error',
  'RATE_LIMITED', 'comparison shares the existing Developer API rate limit');
reset role;

select * from finish();
rollback;
