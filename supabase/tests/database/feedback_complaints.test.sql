begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;
select no_plan();

create function pg_temp.fixture(n integer) returns uuid language sql immutable as $$
  select ('fc000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.digest(n integer) returns text language sql immutable as $$
  select lpad(to_hex(n), 64, '0');
$$;

insert into auth.users (id, email, is_anonymous, banned_until)
select pg_temp.fixture(n), 'complaint-fixture-' || n || '@example.test', n = 6,
  case when n = 7 then now() + interval '1 day' end
from generate_series(1, 8) n;
insert into auth.sessions (id, user_id, not_after)
select pg_temp.fixture(n + 10), pg_temp.fixture(n),
  case when n = 8 then now() - interval '1 day' end
from generate_series(1, 8) n;

insert into api.stores (id, owner_id, public_slug, name, website_url)
values (pg_temp.fixture(20), pg_temp.fixture(1), 'synthetic-complaints-store', 'Synthetic tea shop', 'https://tea.example.test'),
       (pg_temp.fixture(21), pg_temp.fixture(2), 'synthetic-other-complaints-store', 'Synthetic bakery', 'https://bakery.example.test');
insert into private.zero_meo_store_members (organization_id, store_id, user_id, role, status)
select workspace.organization_id, workspace.store_id, pg_temp.fixture(grant_row.member),
  grant_row.role, grant_row.status
from private.zero_meo_store_workspaces workspace
join (values
  (20, 3, 'editor', 'active'), (20, 4, 'admin', 'active'), (20, 6, 'editor', 'active'),
  (20, 7, 'editor', 'active'), (20, 8, 'admin', 'suspended'), (21, 2, 'admin', 'active')
) grant_row(location, member, role, status) on workspace.store_id = pg_temp.fixture(grant_row.location);
insert into private.zero_meo_organization_members (organization_id, user_id, role)
select organization_id, pg_temp.fixture(5), 'editor'
from private.zero_meo_store_workspaces where store_id = pg_temp.fixture(20);

insert into api.interview_sessions (id, store_id)
select pg_temp.fixture(n), pg_temp.fixture(case when n = 34 then 21 else 20 end)
from generate_series(30, 38) n;
insert into private.interview_session_secrets (session_id, store_id, session_token_hash, expires_at)
select id, store_id, pg_temp.digest(n), now() + interval '10 minutes'
from generate_series(30, 38) n join api.interview_sessions on id = pg_temp.fixture(n);

create function pg_temp.submit(n integer, answer text, choice text, developer boolean default false)
returns jsonb language sql as $$
  select api.internal_claim_complaint_survey_v1(
    pg_temp.fixture(n), pg_temp.digest(n), pg_temp.digest(n + 100),
    pg_temp.digest(n + 200), pg_temp.digest(n + 300), 'survey', '{}',
    jsonb_build_object('schemaVersion', 3, 'answers', jsonb_build_object(
      'q_000000000001', jsonb_build_object('type', 'long_text', 'value', answer),
      'q_000000000002', jsonb_build_object('type', 'rating_5', 'value', 1)
    )),
    1, null, jsonb_build_array(answer), 1,
    case when developer then pg_temp.digest(n + 400) end,
    case when developer then 'q_000000000001' end, false,
    case when choice is not null then pg_temp.digest(n + 500) end, choice
  );
$$;
create function pg_temp.review(n integer default 1, location integer default 20)
returns jsonb language sql as $$
  select api.internal_feedback_complaints_v1(
    pg_temp.fixture(n), pg_temp.fixture(n + 10), pg_temp.fixture(location), null, null
  );
$$;
create function pg_temp.complaint(n integer)
returns uuid language sql as $$
  select id from private.feedback_complaint_consents where session_id = pg_temp.fixture(n);
$$;
create function pg_temp.assign(complaint uuid, assignee integer, expected integer default null,
  actor integer default 1, location integer default 20)
returns jsonb language sql as $$
  select api.internal_feedback_complaint_assign_v1(
    pg_temp.fixture(actor), pg_temp.fixture(actor + 10), pg_temp.fixture(location),
    complaint, pg_temp.fixture(assignee), pg_temp.fixture(expected)
  );
$$;

select is(private.feedback_complaint_theme('There was no long wait.'), null::text, 'an explicit absence of a wait complaint is excluded');
select is(private.feedback_complaint_theme('待ち時間が少し長かったです。'), 'wait_time', 'qualified Japanese wait wording matches');
select is(private.feedback_complaint_theme('車椅子で入れました。'), null::text, 'successful wheelchair access is excluded');
select is(private.feedback_complaint_theme('車いすで入れませんでした。'), 'access', 'a Japanese access complaint matches');

select is(pg_temp.submit(30, 'We waited too long for tea.', 'q_000000000001')->>'complaint_consent_saved',
  'true', 'written QR opt-in is recorded by the real submit RPC');
select is(pg_temp.submit(31, 'テーブルが汚れていました。', 'q_000000000001', true)->>'developer_consent_saved',
  'true', 'Developer API choice can be recorded separately on the same submission');
select is(pg_temp.submit(32, 'The food was cold.', null, true)->>'complaint_consent_saved',
  'false', 'Developer API consent does not imply complaint consent');
select is(pg_temp.submit(33, 'The food was cold.', null)->>'complaint_consent_saved',
  'false', 'submitted QR feedback without consent stays out');
select is(pg_temp.submit(33, 'The food was cold.', 'q_000000000001')->>'complaint_consent_saved',
  'false', 'replaying a completed survey cannot grant consent');
select is(pg_temp.submit(34, 'The staff were rude.', 'q_000000000001')->>'complaint_consent_saved',
  'true', 'a different store can have its own consent');
select is(pg_temp.submit(35, 'The food was cold.', 'q_000000000002')->>'complaint_consent_saved',
  'false', 'a non-written answer cannot grant complaint consent');
select is(pg_temp.submit(36, 'お茶がおいしかったです。', 'q_000000000001')->>'complaint_consent_saved',
  'true', 'permission is stored even if no complaint theme matches');
select is(pg_temp.submit(37, 'The food was cold.', 'q_000000000001')->>'complaint_consent_saved',
  'true', 'a consented answer has a withdrawal receipt');
select is(pg_temp.submit(38, 'The food was cold.', 'q_000000000001')->>'complaint_consent_saved',
  'true', 'a first-party QR answer can be checked again later');

-- Simulate a mismatched source and a previously withdrawn response.
update private.feedback_complaint_consents set location_id = pg_temp.fixture(21)
where session_id = pg_temp.fixture(38);
select ok(api.internal_withdraw_feedback_sharing_v1(pg_temp.digest(537)), 'pre-read withdrawal succeeds');
insert into private.developer_api_evidence (id, location_id, kind, facts, observed_at)
values (pg_temp.fixture(40), pg_temp.fixture(20), 'owned_profile', '{"text":"The food was cold."}', now());
insert into private.meo_review_inbox (id, store_id, provider, rating, review_text)
values (pg_temp.fixture(41), pg_temp.fixture(20), 'google_business', 1, 'The food was cold.');

select is((select count(*) from private.developer_api_survey_consent where session_id = pg_temp.fixture(30)),
  0::bigint, 'complaint consent does not expose answers to Developer API');
select is((select count(*) from private.outbox_events where store_id in (pg_temp.fixture(20), pg_temp.fixture(21))),
  0::bigint, 'complaint consent and submissions do not produce webhook outbox events');
select is((select array_agg(item->>'theme' order by item->>'theme')
  from jsonb_array_elements(pg_temp.review()->'data'->'complaints') item),
  array['cleanliness', 'wait_time'], 'only eligible selected written originals match the English and Japanese themes');
select is(jsonb_array_length(pg_temp.review(4)->'data'->'complaints'), 2, 'an active store admin can read the queue');
select is(jsonb_array_length(pg_temp.review(2, 21)->'data'->'complaints'), 1, 'mismatched store linkage is excluded');
select is(pg_temp.review(2)->>'error', 'FORBIDDEN', 'other-store owner cannot read');
select is(pg_temp.review(3)->>'error', 'FORBIDDEN', 'an editor cannot browse original text');
select is(pg_temp.review(6)->>'error', 'UNAUTHORIZED', 'anonymous auth users cannot read');
select is(pg_temp.review(7)->>'error', 'UNAUTHORIZED', 'banned auth users cannot read');
select is(pg_temp.review(8)->>'error', 'UNAUTHORIZED', 'expired sessions cannot read');
select is(pg_temp.review()->'data'->'nextCursor', 'null'::jsonb, 'short page has no next cursor');

select is((select array_agg((item->>'id')::uuid order by item->>'id')
  from jsonb_array_elements(pg_temp.review()->'data'->'members') item),
  array[pg_temp.fixture(1), pg_temp.fixture(3), pg_temp.fixture(4), pg_temp.fixture(5)],
  'roster contains current direct and organization grants only');
select is(pg_temp.assign(pg_temp.complaint(30), 2)->>'error', 'INVALID_ASSIGNEE', 'other-store member cannot be assigned');
select is(pg_temp.assign(pg_temp.complaint(30), 6)->>'error', 'INVALID_ASSIGNEE', 'anonymous member cannot be assigned');
select is(pg_temp.assign(pg_temp.complaint(30), 7)->>'error', 'INVALID_ASSIGNEE', 'banned member cannot be assigned');
select is(pg_temp.assign(pg_temp.complaint(30), 8)->>'error', 'INVALID_ASSIGNEE', 'suspended member cannot be assigned');
select is(pg_temp.assign(pg_temp.complaint(34), 3)->>'error', 'NOT_FOUND', 'other-store consent cannot be assigned here');
select is(pg_temp.assign(pg_temp.complaint(37), 3)->>'error', 'NOT_FOUND', 'withdrawn consent cannot be assigned');
select is(pg_temp.assign(pg_temp.complaint(36), 3)->>'error', 'NOT_FOUND', 'unclassified QR answer is outside the queue');
select is(pg_temp.assign(pg_temp.fixture(40), 3)->>'error', 'NOT_FOUND', 'operator evidence cannot be assigned');
select is(pg_temp.assign(pg_temp.fixture(41), 3)->>'error', 'NOT_FOUND', 'a GBP review cannot be assigned');
select is(pg_temp.assign(pg_temp.fixture(42), 3)->>'error', 'NOT_FOUND', 'an unknown source cannot be assigned');
select is(pg_temp.assign(pg_temp.fixture(32), 3)->>'error', 'NOT_FOUND', 'a Developer API-only answer is not assignable');
select is(pg_temp.assign(pg_temp.complaint(30), 3, null, 2)->>'error', 'FORBIDDEN', 'another store owner cannot mutate');
select is(pg_temp.assign(pg_temp.complaint(30), 3, null, 3)->>'error', 'FORBIDDEN', 'an editor cannot mutate the queue');

select is(pg_temp.assign(pg_temp.complaint(30), 3)->'data'->>'assigneeId', pg_temp.fixture(3)::text,
  'owner assigns a current direct member');
select is(pg_temp.assign(pg_temp.complaint(30), 3)->'data'->>'assigneeId', pg_temp.fixture(3)::text,
  'retry of the same assignment is safe');
select is(pg_temp.assign(pg_temp.complaint(30), 5)->>'error', 'CONFLICT', 'stale assignment updates do not overwrite');
select is(pg_temp.assign(pg_temp.complaint(31), 5, null, 4)->'data'->>'assigneeId', pg_temp.fixture(5)::text,
  'admin can assign an organization member eligible for this store');
select is(pg_temp.assign(pg_temp.complaint(31), null, 5)->'data'->'assigneeId', 'null'::jsonb, 'a manager can unassign');

update private.zero_meo_store_members set status = 'suspended'
where store_id = pg_temp.fixture(20) and user_id in (pg_temp.fixture(3), pg_temp.fixture(4));
select is((select item->'assigneeId' from jsonb_array_elements(pg_temp.review()->'data'->'complaints') item
  where item->>'id' = pg_temp.complaint(30)::text),
  'null'::jsonb, 'the next read suppresses a suspended assignee');
select is(pg_temp.assign(pg_temp.complaint(30), 3, 3)->>'error', 'INVALID_ASSIGNEE', 'retries cannot resurrect a suspended grant');
select is(pg_temp.assign(pg_temp.complaint(30), 5, null, 4)->>'error', 'FORBIDDEN', 'an admin loses mutation access when suspended');
select is(pg_temp.review(4)->>'error', 'FORBIDDEN', 'an admin loses read access when suspended');
select is(pg_temp.assign(pg_temp.complaint(30), 5)->'data'->>'assigneeId', pg_temp.fixture(5)::text,
  'owner can reassign after previous member is suspended');

select ok(api.internal_withdraw_feedback_sharing_v1(pg_temp.digest(530)), 'complaint withdrawal succeeds');
select ok(api.internal_withdraw_feedback_sharing_v1(pg_temp.digest(530)), 'complaint withdrawal is idempotent');
select is(pg_temp.assign(pg_temp.complaint(30), 5, 5)->>'error', 'NOT_FOUND', 'assignment retry checks withdrawal before replay');
select is((select count(*) from private.feedback_complaint_assignments where consent_id = pg_temp.complaint(30)),
  0::bigint, 'withdrawal deletes the assignment record');
select is(jsonb_array_length(pg_temp.review()->'data'->'complaints'), 1, 'withdrawn original is absent from the next read');

select ok(api.internal_withdraw_feedback_sharing_v1(pg_temp.digest(431)), 'an existing Developer API receipt still works');
select is(jsonb_array_length(pg_temp.review()->'data'->'complaints'), 1, 'Developer API withdrawal leaves independent complaint consent active');
select ok(api.internal_withdraw_feedback_sharing_v1(pg_temp.digest(531)), 'the separate complaint receipt still works');
select ok(not api.internal_withdraw_feedback_sharing_v1(pg_temp.digest(999)), 'an unknown receipt cannot revoke anything');
select is(jsonb_array_length(pg_temp.review()->'data'->'complaints'), 0, 'all withdrawn answers are excluded');

select ok(
  not has_function_privilege('authenticated', 'api.internal_feedback_complaints_v1(uuid,uuid,uuid,timestamptz,uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'api.internal_feedback_complaint_assign_v1(uuid,uuid,uuid,uuid,uuid,uuid)', 'EXECUTE')
  and not has_table_privilege('service_role', 'private.feedback_complaint_consents', 'SELECT')
  and not has_table_privilege('authenticated', 'private.feedback_complaint_assignments', 'UPDATE')
  and has_function_privilege('service_role', 'api.internal_feedback_complaint_assign_v1(uuid,uuid,uuid,uuid,uuid,uuid)', 'EXECUTE'),
  'direct browser access is denied and owner functions run through the service boundary');

insert into api.interview_sessions (id, store_id, interview_complete, structured_answers_json)
select pg_temp.fixture(n), pg_temp.fixture(20), true,
  '{"schemaVersion":3,"answers":{"q_000000000001":{"type":"long_text","value":"We waited too long."}}}'
from generate_series(100, 125) n;
insert into private.feedback_complaint_consents (id, session_id, location_id, question_id, purpose_version, withdrawal_hash, granted_at)
select pg_temp.fixture(n + 50), pg_temp.fixture(n), pg_temp.fixture(20), 'q_000000000001', 1, pg_temp.digest(n + 500), now()
from generate_series(100, 125) n;
create temp table complaint_first_page as select pg_temp.review()->'data' as data;
select is((select jsonb_array_length(data->'complaints') from complaint_first_page), 25, 'first page is bounded');
select is((select data->'nextCursor'->>'id' from complaint_first_page), pg_temp.fixture(151)::text,
  'cursor uses a stable tie-breaker for identical timestamps');
select is((select api.internal_feedback_complaints_v1(pg_temp.fixture(1), pg_temp.fixture(11), pg_temp.fixture(20),
  (data->'nextCursor'->>'receivedAt')::timestamptz, (data->'nextCursor'->>'id')::uuid
)->'data'->'complaints'->0->>'id' from complaint_first_page), pg_temp.fixture(150)::text,
  'next page resumes after the last visible record');

select * from finish();
rollback;
