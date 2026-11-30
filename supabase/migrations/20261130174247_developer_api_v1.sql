-- Private storage. Only the two narrow, service-role RPCs are exposed to PostgREST.
create table private.developer_api_tokens (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  label text not null check (char_length(label) between 1 and 80),
  location_ids uuid[] not null check (cardinality(location_ids) between 1 and 25),
  scopes text[] not null check (
    cardinality(scopes) between 1 and 4 and
    scopes <@ array['locations:read', 'proposals:read', 'proposals:write', 'reports:write']
  ),
  created_at timestamptz not null default statement_timestamp(),
  expires_at timestamptz not null default statement_timestamp() + interval '90 days',
  revoked_at timestamptz,
  rate_window timestamptz,
  rate_count integer not null default 0
);
create index developer_api_tokens_member_idx on private.developer_api_tokens (member_id);

create table private.developer_api_admin_operations (
  member_id uuid not null references auth.users(id) on delete cascade,
  key_hash text not null,
  operation text not null,
  request jsonb not null,
  token_id uuid not null references private.developer_api_tokens(id) on delete cascade,
  primary key (member_id, key_hash)
);
create index developer_api_admin_operations_token_idx on private.developer_api_admin_operations (token_id);

create table private.developer_api_operations (
  token_id uuid not null references private.developer_api_tokens(id) on delete cascade,
  key_hash text not null,
  operation text not null,
  request jsonb not null,
  response jsonb not null,
  primary key (token_id, key_hash)
);

-- Internal recommendations have no approval state or execution linkage.
create table private.developer_api_proposals (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references api.stores(id) on delete cascade,
  kind text not null check (kind = 'verify_location_status'),
  created_at timestamptz not null default statement_timestamp()
);
create index developer_api_proposals_location_idx on private.developer_api_proposals (location_id);

create table private.developer_api_access_log (
  id bigint generated always as identity primary key,
  token_id uuid not null references private.developer_api_tokens(id) on delete cascade,
  operation text not null,
  location_id uuid,
  outcome text not null check (outcome in ('served', 'replayed')),
  occurred_at timestamptz not null default statement_timestamp()
);
create index developer_api_access_log_token_idx on private.developer_api_access_log (token_id);

alter table private.developer_api_tokens enable row level security;
alter table private.developer_api_admin_operations enable row level security;
alter table private.developer_api_operations enable row level security;
alter table private.developer_api_proposals enable row level security;
alter table private.developer_api_access_log enable row level security;
revoke all on private.developer_api_tokens, private.developer_api_admin_operations,
  private.developer_api_operations, private.developer_api_proposals, private.developer_api_access_log
  from public, anon, authenticated, service_role;

create function private.developer_api_token_metadata(p_token private.developer_api_tokens)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_token.id, 'label', p_token.label, 'locationIds', p_token.location_ids,
    'scopes', p_token.scopes, 'createdAt', p_token.created_at,
    'expiresAt', p_token.expires_at, 'revokedAt', p_token.revoked_at
  );
$$;

create function api.internal_developer_api_admin_v1(
  p_member_id uuid, p_session_id uuid, p_operation text, p_input jsonb,
  p_key_hash text, p_token_hash text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_locations jsonb;
  v_location_ids uuid[];
  v_scopes text[];
  v_token private.developer_api_tokens%rowtype;
  v_previous private.developer_api_admin_operations%rowtype;
begin
  -- The owner Edge Function verifies the JWT. Require its session to be live.
  if not exists (
    select 1 from auth.sessions session
    join auth.users member on member.id = session.user_id
    where session.id = p_session_id and member.id = p_member_id
      and (session.not_after is null or session.not_after > statement_timestamp())
      and member.is_anonymous is false
      and (member.banned_until is null or member.banned_until <= statement_timestamp())
  ) then
    return jsonb_build_object('error', 'UNAUTHORIZED');
  end if;

  if p_operation in ('create', 'revoke') then
    if p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$' then
      return jsonb_build_object('error', 'INVALID_INPUT');
    end if;
    perform pg_advisory_xact_lock(hashtextextended('developer_api_admin:' || p_member_id::text, 0));
  end if;

  if p_operation in ('list', 'create') then
    select coalesce(jsonb_agg(jsonb_build_object('id', store->'id', 'name', store->'name')), '[]')
    into v_locations
    from jsonb_array_elements(api.internal_zero_meo_accessible_stores(p_member_id)) store
    where store->>'access_role' in ('owner', 'admin');
  end if;
  if p_operation = 'list' then
    return jsonb_build_object(
      'locations', v_locations, 'tokens', coalesce((
        select jsonb_agg(private.developer_api_token_metadata(token) order by token.created_at desc, token.id)
        from private.developer_api_tokens token where token.member_id = p_member_id
      ), '[]')
    );
  end if;
  if p_operation is null or p_operation not in ('create', 'revoke') then
    return jsonb_build_object('error', 'INVALID_INPUT');
  end if;

  if p_operation = 'create' then
    select array_agg(value::uuid order by value) into v_location_ids
    from jsonb_array_elements_text(p_input->'locationIds');
    select array_agg(value order by value) into v_scopes from jsonb_array_elements_text(p_input->'scopes');
    if v_location_ids is null or exists (
      select 1 from unnest(v_location_ids) requested(location_id)
      where not exists (
        select 1 from jsonb_array_elements(v_locations) store where store->>'id' = requested.location_id::text
      )
    ) then
      return jsonb_build_object('error', 'FORBIDDEN');
    end if;
  end if;

  select * into v_previous from private.developer_api_admin_operations
  where member_id = p_member_id and key_hash = p_key_hash;
  if found then
    if v_previous.operation <> p_operation or v_previous.request <> p_input then
      return jsonb_build_object('error', 'IDEMPOTENCY_CONFLICT');
    end if;
    select * into strict v_token from private.developer_api_tokens where id = v_previous.token_id;
    return jsonb_build_object('token', private.developer_api_token_metadata(v_token), 'issued', false);
  end if;

  if p_operation = 'create' then
    if (select count(*) from private.developer_api_tokens
        where member_id = p_member_id and revoked_at is null and expires_at > statement_timestamp()) >= 20 then
      return jsonb_build_object('error', 'TOKEN_LIMIT_REACHED');
    end if;
    insert into private.developer_api_tokens (member_id, label, location_ids, scopes, token_hash)
    values (p_member_id, p_input->>'label', v_location_ids, v_scopes, p_token_hash)
    returning * into v_token;
  else
    update private.developer_api_tokens
    set revoked_at = coalesce(revoked_at, clock_timestamp())
    where id = (p_input->>'tokenId')::uuid and member_id = p_member_id
    returning * into v_token;
    if not found then
      return jsonb_build_object('error', 'NOT_FOUND');
    end if;
  end if;

  insert into private.developer_api_admin_operations (member_id, key_hash, operation, request, token_id)
  values (p_member_id, p_key_hash, p_operation, p_input, v_token.id);
  return jsonb_build_object('token', private.developer_api_token_metadata(v_token), 'issued', p_operation = 'create');
end;
$$;

create function private.developer_api_provenance(p_source text, p_timestamp timestamptz)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('firstParty', true, 'source', p_source, 'timestamp', p_timestamp, 'unknown', false);
$$;

create function private.developer_api_proposal_result(p_proposal private.developer_api_proposals)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_proposal.id, 'locationId', p_proposal.location_id, 'kind', p_proposal.kind,
    'status', 'proposed', 'provenance', private.developer_api_provenance('developer_proposal', p_proposal.created_at)
  );
$$;

create function api.internal_developer_api_request_v1(
  p_token_hash text, p_operation text, p_input jsonb, p_key_hash text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_token private.developer_api_tokens%rowtype;
  v_now timestamptz;
  v_window timestamptz;
  v_scope text;
  v_location_id uuid;
  v_locations jsonb;
  v_location jsonb;
  v_proposal private.developer_api_proposals%rowtype;
  v_previous private.developer_api_operations%rowtype;
  v_response jsonb;
  v_outcome text := 'served';
begin
  -- Requests and revocations serialize on the same token row.
  select * into v_token from private.developer_api_tokens where token_hash = p_token_hash for update;
  v_now := clock_timestamp();
  if not found or v_token.revoked_at is not null or v_token.expires_at <= v_now or not exists (
    select 1 from auth.users member where member.id = v_token.member_id and member.is_anonymous is false
      and (member.banned_until is null or member.banned_until <= v_now)
  ) then
    return jsonb_build_object('error', 'UNAUTHORIZED');
  end if;

  v_window := date_bin(interval '1 minute', v_now, '2000-01-01 UTC'::timestamptz);
  if v_token.rate_window = v_window and v_token.rate_count >= 120 then
    return jsonb_build_object('error', 'RATE_LIMITED', 'retryAfter',
      greatest(1, ceil(extract(epoch from v_window + interval '1 minute' - v_now))::integer));
  end if;
  update private.developer_api_tokens set rate_window = v_window,
    rate_count = case when rate_window = v_window then rate_count + 1 else 1 end
  where id = v_token.id;

  if p_operation = 'authenticate' then return '{}'::jsonb; end if;
  v_scope := case p_operation
    when 'locations' then 'locations:read' when 'location' then 'locations:read'
    when 'proposal' then 'proposals:read' when 'create_proposal' then 'proposals:write'
    when 'create_report' then 'reports:write' when 'unavailable' then null else 'invalid'
  end;
  if v_scope is not null and not v_scope = any(v_token.scopes) then
    return jsonb_build_object('error', 'FORBIDDEN');
  end if;

  -- Project app-issued identity and lifecycle status from the workspace
  -- service. Profile fields have no evidence of first-party rights.
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', store->'id', 'status', store->'status',
    'provenance', private.developer_api_provenance('location_registry', v_now)
  ) order by (store->>'id')::uuid), '[]')
  into v_locations
  from jsonb_array_elements(api.internal_zero_meo_accessible_stores(v_token.member_id)) store
  where store->>'access_role' in ('owner', 'admin') and (store->>'id')::uuid = any(v_token.location_ids);

  if p_operation = 'locations' then
    if v_locations = '[]' then return jsonb_build_object('error', 'FORBIDDEN'); end if;
    if p_input ? 'after' and not (p_input->>'after')::uuid = any(v_token.location_ids) then
      return jsonb_build_object('error', 'INVALID_CURSOR');
    end if;
    select jsonb_build_object('data', coalesce(jsonb_agg(page.store order by page.id), '[]'))
    into v_response
    from (
      select store, (store->>'id')::uuid as id
      from jsonb_array_elements(v_locations) store
      where p_input->>'after' is null or (store->>'id')::uuid > (p_input->>'after')::uuid
      order by id limit (p_input->>'limit')::integer + 1
    ) page;
  elsif p_operation = 'proposal' then
    select * into v_proposal from private.developer_api_proposals where id = (p_input->>'proposalId')::uuid;
    if not found or not exists (
      select 1 from jsonb_array_elements(v_locations) store where store->>'id' = v_proposal.location_id::text
    ) then
      return jsonb_build_object('error', 'NOT_FOUND');
    end if;
    v_location_id := v_proposal.location_id;
    v_response := jsonb_build_object('data', private.developer_api_proposal_result(v_proposal));
  else
    v_location_id := (p_input->>'locationId')::uuid;
    select store into v_location from jsonb_array_elements(v_locations) store where store->>'id' = v_location_id::text;
    if v_location is null then return jsonb_build_object('error', 'FORBIDDEN'); end if;
    if p_operation = 'location' then
      v_response := jsonb_build_object('data', v_location);
    elsif p_operation = 'unavailable' then
      return jsonb_build_object('error', 'ENDPOINT_UNAVAILABLE');
    else
      if p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$' then
        return jsonb_build_object('error', 'INVALID_INPUT');
      end if;
      select * into v_previous from private.developer_api_operations
      where token_id = v_token.id and key_hash = p_key_hash;
      if found then
        if v_previous.operation <> p_operation or v_previous.request <> p_input then
          return jsonb_build_object('error', 'IDEMPOTENCY_CONFLICT');
        end if;
        v_response := v_previous.response;
        v_outcome := 'replayed';
      else
        if p_operation = 'create_proposal' and p_input->>'kind' = 'verify_location_status' then
          insert into private.developer_api_proposals (location_id, kind)
          values (v_location_id, p_input->>'kind') returning * into v_proposal;
          v_response := jsonb_build_object('data', private.developer_api_proposal_result(v_proposal));
        elsif p_operation = 'create_report' and p_input->>'kind' = 'location_status' then
          v_response := jsonb_build_object('data', jsonb_build_object(
            'kind', 'location_status', 'location', v_location,
            'provenance', private.developer_api_provenance('developer_report', v_now)
          ));
        else
          return jsonb_build_object('error', 'INVALID_INPUT');
        end if;
        insert into private.developer_api_operations (token_id, key_hash, operation, request, response)
        values (v_token.id, p_key_hash, p_operation, p_input, v_response);
      end if;
    end if;
  end if;

  insert into private.developer_api_access_log (token_id, operation, location_id, outcome)
  values (v_token.id, p_operation, v_location_id, v_outcome);
  return v_response;
end;
$$;

revoke all on function private.developer_api_token_metadata(private.developer_api_tokens),
  private.developer_api_provenance(text, timestamptz),
  private.developer_api_proposal_result(private.developer_api_proposals)
  from public, anon, authenticated, service_role;
revoke all on function api.internal_developer_api_admin_v1(uuid, uuid, text, jsonb, text, text),
  api.internal_developer_api_request_v1(text, text, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function api.internal_developer_api_admin_v1(uuid, uuid, text, jsonb, text, text),
  api.internal_developer_api_request_v1(text, text, jsonb, text) to service_role;
