-- Review participation has a separate capability for newly submitted surveys.
-- Existing Developer API receipts continue to withdraw their shared source.
alter table private.developer_api_survey_consent
  add column review_withdrawal_hash text unique
  check (review_withdrawal_hash ~ '^[a-f0-9]{64}$');

-- Validate the selected value from the committed survey row in this transaction.
-- The existing complaint claim RPC keeps its original helper signature.
create or replace function private.record_feedback_complaint_consent(
  p_claim jsonb, p_session_id uuid, p_kind text, p_structured_answers_json jsonb,
  p_complaint_withdrawal_hash text, p_complaint_question_id text
) returns jsonb language plpgsql set search_path = '' as $$
declare
  v_location uuid := (p_claim->>'store_id')::uuid;
  v_answer jsonb;
begin
  if p_complaint_withdrawal_hash ~ '^[a-f0-9]{64}$' and p_kind = 'survey'
    and p_claim->>'interview_complete' = 'true'
    and p_claim->>'replayed' = 'false' and p_claim->>'resumed' = 'false' then
    select session.structured_answers_json->'answers'->p_complaint_question_id into v_answer
    from api.interview_sessions session
    where session.id = p_session_id and session.store_id = v_location and session.interview_complete
      and session.structured_answers_json->>'schemaVersion' = '3';

    if v_answer->>'type' in ('short_text', 'long_text')
      and jsonb_typeof(v_answer->'value') = 'string'
      and char_length(btrim(v_answer->>'value')) between 1 and 2000 then
      insert into private.feedback_complaint_consents (
        session_id, location_id, question_id, purpose_version, withdrawal_hash
      ) values (
        p_session_id, v_location, p_complaint_question_id, 1, p_complaint_withdrawal_hash
      ) on conflict (session_id) do nothing;
    end if;
  end if;
  return p_claim || jsonb_build_object('complaint_consent_saved', exists (
    select 1 from private.feedback_complaint_consents
    where session_id = p_session_id and withdrawal_hash = p_complaint_withdrawal_hash and withdrawn_at is null
  ));
end;
$$;

-- The outbox claim calls the Developer API claim, which saves the turn once.
-- The other purposes use its result and share that same transaction.
create function api.internal_claim_purpose_scoped_survey_v1(
  p_session_id uuid, p_token_hash text, p_session_subject_hash text,
  p_idempotency_key_hash text, p_request_hash text, p_kind text,
  p_profile_json jsonb, p_structured_answers_json jsonb, p_rating integer,
  p_visit_frequency text, p_answer_chunks jsonb, p_survey_revision integer,
  p_webhook_disclosure_id uuid default null, p_webhook_withdrawal_hash text default null,
  p_withdrawal_hash text default null, p_question_id text default null, p_review_participation boolean default false,
  p_complaint_withdrawal_hash text default null, p_complaint_question_id text default null,
  p_review_withdrawal_hash text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_claim jsonb;
begin
  v_claim := api.internal_claim_outbox_consented_survey_v1(
    p_session_id, p_token_hash, p_session_subject_hash, p_idempotency_key_hash,
    p_request_hash, p_kind, p_profile_json, p_structured_answers_json, p_rating,
    p_visit_frequency, p_answer_chunks, p_survey_revision,
    p_webhook_disclosure_id, p_webhook_withdrawal_hash,
    p_withdrawal_hash, p_question_id, p_review_participation and coalesce(p_review_withdrawal_hash ~ '^[a-f0-9]{64}$', false)
  );

  if p_complaint_withdrawal_hash is not null then
    v_claim := private.record_feedback_complaint_consent(
      v_claim, p_session_id, p_kind, p_structured_answers_json,
      p_complaint_withdrawal_hash, p_complaint_question_id
    );
  end if;

  if p_review_participation is true and p_review_withdrawal_hash ~ '^[a-f0-9]{64}$'
    and v_claim->>'developer_consent_saved' = 'true'
    and v_claim->>'replayed' = 'false' and v_claim->>'resumed' = 'false' then
    update private.developer_api_survey_consent set review_withdrawal_hash = p_review_withdrawal_hash
    where session_id = p_session_id and withdrawal_hash = p_withdrawal_hash
      and review_participation and review_withdrawal_hash is null;
  end if;

  return v_claim || jsonb_build_object('review_participation_saved', exists (
    select 1 from private.developer_api_survey_consent
    where session_id = p_session_id and withdrawal_hash = p_withdrawal_hash
      and review_withdrawal_hash = p_review_withdrawal_hash and review_participation
  ));
end;
$$;

create function api.internal_withdraw_review_participation_v1(p_withdrawal_hash text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update private.developer_api_survey_consent set review_participation = false
  where review_withdrawal_hash = p_withdrawal_hash;
  return found;
end;
$$;

create function api.internal_withdraw_complaint_survey_v1(p_withdrawal_hash text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_consent_id uuid;
begin
  update private.feedback_complaint_consents
  set withdrawn_at = coalesce(withdrawn_at, clock_timestamp())
  where withdrawal_hash = p_withdrawal_hash returning id into v_consent_id;
  if not found then return false; end if;
  delete from private.feedback_complaint_assignments where consent_id = v_consent_id;
  return true;
end;
$$;

-- Keep the earlier complaint migration's SQL callers working.
create or replace function api.internal_withdraw_feedback_sharing_v1(p_withdrawal_hash text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if api.internal_withdraw_complaint_survey_v1(p_withdrawal_hash) then return true; end if;
  return api.internal_withdraw_developer_survey_v1(p_withdrawal_hash);
end;
$$;

revoke all on function
  api.internal_claim_purpose_scoped_survey_v1(uuid,text,text,text,text,text,jsonb,jsonb,integer,text,jsonb,integer,uuid,text,text,text,boolean,text,text,text),
  api.internal_withdraw_complaint_survey_v1(text),
  api.internal_withdraw_review_participation_v1(text)
  from public, anon, authenticated, service_role;

grant execute on function
  api.internal_claim_purpose_scoped_survey_v1(uuid,text,text,text,text,text,jsonb,jsonb,integer,text,jsonb,integer,uuid,text,text,text,boolean,text,text,text),
  api.internal_withdraw_complaint_survey_v1(text),
  api.internal_withdraw_review_participation_v1(text)
  to service_role;
