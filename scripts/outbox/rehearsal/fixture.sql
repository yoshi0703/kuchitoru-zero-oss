insert into auth.users (id, email, email_confirmed_at) values
  ('e1000000-0000-4000-8000-000000000001', 'outbox-rehearsal@example.test', clock_timestamp());
insert into api.stores (id, owner_id, public_slug, name) values
  ('e1000000-0000-4000-8000-000000000002', 'e1000000-0000-4000-8000-000000000001',
    'outbox-rehearsal-fixture', 'Synthetic outbox rehearsal');
-- Registration is normally verified over public TLS. Only this disposable
-- database fixture inserts the local test receiver directly.
insert into private.outbox_destinations (id, store_id, url) values
  ('e1000000-0000-4000-8000-000000000003', 'e1000000-0000-4000-8000-000000000002',
    'https://receiver.example.com/webhook/kuchitoru-outbox');
insert into api.interview_sessions (id, store_id) values
  ('e1000000-0000-4000-8000-000000000004', 'e1000000-0000-4000-8000-000000000002');
insert into private.interview_session_secrets (session_id, store_id, session_token_hash, expires_at)
  values ('e1000000-0000-4000-8000-000000000004', 'e1000000-0000-4000-8000-000000000002',
    repeat('a', 64), now() + interval '10 minutes');

set role service_role;
select api.internal_claim_interview_turn(
  'e1000000-0000-4000-8000-000000000004',
  repeat('a', 64), repeat('b', 64), repeat('c', 64), repeat('d', 64),
  'survey', 'Synthetic answer', '{}',
  '{"serviceUsed":"Synthetic service","memorablePoints":"Synthetic note"}'
);
reset role;
