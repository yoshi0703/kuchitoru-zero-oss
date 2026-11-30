begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

insert into auth.users (id, email, is_anonymous)
values ('c1000000-0000-4000-8000-000000000001', 'developer-evidence@example.test', false),
       ('c1000000-0000-4000-8000-000000000003', 'developer-diagnosis-admin@example.test', false);
insert into auth.sessions (id, user_id)
values ('c1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000001'),
       ('c1000000-0000-4000-8000-000000000004', 'c1000000-0000-4000-8000-000000000003');
insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, website_url)
values ('c1000000-0000-4000-8000-000000000011', 'c1000000-0000-4000-8000-000000000001',
  1, 'developer-evidence-fixture-one', 'Fixture one', 'https://shop.example'),
  ('c1000000-0000-4000-8000-000000000012', 'c1000000-0000-4000-8000-000000000001',
  2, 'developer-evidence-fixture-two', 'Fixture two', 'https://other.example');

insert into private.zero_meo_store_members (organization_id, store_id, user_id, role)
select organization_id, store_id, 'c1000000-0000-4000-8000-000000000003', 'admin'
from private.zero_meo_store_workspaces
where store_id = 'c1000000-0000-4000-8000-000000000011';

insert into api.interview_sessions (id, store_id, rating, interview_complete, structured_answers_json)
select ('c1000000-0000-4000-8000-00000000002' || i)::uuid,
  'c1000000-0000-4000-8000-000000000011', i, i <> 3,
  '{"schemaVersion":3,"answers":{"q_000000000005":{"type":"long_text","value":"My visit."}}}'
from generate_series(1, 4) i;
insert into private.developer_api_survey_consent (session_id, location_id, question_id,
  withdrawal_hash, disclosure_version, review_participation)
values
 ('c1000000-0000-4000-8000-000000000022', 'c1000000-0000-4000-8000-000000000011', 'q_000000000005', repeat('a', 64), 1, true),
 ('c1000000-0000-4000-8000-000000000023', 'c1000000-0000-4000-8000-000000000011', null, repeat('b', 64), 1, false),
 ('c1000000-0000-4000-8000-000000000024', 'c1000000-0000-4000-8000-000000000012', null, repeat('c', 64), 1, false);

select is((select count(*) from private.developer_api_sources('c1000000-0000-4000-8000-000000000011')),
  1::bigint, 'only consenting and submitted sessions qualify');
select is((select count(*) from private.developer_api_sources('c1000000-0000-4000-8000-000000000012')),
  0::bigint, 'a mismatched session and consent location are rejected');
select is(private.developer_api_aggregate('c1000000-0000-4000-8000-000000000011', 'feedback_analysis', now())->>'ratedCount',
  '1', 'rated count uses the eligible survey set');
select is(private.developer_api_aggregate('c1000000-0000-4000-8000-000000000011', 'feedback_analysis', now())->>'averageRating',
  '2.00', 'mean is calculated from submitted ratings');

insert into private.developer_api_evidence (id, location_id, kind, source_url, source_origin, observed_at, facts)
values
  ('c1000000-0000-4000-8000-000000000031', 'c1000000-0000-4000-8000-000000000011', 'owned_website',
    'https://shop.example/hours', 'https://shop.example', now(), '{"metric":"hours","state":"present"}'),
  ('c1000000-0000-4000-8000-000000000032', 'c1000000-0000-4000-8000-000000000011', 'owned_website',
    'https://different.example/contact', 'https://different.example', now(), '{"metric":"contact","state":"present"}'),
  ('c1000000-0000-4000-8000-000000000033', 'c1000000-0000-4000-8000-000000000012', 'owned_website',
    'https://other.example/contact', 'https://other.example', now(), '{"metric":"contact","state":"present"}');

create function pg_temp.preview(p_location uuid default 'c1000000-0000-4000-8000-000000000011')
returns jsonb language sql as $$
  select api.internal_developer_api_diagnosis_v1(
    'c1000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000004', p_location
  );
$$;
select ok(not has_function_privilege('anon', 'api.internal_developer_api_diagnosis_v1(uuid,uuid,uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'api.internal_developer_api_diagnosis_v1(uuid,uuid,uuid)', 'EXECUTE'),
  'only the service client can call the diagnosis RPC');
select is(api.internal_developer_api_diagnosis_v1(
  'c1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000004',
  'c1000000-0000-4000-8000-000000000011'
)->>'error', 'UNAUTHORIZED', 'the signed-in session must belong to the member');
select is(pg_temp.preview('c1000000-0000-4000-8000-000000000012')->>'error',
  'FORBIDDEN', 'the session may not preview another store');
select is(pg_temp.preview()->'data'->'audit'->'evidence', '[{"id":"c1000000-0000-4000-8000-000000000031","source":"first_party"}]'::jsonb,
  'only evidence for this store and its current registered origin is cited');
select is(pg_temp.preview()->'data'->'feedbackAnalysis'->>'feedbackCount',
  '1', 'the preview uses the same consent-filtered feedback');
select ok(pg_temp.preview()::text not like '%My visit.%', 'the preview contains aggregates without visitor text');
select is(api.internal_developer_api_admin_v1(
  'c1000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000004', 'create',
  '{"label":"Diagnosis fixture","locationIds":["c1000000-0000-4000-8000-000000000011"],"scopes":["audit:read","feedback:read"]}',
  repeat('d', 64), repeat('e', 64)
)->>'issued', 'true', 'the same store administrator can issue an explicitly scoped token');
create function pg_temp.read_developer(p_operation text)
returns jsonb language sql as $$
  select api.internal_developer_api_request_v1(repeat('e', 64), p_operation,
    '{"locationId":"c1000000-0000-4000-8000-000000000011"}', null);
$$;
select is(
  (pg_temp.preview()->'data'->'audit') - array['timestamp','updatedAt'],
  (pg_temp.read_developer('audit')->'data') - array['timestamp','updatedAt'],
  'the Web and developer audits share one diagnosis');

select ok(not has_function_privilege('authenticated','api.internal_withdraw_developer_survey_v1(text)','EXECUTE'),
  'withdrawal RPC is service-role only');
select ok(api.internal_withdraw_developer_survey_v1(repeat('a',64)), 'withdrawal accepts the receipt digest');
select ok(api.internal_withdraw_developer_survey_v1(repeat('a',64)), 'withdrawal is idempotent');
select is(private.developer_api_aggregate('c1000000-0000-4000-8000-000000000011', 'feedback_analysis', now())->>'feedbackCount',
  '0', 'withdrawal excludes the answer from subsequent aggregates');
select is(private.developer_api_aggregate('c1000000-0000-4000-8000-000000000011', 'feedback_analysis', now())->>'unknown',
  'true', 'no ratings means unknown');
select is(private.developer_api_aggregate('c1000000-0000-4000-8000-000000000011', 'feedback_analysis', now())->'averageRating',
  'null'::jsonb, 'no ratings have a null mean');
select is(
  (pg_temp.preview()->'data'->'feedbackAnalysis') - 'timestamp',
  (pg_temp.read_developer('feedback_analysis')->'data') - 'timestamp',
  'withdrawal produces the same feedback aggregates on both surfaces');
select is(pg_temp.preview()->'data'->'feedbackAnalysis'->>'feedbackCount',
  '0', 'the preview updates after withdrawal');

select ok(private.developer_api_source_matches('c1000000-0000-4000-8000-000000000011', 'https://shop.example'),
  'website evidence must match the store registry origin');
select ok(not private.developer_api_source_matches('c1000000-0000-4000-8000-000000000012', 'https://shop.example'),
  'website evidence can never establish source for a different store');

update api.stores set website_url = 'https://changed.example'
where id = 'c1000000-0000-4000-8000-000000000011';
select ok(not ((pg_temp.preview()->'data'->'audit') ? 'evidence'),
  'changing the registered origin removes reliance on the old observation');

update private.zero_meo_store_members set role = 'analyst'
where store_id = 'c1000000-0000-4000-8000-000000000011'
  and user_id = 'c1000000-0000-4000-8000-000000000003';
select is(pg_temp.preview()->>'error', 'FORBIDDEN', 'role downgrade takes effect on a new browser request');
select is(pg_temp.read_developer('audit')->>'error', 'FORBIDDEN', 'the same downgrade blocks the scoped token');

delete from auth.sessions where id = 'c1000000-0000-4000-8000-000000000004';
select is(pg_temp.preview()->>'error', 'UNAUTHORIZED', 'the browser preview requires a live session');

select * from finish();
rollback;
