begin;

insert into auth.users (id, email) values
  ('d0000000-0000-4000-8000-000000000003', 'rehearsal-operator@example.test');

insert into auth.sessions (id, user_id) values
  ('d0000000-0000-4100-8000-000000000001', 'd0000000-0000-4000-8000-000000000001'),
  ('d0000000-0000-4100-8000-000000000002', 'd0000000-0000-4000-8000-000000000002'),
  ('d0000000-0000-4100-8000-000000000003', 'd0000000-0000-4000-8000-000000000003');

insert into private.zero_meo_store_members (organization_id, store_id, user_id, role)
select organization_id, store_id, 'd0000000-0000-4000-8000-000000000003',
  case when store_id = 'd0000000-0000-4000-8000-000000000011' then 'admin' else 'analyst' end
from private.zero_meo_store_workspaces
where store_id in ('d0000000-0000-4000-8000-000000000011', 'd0000000-0000-4000-8000-000000000012');

-- v1 had no Developer API consent. The new consent belongs only to the v2 response.
insert into api.interview_sessions (id, store_id, locale, status, interview_complete, completed_at, rating, survey_revision, structured_answers_json)
values ('d0000000-0000-4000-8000-000000000023', 'd0000000-0000-4000-8000-000000000011', 'en', 'completed', true, now(), 5, 1,
  '{"schemaVersion":3,"answers":{"q_000000000005":{"type":"long_text","value":"Fresh cake"}}}');
insert into private.developer_api_survey_consent (session_id, location_id, question_id, withdrawal_hash, disclosure_version)
values ('d0000000-0000-4000-8000-000000000023', 'd0000000-0000-4000-8000-000000000011',
  'q_000000000005', repeat('c', 64), 1);

commit;
