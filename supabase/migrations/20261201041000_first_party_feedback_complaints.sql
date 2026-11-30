-- Separate first-party, purpose-specific consent. There is no backfill.
create table private.feedback_complaint_consents (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null unique references api.interview_sessions(id) on delete cascade,
  location_id uuid not null references api.stores(id) on delete cascade,
  question_id text not null,
  purpose_version integer not null check (purpose_version = 1),
  withdrawal_hash text not null unique check (withdrawal_hash ~ '^[a-f0-9]{64}$'),
  granted_at timestamptz not null default statement_timestamp(),
  withdrawn_at timestamptz
);
create index feedback_complaints_queue_idx
  on private.feedback_complaint_consents (location_id, granted_at desc, id desc)
  where withdrawn_at is null;
alter table private.feedback_complaint_consents enable row level security;
revoke all on private.feedback_complaint_consents from public, anon, authenticated, service_role;

create table private.feedback_complaint_assignments (
  consent_id uuid primary key references private.feedback_complaint_consents(id) on delete cascade,
  assignee_id uuid not null references auth.users(id) on delete cascade
);
create index feedback_complaint_assignments_assignee_idx
  on private.feedback_complaint_assignments (assignee_id);
alter table private.feedback_complaint_assignments enable row level security;
revoke all on private.feedback_complaint_assignments from public, anon, authenticated, service_role;

-- Record this purpose only after a single successful, validated survey claim,
-- so another optional disclosure can share the transaction without submitting twice.
create function private.record_feedback_complaint_consent(
  p_claim jsonb, p_session_id uuid, p_kind text, p_structured_answers_json jsonb,
  p_complaint_withdrawal_hash text, p_complaint_question_id text
) returns jsonb language plpgsql set search_path = '' as $$
declare
  v_answer jsonb;
begin
  v_answer := p_structured_answers_json->'answers'->p_complaint_question_id;
  if p_complaint_withdrawal_hash ~ '^[a-f0-9]{64}$'
    and p_kind = 'survey' and p_structured_answers_json->>'schemaVersion' = '3'
    and p_claim->>'interview_complete' = 'true'
    and p_claim->>'replayed' = 'false' and p_claim->>'resumed' = 'false'
    and v_answer->>'type' in ('short_text', 'long_text')
    and jsonb_typeof(v_answer->'value') = 'string'
    and char_length(btrim(v_answer->>'value')) between 1 and 2000 then
    insert into private.feedback_complaint_consents (
      session_id, location_id, question_id, purpose_version, withdrawal_hash
    ) values (
      p_session_id, (p_claim->>'store_id')::uuid, p_complaint_question_id, 1, p_complaint_withdrawal_hash
    ) on conflict (session_id) do nothing;
  end if;

  return p_claim || jsonb_build_object('complaint_consent_saved', exists (
    select 1 from private.feedback_complaint_consents
    where session_id = p_session_id and withdrawal_hash = p_complaint_withdrawal_hash and withdrawn_at is null
  ));
end;
$$;

-- One validated survey submission, independent purpose records and receipts.
create function api.internal_claim_complaint_survey_v1(
  p_session_id uuid, p_token_hash text, p_session_subject_hash text,
  p_idempotency_key_hash text, p_request_hash text, p_kind text,
  p_profile_json jsonb, p_structured_answers_json jsonb, p_rating integer,
  p_visit_frequency text, p_answer_chunks jsonb, p_survey_revision integer,
  p_withdrawal_hash text, p_question_id text, p_review_participation boolean,
  p_complaint_withdrawal_hash text, p_complaint_question_id text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_claim jsonb;
begin
  if p_withdrawal_hash is not null then
    v_claim := api.internal_claim_consented_survey_v1(
      p_session_id, p_token_hash, p_session_subject_hash, p_idempotency_key_hash,
      p_request_hash, p_kind, p_profile_json, p_structured_answers_json, p_rating,
      p_visit_frequency, p_answer_chunks, p_survey_revision, p_withdrawal_hash,
      p_question_id, p_review_participation
    );
  else
    v_claim := api.internal_claim_interview_turn(
      p_session_id, p_token_hash, p_session_subject_hash, p_idempotency_key_hash,
      p_request_hash, p_kind, null, p_profile_json, p_structured_answers_json,
      p_rating, p_visit_frequency, p_answer_chunks, p_survey_revision
    );
  end if;

  return private.record_feedback_complaint_consent(
    v_claim, p_session_id, p_kind, p_structured_answers_json,
    p_complaint_withdrawal_hash, p_complaint_question_id
  );
end;
$$;

-- Reuse the public withdrawal endpoint, with separate digests
-- and independent revocation. Existing Developer API receipts still work.
create function api.internal_withdraw_feedback_sharing_v1(p_withdrawal_hash text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_consent_id uuid;
begin
  update private.feedback_complaint_consents
  set withdrawn_at = coalesce(withdrawn_at, clock_timestamp())
  where withdrawal_hash = p_withdrawal_hash returning id into v_consent_id;
  if found then
    delete from private.feedback_complaint_assignments where consent_id = v_consent_id;
    return true;
  end if;
  return api.internal_withdraw_developer_survey_v1(p_withdrawal_hash);
end;
$$;

-- First matching theme wins. Keep the match list narrow and require a complaint
-- phrase. This is triage from written evidence, without sentiment or rating inference.
create function private.feedback_complaint_theme(p_answer text)
returns text language sql immutable strict set search_path = '' as $$
  select case
    when p_answer ~* '(長く待|待たされ|待ち時間が(少し|やや|とても|かなり)?長|提供が遅|案内が遅|\m(long wait|waited too long|wait was too long|slow service|took too long)\M)'
      and p_answer !~* '(待ち時間が長く(ない|なかった)|\m(no long wait|not a long wait)\M)'
      then 'wait_time'
    when p_answer ~* '(店員の態度が悪|接客が悪|対応が悪|不親切|無愛想|\m(rude staff|unhelpful staff|staff (was|were) rude|ignored us|poor service)\M)'
      then 'staff_service'
    when p_answer ~* '(店内が汚|席が汚|テーブルが汚|トイレが汚|不衛生|\m(dirty (table|tables|restroom|toilet|floor)|unclean (table|restroom)|not clean)\M)'
      then 'cleanliness'
    when p_answer ~* '(料理が冷た|ぬるかった|まずかった|品質が悪|壊れていた|\m(cold food|food was cold|stale food|poor quality|arrived broken)\M)'
      then 'quality'
    when p_answer ~* '(高すぎ|料金が高|値段が高|請求額が違|\m(overcharged|overpriced|too expensive|wrong price)\M)'
      then 'price'
    when p_answer ~* '(入口が分かりにく|入口がわかりにく|車(椅子|いす)で入れ(な|ず|ません)|段差で入れ(な|ず|ません)|駐車場が分かりにく|\m(not wheelchair accessible|could not find the entrance|couldn''t find the entrance|no wheelchair access)\M)'
      then 'access'
  end;
$$;

create function private.feedback_complaint_access_error(
  p_member_id uuid, p_session_id uuid, p_location uuid
) returns text language sql stable set search_path = '' as $$
  select case
    when not exists (
      select 1 from auth.sessions session
      join auth.users member on member.id = session.user_id
      where session.id = p_session_id and member.id = p_member_id and member.is_anonymous is false
        and (session.not_after is null or session.not_after > statement_timestamp())
        and (member.banned_until is null or member.banned_until <= statement_timestamp())
    ) then 'UNAUTHORIZED'
    when not exists (
      select 1 from jsonb_array_elements(api.internal_zero_meo_accessible_stores(p_member_id)) store
      where store->>'id' = p_location::text and store->>'access_role' in ('owner', 'admin')
    ) then 'FORBIDDEN'
  end;
$$;

-- Same access paths as internal_zero_meo_accessible_stores. A neighboring store's
-- direct membership does not qualify. An active organization grant does.
create function private.feedback_complaint_members(p_location uuid)
returns table (id uuid, label text) language sql stable set search_path = '' as $$
  with location as (
    select store.id, store.owner_id, workspace.organization_id
    from api.stores store
    join private.zero_meo_store_workspaces workspace on workspace.store_id = store.id
    where store.id = p_location and store.archived_at is null
  ), granted as (
    select owner_id as user_id from location
    union
    select member.user_id from location
    join private.zero_meo_store_members member on member.store_id = location.id and member.status = 'active'
    union
    select member.user_id from location
    join private.zero_meo_organization_members member
      on member.organization_id = location.organization_id and member.status = 'active'
  )
  select member.id, coalesce(nullif(btrim(member.email), ''), member.id::text)
  from granted join auth.users member on member.id = granted.user_id
  where member.is_anonymous is false
    and (member.banned_until is null or member.banned_until <= statement_timestamp());
$$;

create function private.feedback_complaint_candidates(
  p_location uuid, p_consent_id uuid, p_before_at timestamptz, p_before_id uuid, p_limit integer
) returns table (id uuid, received_at timestamptz, answer text, theme text)
language sql stable set search_path = '' as $$
  -- Like the existing first-party source projection, require the versioned
  -- completed submission and its original store. Only this QR consent table
  -- can originate a complaint. There is no union with other evidence.
  select consent.id, consent.granted_at, answer.value->>'value', classified.theme
  from private.feedback_complaint_consents consent
  join api.interview_sessions session on session.id = consent.session_id and session.store_id = consent.location_id
  cross join lateral (select session.structured_answers_json->'answers'->consent.question_id as value) answer
  cross join lateral (select private.feedback_complaint_theme(answer.value->>'value') as theme) classified
  where consent.location_id = p_location and consent.withdrawn_at is null
    and consent.purpose_version = 1
    and (p_consent_id is null or consent.id = p_consent_id)
    and (p_before_at is null or (consent.granted_at, consent.id) < (p_before_at, p_before_id))
    and session.interview_complete and session.structured_answers_json->>'schemaVersion' = '3'
    and answer.value->>'type' in ('short_text', 'long_text')
    and jsonb_typeof(answer.value->'value') = 'string'
    and char_length(btrim(answer.value->>'value')) between 1 and 2000
    and classified.theme is not null
  order by consent.granted_at desc, consent.id desc limit p_limit;
$$;

create function api.internal_feedback_complaints_v1(
  p_member_id uuid, p_session_id uuid, p_location uuid, p_before_at timestamptz, p_before_id uuid
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_error text := private.feedback_complaint_access_error(p_member_id, p_session_id, p_location);
  v_result jsonb;
begin
  if v_error is not null then return jsonb_build_object('error', v_error); end if;
  if (p_before_at is null) <> (p_before_id is null) then
    return jsonb_build_object('error', 'INVALID_INPUT');
  end if;

  with members as materialized (select * from private.feedback_complaint_members(p_location)),
  candidates as materialized (
    select * from private.feedback_complaint_candidates(p_location, null, p_before_at, p_before_id, 26)
  ), page as (
    select * from candidates order by received_at desc, id desc limit 25
  )
  select jsonb_build_object(
    'members', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'label', label) order by label, id), '[]') from members),
    'complaints', coalesce(jsonb_agg(jsonb_build_object(
      'id', page.id, 'receivedAt', page.received_at, 'answer', page.answer, 'theme', page.theme,
      'assigneeId', members.id
    ) order by page.received_at desc, page.id desc), '[]'),
    'nextCursor', case when (select count(*) from candidates) > 25 then (
      select jsonb_build_object('receivedAt', received_at, 'id', id)
      from page order by received_at, id limit 1
    ) end
  ) into v_result
  from page
  left join private.feedback_complaint_assignments assignment on assignment.consent_id = page.id
  left join members on members.id = assignment.assignee_id;

  return jsonb_build_object('data', v_result);
end;
$$;

create function api.internal_feedback_complaint_assign_v1(
  p_member_id uuid, p_session_id uuid, p_location uuid, p_consent_id uuid,
  p_assignee_id uuid, p_expected_assignee_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_error text := private.feedback_complaint_access_error(p_member_id, p_session_id, p_location);
  v_current_id uuid;
begin
  if v_error is not null then return jsonb_build_object('error', v_error); end if;

  -- Serialize concurrent assignments and withdrawal on the original consent row.
  perform 1 from private.feedback_complaint_consents
  where id = p_consent_id and location_id = p_location and withdrawn_at is null
  for update;
  if not found then return jsonb_build_object('error', 'NOT_FOUND'); end if;
  v_error := private.feedback_complaint_access_error(p_member_id, p_session_id, p_location);
  if v_error is not null then return jsonb_build_object('error', v_error); end if;
  if not exists (select 1 from private.feedback_complaint_candidates(p_location, p_consent_id, null, null, 1)) then
    return jsonb_build_object('error', 'NOT_FOUND');
  end if;

  if p_assignee_id is not null and not exists (
    select 1 from private.feedback_complaint_members(p_location) where id = p_assignee_id
  ) then return jsonb_build_object('error', 'INVALID_ASSIGNEE'); end if;

  select member.id into v_current_id from private.feedback_complaint_assignments current_assignment
  join private.feedback_complaint_members(p_location) member on member.id = current_assignment.assignee_id
  where current_assignment.consent_id = p_consent_id;

  if v_current_id is distinct from p_expected_assignee_id and v_current_id is distinct from p_assignee_id then
    return jsonb_build_object('error', 'CONFLICT');
  end if;
  if p_assignee_id is null then
    delete from private.feedback_complaint_assignments where consent_id = p_consent_id;
  else
    insert into private.feedback_complaint_assignments (consent_id, assignee_id)
    select p_consent_id, id from private.feedback_complaint_members(p_location) where id = p_assignee_id
    on conflict (consent_id) do update set assignee_id = excluded.assignee_id;
    if not found then return jsonb_build_object('error', 'INVALID_ASSIGNEE'); end if;
  end if;
  return jsonb_build_object('data', jsonb_build_object('assigneeId', p_assignee_id));
end;
$$;

revoke all on function private.record_feedback_complaint_consent(jsonb,uuid,text,jsonb,text,text),
  private.feedback_complaint_theme(text), private.feedback_complaint_access_error(uuid,uuid,uuid),
  private.feedback_complaint_members(uuid), private.feedback_complaint_candidates(uuid,uuid,timestamptz,uuid,integer)
  from public, anon, authenticated, service_role;

revoke all on function api.internal_claim_complaint_survey_v1(uuid,text,text,text,text,text,jsonb,jsonb,integer,text,jsonb,integer,text,text,boolean,text,text),
  api.internal_withdraw_feedback_sharing_v1(text),
  api.internal_feedback_complaints_v1(uuid,uuid,uuid,timestamptz,uuid),
  api.internal_feedback_complaint_assign_v1(uuid,uuid,uuid,uuid,uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function api.internal_claim_complaint_survey_v1(uuid,text,text,text,text,text,jsonb,jsonb,integer,text,jsonb,integer,text,text,boolean,text,text),
  api.internal_withdraw_feedback_sharing_v1(text),
  api.internal_feedback_complaints_v1(uuid,uuid,uuid,timestamptz,uuid),
  api.internal_feedback_complaint_assign_v1(uuid,uuid,uuid,uuid,uuid,uuid)
  to service_role;
