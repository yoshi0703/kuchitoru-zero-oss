begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

insert into auth.users (id, email, is_anonymous)
select ('c2000000-0000-4000-8000-00000000000' || i)::uuid,
  'proposal-review-' || i || '@example.test', false from generate_series(1, 3) i;
insert into auth.sessions (id, user_id)
select ('c2000000-0000-4000-8000-00000000001' || i)::uuid,
  ('c2000000-0000-4000-8000-00000000000' || i)::uuid from generate_series(1, 3) i;
insert into api.stores (id, owner_id, public_slug, name)
values ('c2000000-0000-4000-8000-000000000021', 'c2000000-0000-4000-8000-000000000001',
  'developer-review-fixture-one', 'Fixture one'),
 ('c2000000-0000-4000-8000-000000000022', 'c2000000-0000-4000-8000-000000000003',
  'developer-review-fixture-two', 'Fixture two');
insert into private.zero_meo_store_members (organization_id, store_id, user_id, role)
select workspace.organization_id, workspace.store_id, members.id::uuid, members.role
from private.zero_meo_store_workspaces workspace
cross join (values ('c2000000-0000-4000-8000-000000000002', 'admin'),
  ('c2000000-0000-4000-8000-000000000003', 'analyst')) members(id, role)
where workspace.store_id = 'c2000000-0000-4000-8000-000000000021';

insert into api.interview_sessions (id, store_id, rating, interview_complete, structured_answers_json)
values ('c2000000-0000-4000-8000-000000000031', 'c2000000-0000-4000-8000-000000000021', 2, true,
  '{"schemaVersion":3,"answers":{"q_000000000005":{"type":"long_text","value":"Synthetic answer."}}}'),
 ('c2000000-0000-4000-8000-000000000032', 'c2000000-0000-4000-8000-000000000021', 1, true,
  '{"schemaVersion":3,"answers":{"q_000000000005":{"type":"long_text","value":"Unshared fixture text."}}}');
insert into private.developer_api_survey_consent
  (id, session_id, location_id, question_id, withdrawal_hash, disclosure_version)
values ('c2000000-0000-4000-8000-000000000041', 'c2000000-0000-4000-8000-000000000031',
  'c2000000-0000-4000-8000-000000000021', 'q_000000000005', repeat('a', 64), 1);
insert into private.developer_api_artifacts (id, location_id, operation, evidence_ids)
values ('c2000000-0000-4000-8000-000000000051', 'c2000000-0000-4000-8000-000000000021',
  'proposal', array['c2000000-0000-4000-8000-000000000041']::uuid[]),
 ('c2000000-0000-4000-8000-000000000052', 'c2000000-0000-4000-8000-000000000021',
  'proposal', array['c2000000-0000-4000-8000-000000000032']::uuid[]),
 ('c2000000-0000-4000-8000-000000000053', 'c2000000-0000-4000-8000-000000000021',
  'report', array['c2000000-0000-4000-8000-000000000041']::uuid[]),
 ('c2000000-0000-4000-8000-000000000054', 'c2000000-0000-4000-8000-000000000021',
  'proposal', array['c2000000-0000-4000-8000-000000000041']::uuid[]);

create function pg_temp.review(p_member integer, p_entry integer default null, p_choice text default null,
  p_store integer default 1) returns jsonb language sql as $$
  select api.internal_developer_api_proposal_review_v1(
    ('c2000000-0000-4000-8000-00000000000' || p_member)::uuid,
    ('c2000000-0000-4000-8000-00000000001' || p_member)::uuid,
    ('c2000000-0000-4000-8000-00000000002' || p_store)::uuid, null,
    ('c2000000-0000-4000-8000-00000000005' || p_entry)::uuid, p_choice);
$$;

select ok(not has_function_privilege('authenticated',
  'api.internal_developer_api_proposal_review_v1(uuid,uuid,uuid,uuid,uuid,text)', 'EXECUTE')
  and not has_table_privilege('service_role', 'private.developer_api_proposal_decisions', 'INSERT'),
  'only the human review RPC can write decisions in normal operation');
select is(pg_temp.review(3)->>'error', 'FORBIDDEN', 'analyst cannot list proposals');
select is(pg_temp.review(3, 1, 'approved')->>'error', 'FORBIDDEN', 'analyst cannot decide');
select is(pg_temp.review(2, 1, 'approved', 2)->>'error', 'FORBIDDEN', 'admin cannot review a different location');
select is(pg_temp.review(3, 1, 'approved', 2)->>'error', 'NOT_FOUND', 'other store owner cannot decide a foreign ID');
select is(pg_temp.review(2, 2, 'approved')->>'error', 'NOT_FOUND', 'nonconsented evidence cannot support a decision');
select is(pg_temp.review(2, 3, 'approved')->>'error', 'NOT_FOUND', 'reports are outside proposal review');
select is(jsonb_array_length(pg_temp.review(1)#>'{data,items}'), 2, 'only eligible scoped proposals are listed');
select is(pg_temp.review(2)#>>'{data,items,0,evidence,0,facts,text}', 'Synthetic answer.',
  'admin can inspect the selected consented answer');
select is(pg_temp.review(2, 1, 'approved')#>>'{data,status}', 'approved', 'authorized admin approves');
select is(pg_temp.review(1, 1, 'rejected')->>'error', 'PROPOSAL_ALREADY_DECIDED', 'owner cannot override a decision');
select is(pg_temp.review(2, 1, 'approved')->>'error', 'PROPOSAL_ALREADY_DECIDED', 'same decision replay is inert');
select is((select count(*) from private.developer_api_proposal_decisions), 1::bigint, 'exactly one audit entry');
select is((select decided_by from private.developer_api_proposal_decisions)::text,
  'c2000000-0000-4000-8000-000000000002', 'audit records the human reviewer');
select is(api.internal_developer_api_admin_v1(
  'c2000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000011', 'create',
  '{"label":"Review fixture","locationIds":["c2000000-0000-4000-8000-000000000021"],"scopes":["proposals:read","proposals:write"]}',
  repeat('b', 64), repeat('c', 64))->>'issued', 'true', 'issue a synthetic scoped access token');
create function pg_temp.developer_proposal() returns jsonb language sql as $$
  select api.internal_developer_api_request_v1(repeat('c', 64), 'proposal',
    '{"locationId":"c2000000-0000-4000-8000-000000000021","proposalId":"c2000000-0000-4000-8000-000000000051"}',
    null);
$$;
select is(pg_temp.developer_proposal()#>>'{data,status}', 'approved', 'scoped developer read reflects the durable decision');
select is(api.internal_developer_api_request_v1(repeat('c', 64), 'approve_proposal', '{}', null)->>'error',
  'FORBIDDEN', 'developer proposal scopes never permit decisions');

select ok(api.internal_withdraw_developer_survey_v1(repeat('a', 64)), 'withdraw synthetic evidence');
select is(pg_temp.review(1)#>'{data,items}', '[]'::jsonb, 'withdrawn proposal and evidence disappear');
select is(pg_temp.review(1, 4, 'rejected')->>'error', 'NOT_FOUND', 'withdrawal blocks decisions on pending proposals');
select is(pg_temp.developer_proposal()->>'error', 'NOT_FOUND', 'developer read also suppresses the withdrawn proposal');
select is((select count(*) from private.developer_api_proposal_decisions), 1::bigint, 'withdrawal preserves the audit');
insert into private.developer_api_evidence (id, location_id, kind, observed_at, facts)
values ('c2000000-0000-4000-8000-000000000042', 'c2000000-0000-4000-8000-000000000021',
  'owned_profile', now(), '{"metric":"survey_published","state":"missing"}');
insert into private.developer_api_artifacts (id, location_id, operation, evidence_ids)
values ('c2000000-0000-4000-8000-000000000055', 'c2000000-0000-4000-8000-000000000021',
  'proposal', array['c2000000-0000-4000-8000-000000000042']::uuid[]);
select is(pg_temp.review(1, 5, 'rejected')#>>'{data,status}', 'rejected', 'owner can reject an eligible proposal');
delete from auth.sessions where id = 'c2000000-0000-4000-8000-000000000011';
select is(pg_temp.review(1)->>'error', 'UNAUTHORIZED', 'an ended human session cannot list results');

select * from finish();
rollback;
