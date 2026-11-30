-- The transport fixture pins a synthetic receiver. The recipient is bound to
-- the scoped token that the synthetic confirmed owner issued via C.
insert into private.outbox_destinations (id, store_id, url, recipient_token_id)
select 'e1000000-0000-4000-8000-000000000003',
  'e1000000-0000-4000-8000-000000000002',
  'https://receiver.example.com/webhook/kuchitoru-outbox', id
from private.developer_api_tokens where token_hash = repeat('a', 64);
