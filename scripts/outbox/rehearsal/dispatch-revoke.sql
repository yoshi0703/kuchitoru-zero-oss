do $$
declare
  v_recipient uuid;
begin
  select id into strict v_recipient from private.developer_api_tokens where token_hash = repeat('9', 64);
  if api.internal_developer_api_admin_v1(
    'e1000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000005', 'revoke',
    jsonb_build_object('tokenId', v_recipient), repeat('5', 64), null
  ) #>> '{token,revokedAt}' is null then raise exception 'Synthetic recipient revocation failed'; end if;
  if not exists (
    select 1 from private.developer_api_tokens where token_hash = repeat('a', 64) and revoked_at is null
  ) then raise exception 'Fixture revoked the creator instead of the recipient'; end if;
end;
$$;
