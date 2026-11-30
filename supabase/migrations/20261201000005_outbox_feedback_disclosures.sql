-- A separate, purpose-specific opt-in. Existing Developer API survey consent
-- and deliveries never receive an offer or a webhook consent by migration.
create table private.outbox_feedback_disclosures (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references api.stores(id) on delete cascade,
  destination_id uuid not null references private.outbox_destinations(id) on delete cascade,
  destination_url text not null,
  recipient_token_id uuid not null,
  store_name text not null,
  recipient_label text not null check (
    length(btrim(recipient_label)) >= 1
    and length(btrim(recipient_label)) <= 80
    and recipient_label !~ '[@/[:cntrl:]:]'
  ),
  recipient_host text not null,
  purpose text not null default 'survey_submission_notice' check (purpose = 'survey_submission_notice'),
  version integer not null default 1 check (version = 1),
  enabled_at timestamptz not null default statement_timestamp(),
  disabled_at timestamptz
);

create unique index outbox_feedback_active_store_idx
  on private.outbox_feedback_disclosures (store_id) where disabled_at is null;
create index outbox_feedback_destination_idx on private.outbox_feedback_disclosures (destination_id);

create table private.outbox_feedback_offers (
  session_id uuid primary key references api.interview_sessions(id) on delete cascade,
  disclosure_id uuid not null references private.outbox_feedback_disclosures(id) on delete cascade,
  unique (session_id, disclosure_id)
);
create index outbox_feedback_offer_disclosure_idx on private.outbox_feedback_offers (disclosure_id);

create table private.outbox_feedback_consents (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null unique,
  disclosure_id uuid not null,
  withdrawal_hash text not null unique check (withdrawal_hash ~ '^[a-f0-9]{64}$'),
  granted_at timestamptz not null default statement_timestamp(),
  withdrawn_at timestamptz,
  foreign key (session_id, disclosure_id) references private.outbox_feedback_offers (session_id, disclosure_id)
    on delete cascade
);

alter table private.outbox_feedback_disclosures enable row level security;
alter table private.outbox_feedback_offers enable row level security;
alter table private.outbox_feedback_consents enable row level security;
revoke all on private.outbox_feedback_disclosures, private.outbox_feedback_offers,
  private.outbox_feedback_consents from public, anon, authenticated, service_role;

alter table private.outbox_events
  drop constraint outbox_events_source_operation_check,
  add constraint outbox_events_source_operation_check check (source_operation in (
    'create_report', 'record_report', 'create_proposal', 'record_proposal', 'qr_feedback_consent'
  ));

-- The store, URL and token are immutable on a registered destination. A public
-- label or store-name change requires a new disclosure. Only disable can edit one.
create function private.outbox_feedback_disclosure_is_active(p_disclosure private.outbox_feedback_disclosures)
returns boolean language sql stable set search_path = '' as $$
  select p_disclosure.disabled_at is null and exists (
    select 1 from private.outbox_destinations destination
    join api.stores store on store.id = destination.store_id
    where destination.id = p_disclosure.destination_id and destination.store_id = p_disclosure.store_id
      and destination.url = p_disclosure.destination_url
      and destination.recipient_token_id = p_disclosure.recipient_token_id
      and destination.disabled_at is null and store.archived_at is null and store.status = 'published'
      and store.name = p_disclosure.store_name
      and private.outbox_token_has_scope(destination.recipient_token_id, destination.store_id, 'feedback:read')
  );
$$;

create or replace function api.internal_outbox_register_destination(
  p_store_id uuid, p_url text, p_recipient_token_id uuid
) returns uuid language plpgsql set search_path = '' as $$
declare
  v_destination_id uuid;
begin
  if not (
    private.outbox_token_has_scope(p_recipient_token_id, p_store_id, 'reports:write')
    or private.outbox_token_has_scope(p_recipient_token_id, p_store_id, 'proposals:write')
    or private.outbox_token_has_scope(p_recipient_token_id, p_store_id, 'feedback:read')
  ) then raise exception using errcode = '42501', message = 'OUTBOX_RECIPIENT_NOT_AUTHORIZED'; end if;

  insert into private.outbox_destinations as destination (store_id, url, recipient_token_id)
    values (p_store_id, p_url, p_recipient_token_id)
  on conflict (store_id, url) where disabled_at is null do update set url = excluded.url
    where destination.recipient_token_id = excluded.recipient_token_id
  returning id into v_destination_id;

  if v_destination_id is null then
    raise exception using errcode = '22023', message = 'OUTBOX_DESTINATION_ALREADY_BOUND';
  end if;
  return v_destination_id;
end;
$$;

create function api.internal_outbox_enable_feedback_disclosure(p_destination_id uuid, p_recipient_label text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_disclosure_id uuid;
begin
  insert into private.outbox_feedback_disclosures (
    store_id, destination_id, destination_url, recipient_token_id, store_name, recipient_label, recipient_host
  )
    select store.id, destination.id, destination.url, destination.recipient_token_id, store.name, btrim(p_recipient_label),
      substring(destination.url from '^https://([^/]+)/')
    from private.outbox_destinations destination join api.stores store on store.id = destination.store_id
    where destination.id = p_destination_id and destination.disabled_at is null
      and store.status = 'published' and store.archived_at is null
      and private.outbox_token_has_scope(destination.recipient_token_id, store.id, 'feedback:read')
    returning id into v_disclosure_id;

  if v_disclosure_id is null then
    raise exception using errcode = '42501', message = 'OUTBOX_RECIPIENT_NOT_AUTHORIZED';
  end if;
  return v_disclosure_id;
end;
$$;

create function api.internal_outbox_disable_feedback_disclosure(p_disclosure_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update private.outbox_feedback_disclosures set disabled_at = clock_timestamp()
    where id = p_disclosure_id and disabled_at is null;
  return found;
end;
$$;

create function api.internal_get_outbox_feedback_offer_v1(
  p_session_id uuid, p_token_hash text, p_bind_new boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_session api.interview_sessions;
  v_disclosure private.outbox_feedback_disclosures;
begin
  v_session := private.require_interview_session(p_session_id, p_token_hash);
  if v_session.interview_complete then return null; end if;

  if p_bind_new then
    insert into private.outbox_feedback_offers (session_id, disclosure_id)
      select v_session.id, disclosure.id from private.outbox_feedback_disclosures disclosure
      where disclosure.store_id = v_session.store_id and disclosure.enabled_at <= v_session.created_at
        and private.outbox_feedback_disclosure_is_active(disclosure)
    on conflict (session_id) do nothing;
  end if;

  select disclosure.* into v_disclosure
    from private.outbox_feedback_offers offer
    join private.outbox_feedback_disclosures disclosure on disclosure.id = offer.disclosure_id
    where offer.session_id = v_session.id and disclosure.store_id = v_session.store_id
      and private.outbox_feedback_disclosure_is_active(disclosure);
  if not found then return null; end if;

  return jsonb_build_object(
    'id', v_disclosure.id, 'storeName', v_disclosure.store_name,
    'recipientLabel', v_disclosure.recipient_label, 'recipientHost', v_disclosure.recipient_host,
    'purpose', v_disclosure.purpose, 'version', v_disclosure.version
  );
end;
$$;

create function api.internal_claim_outbox_consented_survey_v1(
  p_session_id uuid, p_token_hash text, p_session_subject_hash text,
  p_idempotency_key_hash text, p_request_hash text, p_kind text,
  p_profile_json jsonb, p_structured_answers_json jsonb, p_rating integer,
  p_visit_frequency text, p_answer_chunks jsonb, p_survey_revision integer,
  p_webhook_disclosure_id uuid, p_webhook_withdrawal_hash text,
  p_withdrawal_hash text default null, p_question_id text default null, p_review_participation boolean default false
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_claim jsonb;
  v_disclosure private.outbox_feedback_disclosures;
  v_consent_id uuid;
  v_event_id uuid;
begin
  -- The existing C path also handles absent Developer API consent. These
  -- operations share the transaction with the independently opted-in notice.
  v_claim := api.internal_claim_consented_survey_v1(
    p_session_id, p_token_hash, p_session_subject_hash, p_idempotency_key_hash,
    p_request_hash, p_kind, p_profile_json, p_structured_answers_json, p_rating,
    p_visit_frequency, p_answer_chunks, p_survey_revision, p_withdrawal_hash,
    p_question_id, p_review_participation
  );

  if p_webhook_withdrawal_hash ~ '^[a-f0-9]{64}$'
    and p_kind = 'survey' and p_structured_answers_json ->> 'schemaVersion' = '3'
    and v_claim ->> 'replayed' = 'false' and v_claim ->> 'resumed' = 'false'
    and v_claim ->> 'interview_complete' = 'true'
  then
    select disclosure.* into v_disclosure
      from private.outbox_feedback_offers offer
      join private.outbox_feedback_disclosures disclosure on disclosure.id = offer.disclosure_id
      where offer.session_id = p_session_id and disclosure.id = p_webhook_disclosure_id
        and disclosure.store_id = (v_claim ->> 'store_id')::uuid
        and private.outbox_feedback_disclosure_is_active(disclosure);
    if found then
      insert into private.outbox_feedback_consents (session_id, disclosure_id, withdrawal_hash)
        values (p_session_id, v_disclosure.id, p_webhook_withdrawal_hash)
        on conflict (session_id) do nothing returning id into v_consent_id;

      if v_consent_id is not null then
        insert into private.outbox_events (store_id, event_type, origin, resource_id, source_operation)
          values (v_disclosure.store_id, 'feedback.received', 'public_interview', v_consent_id, 'qr_feedback_consent')
          returning id into v_event_id;
        insert into private.outbox_deliveries (event_id, destination_id)
          values (v_event_id, v_disclosure.destination_id);
      end if;
    end if;
  end if;

  return v_claim || jsonb_build_object('webhook_consent_saved', exists (
    select 1 from private.outbox_feedback_consents
    where session_id = p_session_id and disclosure_id = p_webhook_disclosure_id
      and withdrawal_hash = p_webhook_withdrawal_hash and withdrawn_at is null
  ));
end;
$$;

create function api.internal_withdraw_outbox_feedback_v1(p_withdrawal_hash text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update private.outbox_feedback_consents set withdrawn_at = coalesce(withdrawn_at, clock_timestamp())
    where withdrawal_hash = p_withdrawal_hash;
  return found;
end;
$$;

create or replace function private.outbox_delivery_is_authorized(p_event_id uuid, p_destination_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.outbox_events event
    join private.outbox_destinations destination on destination.store_id = event.store_id
    cross join lateral (
      select case event.event_type
        when 'report.generated' then 'reports:write'
        when 'proposal.created' then 'proposals:write'
      end as required
    ) scope
    where event.id = p_event_id and destination.id = p_destination_id and destination.disabled_at is null
      and case when event.source_operation = 'qr_feedback_consent'
          and event.event_type = 'feedback.received' and event.origin = 'public_interview' then exists (
          select 1 from private.outbox_feedback_consents consent
          join private.outbox_feedback_disclosures disclosure on disclosure.id = consent.disclosure_id
          join api.interview_sessions session on session.id = consent.session_id
          where consent.id = event.resource_id and consent.withdrawn_at is null
            and disclosure.destination_id = destination.id and disclosure.store_id = event.store_id
            and session.store_id = event.store_id and session.interview_complete
            and private.outbox_feedback_disclosure_is_active(disclosure)
        )
      else private.outbox_source_is_allowed(event)
        and private.outbox_token_has_scope(event.source_token_id, event.store_id, scope.required)
        and private.outbox_token_has_scope(destination.recipient_token_id, event.store_id, scope.required)
      end
  );
$$;

revoke all on function
  private.outbox_feedback_disclosure_is_active(private.outbox_feedback_disclosures),
  api.internal_outbox_enable_feedback_disclosure(uuid, text),
  api.internal_outbox_disable_feedback_disclosure(uuid),
  api.internal_get_outbox_feedback_offer_v1(uuid, text, boolean),
  api.internal_claim_outbox_consented_survey_v1(uuid, text, text, text, text, text, jsonb, jsonb, integer, text, jsonb, integer, uuid, text, text, text, boolean),
  api.internal_withdraw_outbox_feedback_v1(text)
  from public, anon, authenticated, service_role;

grant execute on function
  api.internal_outbox_enable_feedback_disclosure(uuid, text),
  api.internal_outbox_disable_feedback_disclosure(uuid),
  api.internal_get_outbox_feedback_offer_v1(uuid, text, boolean),
  api.internal_claim_outbox_consented_survey_v1(uuid, text, text, text, text, text, jsonb, jsonb, integer, text, jsonb, integer, uuid, text, text, text, boolean),
  api.internal_withdraw_outbox_feedback_v1(text) to service_role;
