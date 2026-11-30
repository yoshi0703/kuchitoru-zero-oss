insert into api.stores (id, owner_id, owner_store_slot, public_slug, name)
values ('e4000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001',
  2, 'outbox-rehearsal-other-store', 'Synthetic other store');

do $$
declare
  v_store constant uuid := 'e1000000-0000-4000-8000-000000000002';
  v_old constant uuid := 'e1000000-0000-4000-8000-000000000003';
  v_creator uuid;
  v_recipient uuid;
  v_new uuid;
  v_proposal jsonb;
  v_payload constant jsonb := '{"locationId":"e1000000-0000-4000-8000-000000000002","kind":"verify_location_status"}';
begin
  select id into strict v_creator from private.developer_api_tokens where token_hash = repeat('a', 64);
  begin
    perform api.internal_outbox_register_destination('e4000000-0000-4000-8000-000000000001',
      'https://receiver.example.com/webhook/kuchitoru-outbox', v_creator);
    raise exception 'A token registered a destination for another store';
  exception when insufficient_privilege then null;
  end;

  if api.internal_developer_api_admin_v1(
    'e1000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000005', 'create',
    '{"label":"Synthetic scoped recipient","locationIds":["e1000000-0000-4000-8000-000000000002"],
      "scopes":["proposals:write"]}', repeat('2', 64), repeat('9', 64)
  ) ->> 'issued' is distinct from 'true' then raise exception 'Synthetic recipient issuance failed'; end if;
  select id into strict v_recipient from private.developer_api_tokens where token_hash = repeat('9', 64);

  v_proposal := api.internal_developer_api_request_v1(repeat('a', 64), 'create_proposal', v_payload, repeat('3', 64));
  if v_proposal #>> '{data,id}' is null then raise exception 'Synthetic pre-change proposal failed'; end if;
  if not api.internal_outbox_disable_destination(v_old) then raise exception 'Synthetic disable failed'; end if;
  v_new := api.internal_outbox_register_destination(v_store,
    'https://receiver.example.com/webhook/kuchitoru-outbox', v_recipient);
  if v_new = v_old or exists (select 1 from private.outbox_deliveries where destination_id = v_new)
    or api.internal_outbox_claim_v2() is distinct from '{"skipped":true}'::jsonb
  then raise exception 'Destination change inherited old queued work'; end if;

  v_proposal := api.internal_developer_api_request_v1(repeat('a', 64), 'create_proposal', v_payload, repeat('4', 64));
  if v_proposal #>> '{data,id}' is null or not exists (
    select 1 from private.outbox_deliveries where destination_id = v_new and state = 'pending'
  ) then raise exception 'Positive recipient binding did not queue a future proposal'; end if;
end;
$$;
