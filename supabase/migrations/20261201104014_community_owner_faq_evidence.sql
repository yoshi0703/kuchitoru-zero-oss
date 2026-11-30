-- Keep FAQ evidence private and bound to the same owner-attested audit revision.
alter table private.meo_local_audit_first_party
  add column faq_evidence jsonb
    check (jsonb_typeof(faq_evidence) = 'object' and octet_length(faq_evidence::text) <= 10000);

create function api.internal_meo_local_audit_faq_inputs(p_actor_id uuid, p_store_id uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_audit jsonb := api.internal_meo_local_audit_inputs(p_actor_id, p_store_id);
  v_faq jsonb;
begin
  select evidence.faq_evidence->'input' into v_faq
  from private.meo_local_audit_first_party evidence
  join api.stores store on store.id = evidence.store_id and store.owner_id = evidence.attested_by
  where store.id = p_store_id and store.archived_at is null
    and evidence.revision::text = v_audit #>> '{record,revision}'
    and evidence.faq_evidence->>'revision' = evidence.revision::text
    and lower(substring(evidence.faq_evidence #>> '{input,sourceUrl}' from '^https://[^/?#]+'))
      = lower(substring(store.website_url from '^https://[^/?#]+'));

  if v_faq is not null then
    return jsonb_set(v_audit, '{record,faq}', v_faq);
  end if;
  return v_audit;
end;
$$;

create function api.internal_meo_local_audit_faq_save(
  p_actor_id uuid, p_store_id uuid, p_expected_revision uuid, p_nap jsonb, p_jsonld jsonb,
  p_verify_settings boolean, p_attested boolean, p_expected_settings_version timestamptz,
  p_key_hash text, p_request_hash text, p_faq jsonb
) returns jsonb language plpgsql set search_path = '' as $$
declare
  v_audit jsonb;
  v_revision uuid;
  v_website text;
begin
  -- Reuse authorization, the store lock, optimistic revision checks and retry handling.
  v_audit := api.internal_meo_local_audit_save(
    p_actor_id, p_store_id, p_expected_revision, p_nap, p_jsonld,
    p_verify_settings, p_attested, p_expected_settings_version, p_key_hash, p_request_hash
  );
  v_revision := (v_audit #>> '{record,revision}')::uuid;

  -- A replay reads the original evidence and never revives a now-ineligible source.
  if exists (
    select 1 from private.meo_local_audit_first_party
    where store_id = p_store_id and attested_by = p_actor_id
      and faq_evidence->>'revision' = v_revision::text
  ) then
    return api.internal_meo_local_audit_faq_inputs(p_actor_id, p_store_id);
  end if;

  select website_url into v_website from api.stores where id = p_store_id;
  if jsonb_typeof(p_faq) is distinct from 'object' then
    raise exception 'INVALID_AUDIT_INPUTS';
  end if;
  if p_faq - array['sourceUrl', 'question', 'answer'] <> '{}'::jsonb
    or jsonb_typeof(p_faq->'sourceUrl') is distinct from 'string'
    or jsonb_typeof(p_faq->'question') is distinct from 'string'
    or jsonb_typeof(p_faq->'answer') is distinct from 'string'
    or char_length(p_faq->>'sourceUrl') not between 1 and 1024
    or char_length(btrim(p_faq->>'question')) not between 1 and 300
    or char_length(btrim(p_faq->>'answer')) not between 1 and 2000
    or octet_length(p_faq::text) > 9000
    or p_faq->>'sourceUrl' !~ '^https://[a-zA-Z0-9.-]+(:[0-9]+)?(/[^?#]*)?$'
    or lower(substring(p_faq->>'sourceUrl' from '^https://[^/?#]+'))
      is distinct from lower(substring(v_website from '^https://[^/?#]+'))
  then
    raise exception 'INVALID_AUDIT_INPUTS';
  end if;

  update private.meo_local_audit_first_party
  set faq_evidence = jsonb_build_object('revision', v_revision, 'input', p_faq)
  where store_id = p_store_id and revision = v_revision and attested_by = p_actor_id;

  return api.internal_meo_local_audit_faq_inputs(p_actor_id, p_store_id);
end;
$$;

revoke all on function api.internal_meo_local_audit_faq_inputs(uuid, uuid),
  api.internal_meo_local_audit_faq_save(uuid, uuid, uuid, jsonb, jsonb, boolean, boolean, timestamptz, text, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function api.internal_meo_local_audit_faq_inputs(uuid, uuid),
  api.internal_meo_local_audit_faq_save(uuid, uuid, uuid, jsonb, jsonb, boolean, boolean, timestamptz, text, text, jsonb)
  to service_role;
