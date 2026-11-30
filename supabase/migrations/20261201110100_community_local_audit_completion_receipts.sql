create table private.meo_local_audit_completions (
  id uuid primary key default gen_random_uuid(),
  completed_at timestamptz not null default clock_timestamp(),
  store_id uuid not null references api.stores(id) on delete cascade,
  executor_id uuid not null,
  evidence_revision uuid not null,
  evidence_attested_at timestamptz not null,
  source_version text not null,
  unassessable text[] not null,
  unique (store_id, evidence_revision, source_version)
);

alter table private.meo_local_audit_completions enable row level security;
revoke all on private.meo_local_audit_completions from public, anon, authenticated, service_role;

-- The Edge route supplies its verified JWT session and the exact inputs it evaluated.
-- Only a confirmed call can append a receipt. Reads resolve the same eligible source.
create function api.internal_meo_local_audit_completion(
  p_actor_id uuid, p_store_id uuid, p_session_id uuid, p_record jsonb,
  p_confirmed boolean default false, p_source_version text default null,
  p_unassessable text[] default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_record jsonb;
  v_revision uuid;
  v_attested_at timestamptz;
  v_source_version text;
  v_receipt jsonb;
begin
  perform 1 from auth.sessions session
  join auth.users member on member.id = session.user_id
  where session.id = p_session_id and member.id = p_actor_id
    and member.is_anonymous is false and member.email_confirmed_at is not null
    and (session.not_after is null or session.not_after > statement_timestamp())
    and (member.banned_until is null or member.banned_until <= statement_timestamp())
  for share of session, member;
  if not found then
    if p_confirmed then raise exception 'AUDIT_SESSION_REQUIRED'; end if;
    return null;
  end if;

  -- The store lock serializes source validation with owner input saves,
  -- registered website changes, ownership transfers and archival.
  perform 1 from api.stores
  where id = p_store_id and owner_id = p_actor_id and archived_at is null
  for share;
  if not found then
    if p_confirmed then raise exception 'AUDIT_EXECUTOR_REQUIRED'; end if;
    return null;
  end if;

  select revision, attested_at into v_revision, v_attested_at
  from private.meo_local_audit_first_party
  where store_id = p_store_id and attested_by = p_actor_id
  for share;
  v_record := api.internal_meo_local_audit_faq_inputs(p_actor_id, p_store_id)->'record';
  if v_revision is null or v_record is distinct from p_record
    or (v_record->>'revision')::uuid is distinct from v_revision
    or (
      v_record->'nap' = '{}'::jsonb
      and (not (v_record->>'settingsAttested')::boolean or v_record->'attestedSettings' = '{}'::jsonb)
      and coalesce(nullif(v_record->'jsonLd', 'null'::jsonb), '{}'::jsonb) = '{}'::jsonb
      and not (v_record ? 'faq')
    )
  then
    if p_confirmed then raise exception 'AUDIT_SOURCE_CHANGED'; end if;
    return null;
  end if;

  -- Bind the receipt to currently eligible evidence, including settings and FAQ.
  -- A changed or revoked source can hide a receipt without modifying its row.
  v_source_version := encode(sha256(convert_to(v_record::text, 'UTF8')), 'hex');
  if p_confirmed then
    if p_source_version is distinct from v_source_version then
      raise exception 'AUDIT_SOURCE_CHANGED';
    end if;
    if p_unassessable is null or cardinality(p_unassessable) > 9
      or not p_unassessable <@ array[
        'name', 'address', 'phone', 'website', 'faq',
        'live_website_jsonld', 'search_indexing', 'external_citations', 'ai_visibility'
      ]
      or not p_unassessable @> array[
        'live_website_jsonld', 'search_indexing', 'external_citations', 'ai_visibility'
      ]
    then raise exception 'INVALID_AUDIT_COMPLETION'; end if;

    insert into private.meo_local_audit_completions (
      store_id, executor_id, evidence_revision, evidence_attested_at, source_version, unassessable
    ) values (
      p_store_id, p_actor_id, v_revision, v_attested_at, v_source_version, p_unassessable
    )
    on conflict (store_id, evidence_revision, source_version) do nothing;
  end if;

  select jsonb_build_object(
    'id', receipt.id,
    'completedAt', receipt.completed_at,
    'storeId', receipt.store_id,
    'evidenceRevision', receipt.evidence_revision,
    'provenance', jsonb_build_object(
      'basis', 'owner_attestation', 'source', 'owner_attested_audit', 'timestamp', receipt.evidence_attested_at
    ),
    'unassessable', receipt.unassessable
  ) into v_receipt
  from private.meo_local_audit_completions receipt
  where receipt.store_id = p_store_id and receipt.executor_id = p_actor_id
    and receipt.evidence_revision = v_revision and receipt.source_version = v_source_version;

  return jsonb_build_object('sourceVersion', v_source_version, 'receipt', v_receipt);
end;
$$;

revoke all on function api.internal_meo_local_audit_completion(uuid, uuid, uuid, jsonb, boolean, text, text[])
  from public, anon, authenticated, service_role;
grant execute on function api.internal_meo_local_audit_completion(uuid, uuid, uuid, jsonb, boolean, text, text[])
  to service_role;
