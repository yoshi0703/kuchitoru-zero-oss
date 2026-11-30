begin;

alter table private.store_runtime_limits
  add column byok_daily_calls integer check (byok_daily_calls between 0 and 100000);

alter table private.service_usage
  add column input_tokens bigint check (input_tokens between 0 and 9007199254740991),
  add column output_tokens bigint check (output_tokens between 0 and 9007199254740991),
  add constraint service_usage_token_source_check check (
    service = 'byok_ai' or (input_tokens is null and output_tokens is null)
  ),
  drop constraint service_usage_check1,
  drop constraint service_usage_operation_check,
  drop constraint service_usage_service_check,
  add constraint service_usage_check1 check (
    (service = 'dataforseo_rank' and operation = 'rank_measurement' and usage_unit = 'rank_serp_page')
    or (service = 'dataforseo_api' and operation = 'dataforseo_credential_validate' and usage_unit = 'provider_call')
    or (service = 'google_business_api' and operation like 'google_%' and usage_unit = 'provider_call')
    or (service = 'instagram_graph_api' and operation like 'instagram_%' and usage_unit = 'provider_call')
    or (service = 'byok_ai' and operation in ('review', 'rewrite', 'owner_connection_save', 'owner_connection_revalidate')
        and usage_unit = 'provider_call' and credential_source = 'owner_provider' and units = 1)
  ),
  add constraint service_usage_operation_check check (
    operation in ('rank_measurement', 'dataforseo_credential_validate', 'google_oauth_start',
      'instagram_oauth_start', 'google_oauth_exchange', 'instagram_oauth_exchange', 'google_reviews_list',
      'google_review_reply_write', 'google_locations_list', 'google_insights_sync', 'google_health_read',
      'instagram_media_list', 'google_post_write',
      'review', 'rewrite', 'owner_connection_save', 'owner_connection_revalidate')
  ),
  add constraint service_usage_service_check check (
    service in ('dataforseo_rank', 'dataforseo_api', 'google_business_api', 'instagram_graph_api', 'byok_ai')
  );

create index service_usage_byok_store_day
  on private.service_usage (store_id, usage_date) where service = 'byok_ai';

create function private.byok_owner_session_current(p_owner_id uuid, p_login_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from auth.sessions login
    join auth.users owner on owner.id = login.user_id
    where login.id = p_login_id and owner.id = p_owner_id and owner.is_anonymous is false
      and (login.not_after is null or login.not_after > clock_timestamp())
      and (owner.banned_until is null or owner.banned_until <= clock_timestamp())
  );
$$;

-- Both cap changes and admissions hold the same per-store runtime-limit row.
-- An unresolved reservation remains billable against the cap, including on restart.
create function api.internal_reserve_byok_call_v1(
  p_store_id uuid, p_operation_id uuid, p_scope text, p_session_id uuid,
  p_token_hash text, p_owner_id uuid, p_login_id uuid, p_provider text, p_credential_digest text
) returns text language plpgsql security definer set search_path = '' as $$
declare
  v_limit integer;
  v_day date;
  v_operation private.request_idempotency%rowtype;
  v_dedup_key text;
begin
  if p_scope is null or p_scope not in ('review', 'rewrite', 'owner_connection_save', 'owner_connection_revalidate') then
    return 'invalid_operation';
  end if;

  select limits.byok_daily_calls into v_limit
  from private.store_runtime_limits limits
  join api.stores store on store.id = limits.store_id and store.archived_at is null
  where limits.store_id = p_store_id
  for update of limits;
  if not found then return 'forbidden'; end if;

  if p_scope in ('review', 'rewrite') then
    if (private.require_interview_session(p_session_id, p_token_hash)).store_id
       is distinct from p_store_id then
      return 'forbidden';
    end if;
  else
    if not private.byok_owner_session_current(p_owner_id, p_login_id) then return 'unauthorized'; end if;
    perform private.require_store_owner(p_owner_id, p_store_id);
  end if;

  -- Bind an already decrypted credential to the current generation at admission.
  -- A rotation, replacement, deletion, or provider switch that commits first wins.
  if p_scope <> 'owner_connection_save' then
    perform 1 from private.store_ai_provider_connections connection
    where connection.store_id = p_store_id and connection.provider = p_provider
      and connection.status <> 'revoked'
      and (p_scope = 'owner_connection_revalidate'
        or (connection.status = 'active' and connection.is_active and connection.validated_at is not null))
      and encode(sha256(convert_to(connection.credential_ciphertext || ':' ||
        connection.credential_iv || ':' || connection.key_version || ':' || connection.model, 'UTF8')), 'hex')
        = p_credential_digest
    for share;
    if not found then return 'credential_changed'; end if;
  end if;

  select * into v_operation from private.request_idempotency operation
  where operation.id = p_operation_id and operation.scope = p_scope
    and operation.subject_id = case when p_scope in ('review', 'rewrite') then p_session_id else p_store_id end
    and operation.status = 'processing' and operation.lease_expires_at > clock_timestamp()
  for update;
  if not found then return 'invalid_operation'; end if;

  -- Include the original subject to match the idempotency ledger's scope.
  v_dedup_key := encode(sha256(convert_to(v_operation.subject_id::text || ':' || v_operation.key_hash, 'UTF8')), 'hex');
  if exists (
    select 1 from private.service_usage usage
    where usage.service = 'byok_ai' and usage.store_id = p_store_id
      and usage.operation = p_scope and usage.key_hash = v_dedup_key
  ) then return 'duplicate'; end if;

  v_day := (clock_timestamp() at time zone 'UTC')::date;
  if v_limit is not null and v_limit <= (
    select count(*) from private.service_usage usage
    where usage.service = 'byok_ai' and usage.store_id = p_store_id and usage.usage_date = v_day
  ) then return 'limit'; end if;

  insert into private.service_usage
    (store_id, operation_id, service, operation, usage_unit, units, credential_source,
     status, usage_date, key_hash, request_hash)
  values (p_store_id, p_operation_id, 'byok_ai', p_scope, 'provider_call', 1, 'owner_provider',
          'reserved', v_day, v_dedup_key, v_operation.request_hash)
  on conflict do nothing;
  if not found then return 'duplicate'; end if;
  return 'reserved';
end;
$$;

create function api.internal_settle_byok_call_v1(
  p_store_id uuid, p_operation_id uuid, p_outcome text, p_input_tokens bigint, p_output_tokens bigint
) returns boolean language plpgsql set search_path = '' as $$
begin
  if p_outcome is null or p_outcome not in ('succeeded', 'failed', 'attention_required') then
    return false;
  end if;
  update private.service_usage usage
  set status = p_outcome,
      completed_at = clock_timestamp(),
      input_tokens = case when p_outcome = 'succeeded' then p_input_tokens end,
      output_tokens = case when p_outcome = 'succeeded' then p_output_tokens end
  where usage.service = 'byok_ai' and usage.store_id = p_store_id
    and usage.operation_id = p_operation_id and usage.status = 'reserved';
  return found;
end;
$$;

create function api.internal_owner_byok_daily_calls_v1(
  p_store_id uuid, p_owner_id uuid, p_login_id uuid, p_update boolean, p_limit integer,
  p_expected_limit integer
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_day date;
  v_limit integer;
  v_result jsonb;
begin
  if not private.byok_owner_session_current(p_owner_id, p_login_id) then
    return jsonb_build_object('error', 'UNAUTHORIZED');
  end if;

  select limits.byok_daily_calls into v_limit
  from private.store_runtime_limits limits
  join api.stores store on store.id = limits.store_id
  where limits.store_id = p_store_id and store.owner_id = p_owner_id and store.archived_at is null
  for update of limits;
  if not found then return jsonb_build_object('error', 'FORBIDDEN'); end if;

  if not private.byok_owner_session_current(p_owner_id, p_login_id) then
    return jsonb_build_object('error', 'UNAUTHORIZED');
  end if;
  perform private.require_store_owner(p_owner_id, p_store_id);

  if p_update then
    if p_limit is not null and p_limit not between 0 and 100000 then
      return jsonb_build_object('error', 'INVALID_INPUT');
    end if;
    if p_expected_limit is distinct from v_limit and p_limit is distinct from v_limit then
      return jsonb_build_object('error', 'CONFLICT');
    end if;
    if p_limit is distinct from v_limit then
      update private.store_runtime_limits set byok_daily_calls = p_limit where store_id = p_store_id;
      v_limit := p_limit;
    end if;
  end if;

  v_day := (clock_timestamp() at time zone 'UTC')::date;
  select jsonb_build_object(
    'utcDay', v_day, 'limit', v_limit, 'admitted', count(*),
    'failed', count(*) filter (where status = 'failed'),
    'uncertain', count(*) filter (where status in ('reserved', 'attention_required')),
    'inputTokens', sum(input_tokens)::text, 'outputTokens', sum(output_tokens)::text
  ) into v_result
  from private.service_usage usage
  where usage.service = 'byok_ai' and usage.store_id = p_store_id and usage.usage_date = v_day;
  return jsonb_build_object('data', v_result);
end;
$$;

revoke all on function private.byok_owner_session_current(uuid, uuid) from public, anon, authenticated;
revoke all on function api.internal_reserve_byok_call_v1(uuid, uuid, text, uuid, text, uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function api.internal_settle_byok_call_v1(uuid, uuid, text, bigint, bigint) from public, anon, authenticated;
revoke all on function api.internal_owner_byok_daily_calls_v1(uuid, uuid, uuid, boolean, integer, integer) from public, anon, authenticated;
grant execute on function api.internal_reserve_byok_call_v1(uuid, uuid, text, uuid, text, uuid, uuid, text, text) to service_role;
grant execute on function api.internal_settle_byok_call_v1(uuid, uuid, text, bigint, bigint) to service_role;
grant execute on function api.internal_owner_byok_daily_calls_v1(uuid, uuid, uuid, boolean, integer, integer) to service_role;

commit;
