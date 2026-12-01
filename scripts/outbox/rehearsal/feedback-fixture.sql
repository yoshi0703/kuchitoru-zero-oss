insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, status, published_at, google_review_url)
values ('e4000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001',
  2, 'outbox-rehearsal-other-store', 'Synthetic other store', 'published', clock_timestamp(),
  'https://rehearsal.example.test/reviews');

insert into auth.users (id, email, email_confirmed_at)
values ('e5000000-0000-4000-8000-000000000001', 'foreign-synthetic@example.test', now());
insert into auth.sessions (id, user_id)
values ('e5000000-0000-4000-8000-000000000005', 'e5000000-0000-4000-8000-000000000001');
insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, status, published_at, google_review_url)
values ('e5000000-0000-4000-8000-000000000002', 'e5000000-0000-4000-8000-000000000001',
  1, 'outbox-rehearsal-foreign-store', 'Synthetic foreign tenant', 'published', clock_timestamp(),
  'https://rehearsal.example.test/reviews');

do $$
declare
  v_original constant uuid := 'e1000000-0000-4000-8000-000000000003';
  v_store constant uuid := 'e1000000-0000-4000-8000-000000000002';
  v_other constant uuid := 'e4000000-0000-4000-8000-000000000001';
  v_foreign constant uuid := 'e5000000-0000-4000-8000-000000000002';
  v_recipient uuid;
  v_other_destination uuid;
begin
  perform api.internal_outbox_enable_feedback_disclosure(v_original, 'Synthetic rehearsal receiver');
  if api.internal_developer_api_admin_v1(
    'e1000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000005', 'create',
    '{"label":"Synthetic feedback only","locationIds":["e1000000-0000-4000-8000-000000000002","e4000000-0000-4000-8000-000000000001"],
      "scopes":["feedback:read"]}', repeat('7', 64), repeat('7', 64)
  ) ->> 'issued' is distinct from 'true' then raise exception 'Synthetic feedback recipient issuance failed'; end if;
  select id into strict v_recipient from private.developer_api_tokens where token_hash = repeat('7', 64);
  v_other_destination := api.internal_outbox_register_destination(v_other, 'https://other.example.com/receiver', v_recipient);
  perform api.internal_outbox_enable_feedback_disclosure(v_other_destination, 'Synthetic other receiver');
  perform api.internal_outbox_register_destination(v_store, 'https://replacement.example.com/receiver', v_recipient);
  if api.internal_developer_api_admin_v1(
    'e5000000-0000-4000-8000-000000000001', 'e5000000-0000-4000-8000-000000000005', 'create',
    '{"label":"Synthetic foreign recipient","locationIds":["e5000000-0000-4000-8000-000000000002"],
      "scopes":["feedback:read"]}', repeat('8', 64), repeat('8', 64)
  ) ->> 'issued' is distinct from 'true' then raise exception 'Synthetic foreign recipient issuance failed'; end if;
  select id into strict v_recipient from private.developer_api_tokens where token_hash = repeat('8', 64);
  perform api.internal_outbox_enable_feedback_disclosure(
    api.internal_outbox_register_destination(v_foreign, 'https://foreign.example.com/receiver', v_recipient),
    'Synthetic foreign receiver'
  );
end;
$$;
