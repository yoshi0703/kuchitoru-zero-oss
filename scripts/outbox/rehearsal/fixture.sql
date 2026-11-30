-- Registration is normally verified over public TLS. Only this disposable
-- database fixture inserts the local test receiver directly.
insert into private.outbox_destinations (id, store_id, url) values
  ('e1000000-0000-4000-8000-000000000003', 'e1000000-0000-4000-8000-000000000002',
    'https://receiver.example.com/webhook/kuchitoru-outbox');
