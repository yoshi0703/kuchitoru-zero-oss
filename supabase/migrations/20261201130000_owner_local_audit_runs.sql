-- A receipt contains only the outcomes of the server's evaluation of one
-- owner-attested revision. Viewing findings or saving inputs creates no receipt.
create table private.meo_local_audit_runs (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references api.stores(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade,
  evidence_revision uuid not null,
  settings_version timestamptz not null,
  completed_at timestamptz not null default clock_timestamp(),
  statuses jsonb not null,
  notification_requested boolean not null,
  destination_id uuid references private.outbox_destinations(id) on delete set null,
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  unique (store_id, actor_id, evidence_revision, settings_version),
  unique (store_id, actor_id, key_hash),
  check (
    jsonb_typeof(statuses) = 'object' and statuses ?& array['name','address','phone','website','faq',
      'live_website_jsonld','search_indexing','external_citations','ai_visibility']
    and statuses - array['name','address','phone','website','faq','live_website_jsonld',
      'search_indexing','external_citations','ai_visibility'] = '{}'::jsonb
    and statuses->'name' <@ '["match","differs","missing","invalid","unknown"]'::jsonb
    and statuses->'address' <@ '["match","differs","missing","invalid","unknown"]'::jsonb
    and statuses->'phone' <@ '["match","differs","missing","invalid","unknown"]'::jsonb
    and statuses->'website' <@ '["match","differs","missing","invalid","unknown"]'::jsonb
    and statuses->'faq' <@ '["match","differs","unknown"]'::jsonb
    and jsonb_typeof(statuses->'name') = 'string' and jsonb_typeof(statuses->'address') = 'string'
    and jsonb_typeof(statuses->'phone') = 'string' and jsonb_typeof(statuses->'website') = 'string'
    and jsonb_typeof(statuses->'faq') = 'string'
    and statuses @> '{"live_website_jsonld":"unknown","search_indexing":"unknown","external_citations":"unknown","ai_visibility":"unknown"}'
  )
);
alter table private.meo_local_audit_runs enable row level security;
revoke all on private.meo_local_audit_runs from public, anon, authenticated, service_role;
create index meo_local_audit_runs_recent_idx on private.meo_local_audit_runs (store_id, completed_at);
create index meo_local_audit_runs_actor_idx on private.meo_local_audit_runs (actor_id);
create index meo_local_audit_runs_destination_idx on private.meo_local_audit_runs (destination_id) where destination_id is not null;

create function private.local_audit_owner_session(p_actor uuid, p_store uuid, p_session uuid)
returns void language plpgsql volatile set search_path = '' as $$
begin
  if not exists (
    select 1 from auth.sessions session join auth.users actor on session.user_id = actor.id
    where actor.id = p_actor and session.id = p_session
      and (session.not_after is null or session.not_after > clock_timestamp())
      and actor.email_confirmed_at is not null and actor.is_anonymous is false
      and (actor.banned_until is null or actor.banned_until <= clock_timestamp())
  ) then raise exception 'AUDIT_LOGIN_REQUIRED'; end if;
  perform api.internal_zero_meo_workspace_authorize(p_actor, p_store);
  if not exists (
    select from api.stores where id = p_store and owner_id = p_actor and archived_at is null
  ) then raise exception 'AUDIT_OWNER_REQUIRED'; end if;
end;
$$;

-- A revoked session cannot consult the audit inputs through the completion route,
-- even if its signed JWT has not expired.
create function api.internal_meo_local_audit_run_inputs(p_actor_id uuid, p_store_id uuid, p_session_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.local_audit_owner_session(p_actor_id, p_store_id, p_session_id);
  return api.internal_meo_local_audit_faq_inputs(p_actor_id, p_store_id);
end;
$$;

create function private.local_audit_receipt(p_run private.meo_local_audit_runs)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', p_run.id, 'completedAt', p_run.completed_at,
    'revision', p_run.evidence_revision, 'statuses', p_run.statuses,
    'notificationRequested', p_run.notification_requested);
$$;

create function api.internal_meo_local_audit_run_state(p_actor_id uuid, p_store_id uuid, p_session_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_evidence private.meo_local_audit_first_party;
  v_published boolean;
  v_settings timestamptz;
  v_receipt jsonb;
begin
  perform private.local_audit_owner_session(p_actor_id, p_store_id, p_session_id);
  select updated_at, status = 'published' into strict v_settings, v_published from api.stores where id = p_store_id;
  select * into v_evidence from private.meo_local_audit_first_party
    where store_id = p_store_id and attested_by = p_actor_id;
  if not found then raise exception 'AUDIT_ATTESTATION_REQUIRED'; end if;

  select private.local_audit_receipt(run) into v_receipt from private.meo_local_audit_runs run
    where run.store_id = p_store_id and run.actor_id = p_actor_id
      and run.evidence_revision = v_evidence.revision and run.settings_version = v_settings;
  return jsonb_build_object('revision', v_evidence.revision, 'settingsVersion', v_settings, 'receipt', v_receipt,
    'destinations', case when v_receipt is not null or not v_published then '[]'::jsonb else (
      select coalesce(jsonb_agg(jsonb_build_object('id', destination.id,
        'host', substring(destination.url from '^https://([^/]+)')) order by destination.id), '[]'::jsonb)
      from private.outbox_destinations destination
      where destination.store_id = p_store_id and destination.disabled_at is null
        and private.outbox_token_has_scope(destination.recipient_token_id, p_store_id, 'audit:read')
    ) end);
end;
$$;

create function api.internal_meo_local_audit_complete(
  p_actor_id uuid, p_store_id uuid, p_session_id uuid, p_revision uuid,
  p_settings_version timestamptz, p_statuses jsonb, p_destination_id uuid, p_confirmed boolean,
  p_key_hash text, p_request_hash text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_run private.meo_local_audit_runs;
  v_settings timestamptz;
begin
  perform private.local_audit_owner_session(p_actor_id, p_store_id, p_session_id);
  select updated_at into v_settings from api.stores
    where id = p_store_id and owner_id = p_actor_id and archived_at is null for update;
  if not found then raise exception 'AUDIT_OWNER_REQUIRED'; end if;
  perform private.local_audit_owner_session(p_actor_id, p_store_id, p_session_id);
  if p_settings_version is distinct from v_settings then raise exception 'AUDIT_SETTINGS_CHANGED'; end if;

  perform 1 from private.meo_local_audit_first_party where store_id = p_store_id
    and attested_by = p_actor_id and revision = p_revision for share;
  if not found then raise exception 'AUDIT_REVISION_CONFLICT'; end if;
  if p_confirmed is distinct from (p_destination_id is not null) or p_key_hash is null
    or p_key_hash !~ '^[0-9a-f]{64}$' or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$'
    or p_statuses is null then raise exception 'INVALID_AUDIT_INPUTS'; end if;

  select * into v_run from private.meo_local_audit_runs
    where store_id = p_store_id and actor_id = p_actor_id and key_hash = p_key_hash;
  if found then
    if v_run.request_hash is distinct from p_request_hash or v_run.evidence_revision is distinct from p_revision
      or v_run.settings_version is distinct from v_settings or v_run.notification_requested is distinct from p_confirmed
      or (v_run.destination_id is not null and v_run.destination_id is distinct from p_destination_id)
    then raise exception 'AUDIT_RUN_CONFLICT'; end if;
    return private.local_audit_receipt(v_run);
  end if;
  if exists (select 1 from private.meo_local_audit_runs where store_id = p_store_id and actor_id = p_actor_id
      and evidence_revision = p_revision and settings_version = v_settings) then raise exception 'AUDIT_RUN_CONFLICT'; end if;
  if p_destination_id is not null then
    perform 1 from private.outbox_destinations destination
      where destination.id = p_destination_id and destination.store_id = p_store_id and destination.disabled_at is null
        and private.outbox_token_has_scope(destination.recipient_token_id, p_store_id, 'audit:read') for share;
    if not found then raise exception 'AUDIT_WEBHOOK_DESTINATION_UNAVAILABLE'; end if;
  end if;
  if (select count(*) from private.meo_local_audit_runs where store_id = p_store_id
      and completed_at >= clock_timestamp() - interval '1 day') >= 50 then raise exception 'AUDIT_RUN_LIMIT'; end if;
  insert into private.meo_local_audit_runs(store_id, actor_id, evidence_revision, settings_version, statuses,
    destination_id, notification_requested, key_hash, request_hash)
    values (p_store_id, p_actor_id, p_revision, v_settings, p_statuses, p_destination_id, p_confirmed, p_key_hash, p_request_hash)
    returning * into v_run;
  return private.local_audit_receipt(v_run);
end;
$$;

revoke all on function private.local_audit_owner_session(uuid, uuid, uuid), private.local_audit_receipt(private.meo_local_audit_runs),
  api.internal_meo_local_audit_run_inputs(uuid, uuid, uuid), api.internal_meo_local_audit_run_state(uuid, uuid, uuid),
  api.internal_meo_local_audit_complete(uuid, uuid, uuid, uuid, timestamptz, jsonb, uuid, boolean, text, text)
  from public, anon, authenticated, service_role;
grant execute on function api.internal_meo_local_audit_run_inputs(uuid, uuid, uuid), api.internal_meo_local_audit_run_state(uuid, uuid, uuid),
  api.internal_meo_local_audit_complete(uuid, uuid, uuid, uuid, timestamptz, jsonb, uuid, boolean, text, text)
  to service_role;
