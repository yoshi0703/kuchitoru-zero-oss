-- The transport fixture pins a synthetic receiver. The recipient is bound to
-- the scoped token that the synthetic confirmed owner issued via C.
do $$
begin
  if api.internal_developer_api_admin_v1(
    'e1000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000005', 'create',
    '{"label":"Synthetic receiver","locationIds":["e1000000-0000-4000-8000-000000000002"],
      "scopes":["audit:read","feedback:read","proposals:read","proposals:write","reports:write"]}', repeat('6', 64), repeat('6', 64)
  ) ->> 'issued' is distinct from 'true' then raise exception 'Synthetic scoped recipient issuance failed'; end if;
end;
$$;

insert into private.outbox_destinations (id, store_id, url, recipient_token_id)
select 'e1000000-0000-4000-8000-000000000003',
  'e1000000-0000-4000-8000-000000000002',
  'https://receiver.example.com/webhook/kuchitoru-outbox', id
from private.developer_api_tokens where token_hash = repeat('6', 64);
