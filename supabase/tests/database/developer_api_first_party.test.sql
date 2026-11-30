begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

insert into auth.users (id, email, is_anonymous)
values ('c1000000-0000-4000-8000-000000000001', 'developer-evidence@example.test', false);
insert into auth.sessions (id, user_id)
values ('c1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000001');
insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, website_url)
values ('c1000000-0000-4000-8000-000000000011', 'c1000000-0000-4000-8000-000000000001',
  1, 'developer-evidence-fixture-one', 'Fixture one', 'https://shop.example'),
  ('c1000000-0000-4000-8000-000000000012', 'c1000000-0000-4000-8000-000000000001',
  2, 'developer-evidence-fixture-two', 'Fixture two', 'https://other.example');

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

select ok(private.developer_api_source_matches('c1000000-0000-4000-8000-000000000011', 'https://shop.example'),
  'website evidence must match the store registry origin');
select ok(not private.developer_api_source_matches('c1000000-0000-4000-8000-000000000012', 'https://shop.example'),
  'website evidence can never establish source for a different store');
select * from finish();
rollback;
