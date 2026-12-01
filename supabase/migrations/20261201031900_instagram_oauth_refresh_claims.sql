-- A short, store-specific lease keeps overlapping requests from calling the
-- Instagram refresh endpoint on the same credential.
create table private.meo_instagram_refresh_claims (
  store_id uuid primary key,
  provider text not null default 'instagram' check (provider = 'instagram'),
  claim_id uuid not null,
  credential_iv text not null,
  key_version smallint not null,
  expires_at timestamptz not null,
  foreign key (store_id, provider)
    references private.meo_provider_connections (store_id, provider) on delete cascade
);

alter table private.meo_instagram_refresh_claims enable row level security;
revoke all on table private.meo_instagram_refresh_claims from public, anon, authenticated, service_role;

create function api.internal_meo_claim_instagram_refresh(
  p_actor_id uuid,
  p_store_id uuid,
  p_expected_iv text,
  p_expected_key_version smallint
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_claim_id uuid;
begin
  if coalesce(api.internal_zero_meo_workspace_authorize(p_actor_id, p_store_id) ->> 'role', '')
    not in ('owner', 'admin', 'editor')
  then
    raise exception using errcode = 'P0001', message = 'STORE_OPERATOR_REQUIRED';
  end if;

  -- The IV and generation identify the exact AES-GCM write observed by Edge.
  -- Lock the connection before the claim to match the order used by DELETE.
  perform 1
  from private.meo_provider_connections connection
  where connection.store_id = p_store_id and connection.provider = 'instagram'
    and connection.status = 'active'
    and connection.credential_iv = p_expected_iv
    and connection.key_version = p_expected_key_version
    and connection.expires_at <= clock_timestamp() + interval '5 minutes'
  for update;
  if not found then
    return null;
  end if;

  insert into private.meo_instagram_refresh_claims as claim (
    store_id, claim_id, credential_iv, key_version, expires_at
  ) values (
    p_store_id, gen_random_uuid(), p_expected_iv, p_expected_key_version,
    clock_timestamp() + interval '2 minutes'
  )
  on conflict (store_id) do update
    set claim_id = excluded.claim_id, credential_iv = excluded.credential_iv,
        key_version = excluded.key_version, expires_at = excluded.expires_at
  where claim.expires_at <= clock_timestamp()
    or claim.credential_iv <> excluded.credential_iv
    or claim.key_version <> excluded.key_version
  returning claim.claim_id into v_claim_id;

  return v_claim_id;
end;
$$;

create function api.internal_meo_finish_instagram_refresh(
  p_actor_id uuid,
  p_store_id uuid,
  p_claim_id uuid,
  p_credential_ciphertext text,
  p_credential_iv text,
  p_key_version smallint,
  p_expires_at timestamptz
) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_claim private.meo_instagram_refresh_claims%rowtype;
begin
  if coalesce(api.internal_zero_meo_workspace_authorize(p_actor_id, p_store_id) ->> 'role', '')
    not in ('owner', 'admin', 'editor')
  then
    raise exception using errcode = 'P0001', message = 'STORE_OPERATOR_REQUIRED';
  end if;
  if p_credential_ciphertext is null
    or char_length(p_credential_ciphertext) not between 24 and 32768
    or p_credential_iv is null or char_length(p_credential_iv) not between 16 and 64
    or p_key_version is null or p_key_version <= 0
    or p_expires_at is null or p_expires_at <= clock_timestamp()
  then
    raise exception using errcode = '22023', message = 'INVALID_EXTERNAL_CONNECTION';
  end if;

  perform 1
  from private.meo_provider_connections connection
  where connection.store_id = p_store_id and connection.provider = 'instagram'
  for update;
  if not found then
    return false;
  end if;

  delete from private.meo_instagram_refresh_claims claim
  where claim.store_id = p_store_id and claim.claim_id = p_claim_id
    and claim.expires_at > clock_timestamp()
  returning claim.* into v_claim;
  if not found then
    return false;
  end if;

  update private.meo_provider_connections connection
  set credential_ciphertext = p_credential_ciphertext,
      credential_iv = p_credential_iv, key_version = p_key_version,
      expires_at = p_expires_at, last_error_code = null
  where connection.store_id = p_store_id and connection.provider = 'instagram'
    and connection.status = 'active'
    and connection.credential_iv = v_claim.credential_iv
    and connection.key_version = v_claim.key_version
    and p_key_version >= connection.key_version;
  return found;
end;
$$;

revoke all on function api.internal_meo_claim_instagram_refresh(uuid, uuid, text, smallint) from public, anon, authenticated;
grant execute on function api.internal_meo_claim_instagram_refresh(uuid, uuid, text, smallint) to service_role;
revoke all on function api.internal_meo_finish_instagram_refresh(uuid, uuid, uuid, text, text, smallint, timestamptz) from public, anon, authenticated;
grant execute on function api.internal_meo_finish_instagram_refresh(uuid, uuid, uuid, text, text, smallint, timestamptz) to service_role;

-- Older Edge instances cannot bypass the Instagram claim during a rollout.
create or replace function api.internal_meo_refresh_connection(
  p_actor_id uuid,
  p_store_id uuid,
  p_provider text,
  p_credential_ciphertext text,
  p_credential_iv text,
  p_key_version smallint,
  p_expires_at timestamptz
) returns void
language plpgsql set search_path = ''
as $$
declare
  v_access jsonb;
begin
  v_access := api.internal_zero_meo_workspace_authorize(p_actor_id, p_store_id);
  if coalesce(v_access ->> 'role', '') not in ('owner', 'admin', 'editor') then
    raise exception using errcode = 'P0001', message = 'STORE_OPERATOR_REQUIRED';
  end if;
  if p_provider = 'instagram' then
    raise exception using errcode = 'P0001', message = 'INSTAGRAM_REFRESH_CLAIM_REQUIRED';
  end if;
  if p_provider is distinct from 'google_business'
    or p_credential_ciphertext is null
    or char_length(p_credential_ciphertext) not between 24 and 32768
    or p_credential_iv is null
    or char_length(p_credential_iv) not between 16 and 64
    or p_key_version is null or p_key_version <= 0
    or p_expires_at is null or p_expires_at <= statement_timestamp()
  then
    raise exception using errcode = '22023', message = 'INVALID_EXTERNAL_CONNECTION';
  end if;
  update private.meo_provider_connections connection
  set credential_ciphertext = p_credential_ciphertext,
      credential_iv = p_credential_iv,
      key_version = p_key_version,
      expires_at = p_expires_at,
      status = 'active',
      last_error_code = null
  where connection.store_id = p_store_id and connection.provider = p_provider;
  if not found then
    raise exception using errcode = 'P0001', message = 'EXTERNAL_CONNECTION_NOT_FOUND';
  end if;
end;
$$;
