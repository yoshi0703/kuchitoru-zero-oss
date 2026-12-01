begin;

insert into auth.users (id, email) values
  ('d0000000-0000-4000-8000-000000000001', 'rehearsal-a@example.test'),
  ('d0000000-0000-4000-8000-000000000002', 'rehearsal-b@example.test');

insert into api.stores (id, owner_id, public_slug, name) values
  ('d0000000-0000-4000-8000-000000000011', 'd0000000-0000-4000-8000-000000000001', 'recovery-fixture-a', 'Rehearsal Cafe A'),
  ('d0000000-0000-4000-8000-000000000012', 'd0000000-0000-4000-8000-000000000002', 'recovery-fixture-b', 'Rehearsal Cafe B');

insert into private.store_survey_revisions (store_id, revision, config_json, source)
select id, 1, survey_config_json, 'preset' from api.stores;

insert into api.interview_sessions (id, store_id, locale, status, interview_complete, completed_at, rating, survey_revision, structured_answers_json) values
  ('d0000000-0000-4000-8000-000000000021', 'd0000000-0000-4000-8000-000000000011', 'ja',
    'completed', true, now(), 4, 1, '{"schemaVersion":3,"answers":{"q_000000000005":{"type":"long_text","value":"おいしいコーヒー"}}}'),
  ('d0000000-0000-4000-8000-000000000022', 'd0000000-0000-4000-8000-000000000012', 'en',
    'completed', true, now(), 3, 1, '{"schemaVersion":3,"answers":{"q_000000000005":{"type":"long_text","value":"Good tea"}}}');

insert into api.interview_messages (session_id, store_id, sequence, role, content, idempotency_key_hash) values
  ('d0000000-0000-4000-8000-000000000021', 'd0000000-0000-4000-8000-000000000011', 1, 'user', 'おいしいコーヒー', repeat('a', 64)),
  ('d0000000-0000-4000-8000-000000000022', 'd0000000-0000-4000-8000-000000000012', 1, 'user', 'Good tea', repeat('b', 64));

update private.store_runtime_limits
set retention_days = 45
where store_id = 'd0000000-0000-4000-8000-000000000011';

commit;
