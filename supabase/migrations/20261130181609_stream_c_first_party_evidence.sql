-- Stream C owns these records. The legacy survey, workspace and geo-grid
-- storage remain independent. There is deliberately no consent backfill.
create table private.developer_api_survey_consent (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null unique references api.interview_sessions(id) on delete cascade,
  location_id uuid not null references api.stores(id) on delete cascade,
  question_id text,
  review_participation boolean not null default false,
  disclosure_version integer not null check (disclosure_version = 1),
  withdrawal_hash text not null unique check (withdrawal_hash ~ '^[a-f0-9]{64}$'),
  granted_at timestamptz not null default statement_timestamp(),
  withdrawn_at timestamptz,
  check (not review_participation or question_id is not null)
);
create index developer_api_survey_consent_location_idx
  on private.developer_api_survey_consent (location_id, id) where withdrawn_at is null;

create table private.developer_api_evidence (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references api.stores(id) on delete cascade,
  recorded_by uuid references auth.users(id) on delete set null,
  kind text not null check (kind in ('owned_website', 'owned_profile', 'manual_first_party')),
  source_url text,
  source_origin text,
  observed_at timestamptz not null,
  facts jsonb not null check (jsonb_typeof(facts) = 'object'),
  recorded_at timestamptz not null default statement_timestamp(),
  retired_at timestamptz,
  check ((kind = 'owned_profile') = (source_url is null and source_origin is null))
);
create index developer_api_evidence_location_idx on private.developer_api_evidence (location_id, id);

create table private.developer_api_evidence_operations (
  location_id uuid not null references api.stores(id) on delete cascade,
  member_id uuid not null references auth.users(id) on delete cascade,
  key_hash text not null check (key_hash ~ '^[a-f0-9]{64}$'),
  request_hash text not null check (request_hash ~ '^[a-f0-9]{64}$'),
  result jsonb not null,
  primary key (location_id, member_id, key_hash)
);
create index developer_api_evidence_operations_member_idx
  on private.developer_api_evidence_operations (member_id);

create table private.developer_api_artifacts (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references api.stores(id) on delete cascade,
  operation text not null check (operation in ('draft', 'proposal', 'report')),
  draft_type text check (draft_type in ('review', 'review_reply', 'post')),
  evidence_ids uuid[] not null check (cardinality(evidence_ids) between 1 and 50),
  created_at timestamptz not null default statement_timestamp(),
  check ((operation = 'draft') = (draft_type is not null))
);
create index developer_api_artifacts_location_idx on private.developer_api_artifacts (location_id, id);
create table private.developer_api_location_reports (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null references api.stores(id) on delete cascade,
  status_at_creation text not null check (status_at_creation in ('draft', 'published', 'paused')),
  created_at timestamptz not null default statement_timestamp()
);
create index developer_api_location_reports_location_idx on private.developer_api_location_reports (location_id, id);

alter table private.developer_api_survey_consent enable row level security;
alter table private.developer_api_evidence enable row level security;
alter table private.developer_api_artifacts enable row level security;
alter table private.developer_api_evidence_operations enable row level security;
alter table private.developer_api_location_reports enable row level security;
revoke all on private.developer_api_survey_consent, private.developer_api_evidence,
  private.developer_api_artifacts, private.developer_api_location_reports,
  private.developer_api_evidence_operations from public, anon, authenticated, service_role;

-- Atomically record consent on the validated fixed-survey submission. Legacy
-- submissions and retries of earlier requests cannot acquire consent.
create function api.internal_claim_consented_survey_v1(
  p_session_id uuid, p_token_hash text, p_session_subject_hash text,
  p_idempotency_key_hash text, p_request_hash text, p_kind text,
  p_profile_json jsonb, p_structured_answers_json jsonb, p_rating integer,
  p_visit_frequency text, p_answer_chunks jsonb, p_survey_revision integer,
  p_withdrawal_hash text, p_question_id text, p_review_participation boolean
) returns jsonb language plpgsql set search_path = '' security definer as $$
declare
  v_claim jsonb;
  v_location uuid;
  v_question text;
  v_answer jsonb;
begin
  v_claim := api.internal_claim_interview_turn(
    p_session_id, p_token_hash, p_session_subject_hash, p_idempotency_key_hash,
    p_request_hash, p_kind, null, p_profile_json, p_structured_answers_json,
    p_rating, p_visit_frequency, p_answer_chunks, p_survey_revision
  );
  if p_withdrawal_hash ~ '^[a-f0-9]{64}$'
    and p_structured_answers_json->>'schemaVersion' = '3'
    and p_kind = 'survey'
    and v_claim->>'interview_complete' = 'true'
    and v_claim->>'replayed' = 'false'
    and v_claim->>'resumed' = 'false' then
    v_location := (v_claim->>'store_id')::uuid;
    v_answer := p_structured_answers_json->'answers'->p_question_id;
    if v_answer->>'type' in ('short_text', 'long_text')
       and jsonb_typeof(v_answer->'value') = 'string'
       and char_length(v_answer->>'value') between 1 and 2000 then
      v_question := p_question_id;
    end if;
    if v_question is not null or p_rating is not null then
      insert into private.developer_api_survey_consent (
        session_id, location_id, question_id, review_participation, disclosure_version, withdrawal_hash
      ) values (
        p_session_id, v_location, v_question, v_question is not null and p_review_participation is true,
        1, p_withdrawal_hash
      ) on conflict (session_id) do nothing;
    end if;
  end if;
  return v_claim || jsonb_build_object('developer_consent_saved', exists (
    select 1 from private.developer_api_survey_consent
    where session_id = p_session_id and withdrawal_hash = p_withdrawal_hash and withdrawn_at is null
  ));
end;
$$;

create function api.internal_withdraw_developer_survey_v1(p_withdrawal_hash text)
returns boolean language plpgsql set search_path = '' security definer as $$
begin
  update private.developer_api_survey_consent
  set withdrawn_at = coalesce(withdrawn_at, clock_timestamp())
  where withdrawal_hash = p_withdrawal_hash;
  return found;
end;
$$;

-- Only first-party registry linkage is checked here. URL contents are never
-- fetched. The locator and dated, structured manual observation are supplied
-- by the authenticated operator and can be independently inspected.
create function private.developer_api_source_matches(p_location uuid, p_origin text)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from api.stores store
    where store.id = p_location and store.archived_at is null
      and p_origin = lower(substring(store.website_url from '^https://[^/?#]+'))
  );
$$;

create function api.internal_developer_api_operator_evidence_v1(
  p_member_id uuid, p_session_id uuid, p_location uuid, p_operation text,
  p_input jsonb, p_key_hash text, p_request_hash text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_entry private.developer_api_evidence%rowtype;
  v_previous private.developer_api_evidence_operations%rowtype;
  v_result jsonb;
  v_kind text := p_input->>'kind';
  v_observed_at timestamptz;
  v_facts jsonb;
begin
  if not exists (
    select 1 from auth.sessions session join auth.users member on member.id = session.user_id
    where session.id = p_session_id and member.id = p_member_id and member.is_anonymous is false
      and (session.not_after is null or session.not_after > statement_timestamp())
      and (member.banned_until is null or member.banned_until <= statement_timestamp())
  ) then return jsonb_build_object('error', 'UNAUTHORIZED'); end if;
  if not exists (
    select 1 from jsonb_array_elements(api.internal_zero_meo_accessible_stores(p_member_id)) store
    where store->>'id' = p_location::text and store->>'access_role' in ('owner', 'admin')
  ) then return jsonb_build_object('error', 'FORBIDDEN'); end if;

  if p_operation = 'list' then
    return jsonb_build_object('data', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'id', evidence.id, 'kind', evidence.kind, 'sourceUrl', evidence.source_url,
        'observedAt', evidence.observed_at, 'facts', evidence.facts,
        'eligible', evidence.kind = 'owned_profile' or private.developer_api_source_matches(p_location, evidence.source_origin)
      )) order by evidence.recorded_at desc, evidence.id)
      from (select * from private.developer_api_evidence where location_id = p_location
        and retired_at is null order by recorded_at desc, id limit 100) evidence
    ), '[]'::jsonb));
  end if;
  if p_operation not in ('create', 'retire') or p_key_hash is null or p_request_hash is null then
    return jsonb_build_object('error', 'INVALID_INPUT');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('developer_api_evidence:' || p_location::text, 0));
  select * into v_previous from private.developer_api_evidence_operations
  where location_id = p_location and member_id = p_member_id and key_hash = p_key_hash;
  if found then
    if v_previous.request_hash <> p_request_hash then
      return jsonb_build_object('error', 'IDEMPOTENCY_CONFLICT');
    end if;
    return v_previous.result;
  end if;
  if p_operation = 'retire' then
    update private.developer_api_evidence set retired_at = coalesce(retired_at, statement_timestamp())
    where id = (p_input->>'id')::uuid and location_id = p_location;
    if not found then return jsonb_build_object('error', 'NOT_FOUND'); end if;
    v_result := jsonb_build_object('data', jsonb_build_object('retired', true));
    insert into private.developer_api_evidence_operations
      values (p_location, p_member_id, p_key_hash, p_request_hash, v_result);
    return v_result;
  end if;

  if v_kind = 'owned_profile' then
    select jsonb_build_object('metric', 'survey_published', 'state',
      case when status = 'published' then 'present' else 'missing' end)
    into strict v_facts from api.stores where id = p_location and archived_at is null;
    v_observed_at := statement_timestamp();
  else
    if not private.developer_api_source_matches(p_location, p_input->>'sourceOrigin') then
      return jsonb_build_object('error', 'INVALID_EVIDENCE');
    end if;
    v_observed_at := (p_input->>'observedAt')::timestamptz;
    if v_observed_at is null or v_observed_at > statement_timestamp() + interval '1 minute' then
      return jsonb_build_object('error', 'INVALID_EVIDENCE');
    end if;
    v_facts := case when v_kind = 'owned_website'
      then jsonb_build_object('metric', p_input->>'metric', 'state', p_input->>'state')
      else jsonb_build_object('keyword', p_input->>'keyword', 'rank', p_input->'rank') end;
  end if;
  insert into private.developer_api_evidence (
    location_id, recorded_by, kind, source_url, source_origin, observed_at, facts
  ) values (
    p_location, p_member_id, v_kind, p_input->>'sourceUrl', p_input->>'sourceOrigin',
    v_observed_at, v_facts
  ) returning * into v_entry;
  v_result := jsonb_build_object('data', jsonb_build_object('id', v_entry.id));
  insert into private.developer_api_evidence_operations
    values (p_location, p_member_id, p_key_hash, p_request_hash, v_result);
  return v_result;
end;
$$;

-- The only inputs available to API derivations. A survey answer is read from
-- the validated submission while consent remains active. An evidence locator
-- stops qualifying if the store's recorded website origin has changed.
create function private.developer_api_sources(p_location uuid)
returns table (id uuid, kind text, observed_at timestamptz, content jsonb)
language sql stable set search_path = '' as $$
  select consent.id, 'qr_survey'::text, consent.granted_at, jsonb_strip_nulls(jsonb_build_object(
    'text', case when answer.value->>'type' in ('short_text', 'long_text') then answer.value->>'value' end,
    'rating', session.rating, 'reviewParticipation', consent.review_participation
  ))
  from private.developer_api_survey_consent consent
  join api.interview_sessions session on session.id = consent.session_id and session.store_id = consent.location_id
  cross join lateral (select session.structured_answers_json->'answers'->consent.question_id as value) answer
  where consent.location_id = p_location and consent.withdrawn_at is null and consent.disclosure_version = 1
    and session.interview_complete and session.structured_answers_json->>'schemaVersion' = '3'
  union all
  select evidence.id, evidence.kind, evidence.observed_at,
    evidence.facts || jsonb_strip_nulls(jsonb_build_object('sourceUrl', evidence.source_url))
  from private.developer_api_evidence evidence
  where evidence.location_id = p_location and evidence.retired_at is null
    and (evidence.kind = 'owned_profile' or private.developer_api_source_matches(p_location, evidence.source_origin));
$$;

create function private.developer_api_source_fields(p_kind text, p_time timestamptz, p_unknown boolean default false)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('provenance', 'first_party', 'source', p_kind, 'timestamp', p_time, 'unknown', p_unknown);
$$;

create function private.developer_api_source_refs(p_ids uuid[])
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'source', 'first_party') order by ordinal), '[]')
  from unnest(p_ids) with ordinality ids(id, ordinal);
$$;

revoke all on function api.internal_claim_consented_survey_v1(uuid,text,text,text,text,text,jsonb,jsonb,integer,text,jsonb,integer,text,text,boolean),
  api.internal_withdraw_developer_survey_v1(text), api.internal_developer_api_operator_evidence_v1(uuid,uuid,uuid,text,jsonb,text,text)
  from public, anon, authenticated, service_role;
grant execute on function api.internal_claim_consented_survey_v1(uuid,text,text,text,text,text,jsonb,jsonb,integer,text,jsonb,integer,text,text,boolean),
  api.internal_withdraw_developer_survey_v1(text), api.internal_developer_api_operator_evidence_v1(uuid,uuid,uuid,text,jsonb,text,text)
  to service_role;
revoke all on function private.developer_api_source_matches(uuid,text), private.developer_api_sources(uuid),
  private.developer_api_source_fields(text,timestamptz,boolean), private.developer_api_source_refs(uuid[])
  from public, anon, authenticated, service_role;

create function private.developer_api_checks(p_location uuid)
returns table (metric text, state text, evidence_id uuid, observed_at timestamptz)
language sql stable set search_path = '' as $$
  select expected.metric, coalesce(latest.state, 'unknown'), latest.id, latest.observed_at
  from (values ('hours'), ('contact'), ('accessibility'), ('survey_published')) expected(metric)
  left join lateral (
    select source.id, source.observed_at, source.content->>'state' as state
    from private.developer_api_sources(p_location) source
    where source.kind in ('owned_website', 'owned_profile')
      and source.content->>'metric' = expected.metric
    order by source.observed_at desc, source.id desc limit 1
  ) latest on true;
$$;

create function private.developer_api_aggregate(p_location uuid, p_operation text, p_now timestamptz)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_count bigint;
  v_rated bigint;
  v_average numeric;
  v_low bigint;
  v_high bigint;
  v_detail jsonb;
  v_evidence uuid[];
begin
  if p_operation = 'feedback_analysis' then
    with feedback as (
      select (content->>'rating')::integer rating
      from private.developer_api_sources(p_location) where kind = 'qr_survey'
    )
    select count(*), count(rating), round(avg(rating), 2),
      count(*) filter (where rating <= 2), count(*) filter (where rating >= 4)
    into v_count, v_rated, v_average, v_low, v_high from feedback;

    return private.developer_api_source_fields('qr_survey', p_now, v_rated = 0)
      || jsonb_build_object('feedbackCount', v_count, 'ratedCount', v_rated,
        'averageRating', v_average, 'lowRatingCount', v_low, 'highRatingCount', v_high,
        'summary', format('%s consented responses, %s with a rating.', v_count, v_rated),
        'themes', to_jsonb(array_remove(array[
          case when v_low > 0 then 'Ratings of 1 or 2' end,
          case when v_high > 0 then 'Ratings of 4 or 5' end
        ], null)));
  end if;

  select jsonb_agg(jsonb_build_object('metric', metric, 'state', state, 'unknown', state = 'unknown',
      'evidenceId', evidence_id, 'observedAt', observed_at) order by metric),
    array_agg(evidence_id order by metric) filter (where evidence_id is not null),
    count(*) filter (where state = 'unknown')
  into v_detail, v_evidence, v_count from private.developer_api_checks(p_location);
  return private.developer_api_source_fields('first_party_diagnosis', p_now, v_count > 0)
    || jsonb_build_object('id', p_location, 'updatedAt', p_now,
      'summary', format('%s of 4 checks have dated first-party evidence.', 4 - v_count),
      'findings', (select jsonb_agg((item->>'metric') || ' — ' || (item->>'state')) from jsonb_array_elements(v_detail) item),
      'checks', v_detail)
    || case when v_evidence is null then '{}'::jsonb
         else jsonb_build_object('evidence', private.developer_api_source_refs(v_evidence)) end;
end;
$$;

create function private.developer_api_artifact_result(p_artifact private.developer_api_artifacts)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_count integer;
  v_feedback integer;
  v_average numeric;
  v_checked integer;
  v_missing integer;
  v_manual integer;
  v_measured integer;
  v_quote text;
  v_post text;
  v_result jsonb;
begin
  select count(*), count(*) filter (where kind = 'qr_survey'),
    round(avg((content->>'rating')::integer) filter (where kind = 'qr_survey'), 2),
    count(*) filter (where kind in ('owned_website', 'owned_profile')),
    count(*) filter (where kind in ('owned_website', 'owned_profile') and content->>'state' = 'missing'),
    count(*) filter (where kind = 'manual_first_party'),
    count(*) filter (where kind = 'manual_first_party' and content->>'rank' is not null),
    max(content->>'text') filter (where kind = 'qr_survey' and content->>'reviewParticipation' = 'true'),
    min(case content->>'metric'
      when 'hours' then 'Visit our website for current opening hours.'
      when 'contact' then 'Find our contact details on our website.'
      when 'accessibility' then 'See our website for accessibility information.'
      when 'survey_published' then 'Our visitor survey is open for feedback.'
    end) filter (where kind in ('owned_website', 'owned_profile') and content->>'state' = 'present')
  into v_count, v_feedback, v_average, v_checked, v_missing, v_manual, v_measured, v_quote, v_post
  from private.developer_api_sources(p_artifact.location_id)
  where id = any(p_artifact.evidence_ids);
  if v_count <> cardinality(p_artifact.evidence_ids) then return null; end if;
  v_result := private.developer_api_source_fields('developer_' || p_artifact.operation, p_artifact.created_at)
    || jsonb_build_object('id', p_artifact.id, 'locationId', p_artifact.location_id,
      'createdAt', p_artifact.created_at, 'evidence', private.developer_api_source_refs(p_artifact.evidence_ids));
  if p_artifact.operation = 'draft' then
    if (p_artifact.draft_type = 'review' and (v_count <> 1 or v_quote is null))
      or (p_artifact.draft_type = 'review_reply' and v_feedback <> v_count)
      or (p_artifact.draft_type = 'post' and (v_feedback <> 0 or v_post is null)) then return null; end if;
    return v_result || jsonb_build_object('type', p_artifact.draft_type, 'status', 'draft',
      'text', case p_artifact.draft_type when 'review' then v_quote when 'post' then v_post
        else 'Thank you for sharing feedback about your visit. We appreciate the opportunity to learn from your experience.' end);
  end if;
  return v_result || jsonb_build_object(
    'status', case when p_artifact.operation = 'proposal' then 'proposed' else 'recorded' end,
    'title', case when p_artifact.operation = 'proposal' then 'Review first-party evidence' else 'First-party location report' end,
    'summary', format(
      '%s dated source records. %s consented survey responses (average rating %s). %s of %s site or profile checks recorded as missing. %s of %s manual observations have a measured rank.',
      v_count, v_feedback, coalesce(v_average::text, 'unknown'), v_missing, v_checked, v_measured, v_manual));
end;
$$;

create function private.developer_api_lock_sources(p_location uuid, p_ids uuid[])
returns void language plpgsql set search_path = '' as $$
begin
  perform 1 from private.developer_api_survey_consent
  where location_id = p_location and id = any(p_ids) order by id for share;
  perform 1 from private.developer_api_evidence
  where location_id = p_location and id = any(p_ids) order by id for share;
end;
$$;

create function private.developer_api_page(p_location uuid, p_operation text, p_after uuid, p_limit integer)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_rows jsonb;
begin
  if p_operation = 'feedback' then
    select jsonb_agg(row.data order by row.id) into v_rows
    from (
      select source.id, private.developer_api_source_fields(source.kind, source.observed_at)
        || jsonb_build_object('id', source.id, 'createdAt', source.observed_at)
        || source.content data
      from private.developer_api_sources(p_location) source
      where source.kind = 'qr_survey' and (p_after is null or source.id > p_after)
      order by source.id limit p_limit + 1
    ) row;
  elsif p_operation = 'rankings' then
    select jsonb_agg(row.data order by row.id) into v_rows
    from (
      select source.id, private.developer_api_source_fields(source.kind, source.observed_at, source.content->>'rank' is null)
        || jsonb_build_object('id', source.id, 'observedAt', source.observed_at)
        || source.content data
      from private.developer_api_sources(p_location) source
      where source.kind = 'manual_first_party' and (p_after is null or source.id > p_after)
      order by source.id limit p_limit + 1
    ) row;
  elsif p_operation = 'improvements' then
    select jsonb_agg(row.data order by row.id) into v_rows
    from (
      select evidence_id id, private.developer_api_source_fields('first_party_diagnosis', observed_at)
        || jsonb_build_object('id', evidence_id, 'status', 'suggested',
          'title', case metric
            when 'hours' then 'Add opening hours'
            when 'contact' then 'Add contact details'
            when 'accessibility' then 'Add accessibility information'
            when 'survey_published' then 'Review survey availability' end,
          'summary', 'The latest first-party observation recorded this check as missing.',
          'evidence', private.developer_api_source_refs(array[evidence_id])) data
      from private.developer_api_checks(p_location)
      where state = 'missing' and (p_after is null or evidence_id > p_after)
      order by evidence_id limit p_limit + 1
    ) row;
  else
    with sources as materialized (
      select id, kind, observed_at from private.developer_api_sources(p_location)
    ), events as (
      select id, kind, observed_at created_at from sources
      union all
      select artifact.id, artifact.operation, artifact.created_at
      from private.developer_api_artifacts artifact
      where artifact.location_id = p_location and not exists (
        select 1 from unnest(artifact.evidence_ids) ids(id)
        where not exists (select 1 from sources where sources.id = ids.id)
      )
      union all
      select id, 'report', created_at from private.developer_api_location_reports where location_id = p_location
      union all
      select id, 'proposal', created_at from private.developer_api_proposals where location_id = p_location
    )
    select jsonb_agg((private.developer_api_source_fields(page.kind, page.created_at)
      || jsonb_build_object('id', page.id, 'kind', page.kind,
        'status', 'recorded', 'createdAt', page.created_at)) order by page.id)
    into v_rows from (
      select * from events where p_after is null or id > p_after order by id limit p_limit + 1
    ) page;
  end if;
  return coalesce(v_rows, '[]'::jsonb);
end;
$$;

revoke all on function private.developer_api_checks(uuid), private.developer_api_aggregate(uuid,text,timestamptz),
  private.developer_api_artifact_result(private.developer_api_artifacts),
  private.developer_api_lock_sources(uuid,uuid[]), private.developer_api_page(uuid,text,uuid,integer)
  from public, anon, authenticated, service_role;

alter table private.developer_api_tokens drop constraint developer_api_tokens_scopes_check;
alter table private.developer_api_tokens add constraint developer_api_tokens_scopes_check
  check (cardinality(scopes) >= 1 and cardinality(scopes) <= 9 and scopes <@ array[
    'locations:read', 'proposals:read', 'proposals:write', 'reports:write',
    'feedback:read', 'rankings:read', 'audit:read', 'history:read', 'drafts:write'
  ]);

create or replace function api.internal_developer_api_request_v1(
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
  v_artifact private.developer_api_artifacts%rowtype;
  v_report private.developer_api_location_reports%rowtype;
  v_evidence uuid[];
  v_request jsonb := p_input;
  v_record jsonb;
  v_is_artifact boolean := p_operation in ('record_draft', 'record_proposal', 'record_report');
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
    when 'create_report' then 'reports:write' when 'record_report' then 'reports:write'
    when 'record_proposal' then 'proposals:write' when 'record_draft' then 'drafts:write'
    when 'feedback' then 'feedback:read' when 'feedback_analysis' then 'feedback:read'
    when 'rankings' then 'rankings:read' when 'audit' then 'audit:read'
    when 'improvements' then 'audit:read' when 'history' then 'history:read'
    else 'invalid'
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
    select * into v_artifact from private.developer_api_artifacts
      where id = (p_input->>'proposalId')::uuid and operation = 'proposal';
    if found then
      if (p_input ? 'locationId' and v_artifact.location_id <> (p_input->>'locationId')::uuid)
        or not exists (select 1 from jsonb_array_elements(v_locations) store where store->>'id' = v_artifact.location_id::text) then
        return jsonb_build_object('error', 'NOT_FOUND');
      end if;
      v_location_id := v_artifact.location_id;
      perform private.developer_api_lock_sources(v_location_id, v_artifact.evidence_ids);
      v_record := private.developer_api_artifact_result(v_artifact);
      if v_record is null then return jsonb_build_object('error', 'NOT_FOUND'); end if;
      v_response := jsonb_build_object('data', v_record);
    else
      select * into v_proposal from private.developer_api_proposals where id = (p_input->>'proposalId')::uuid;
      if not found
        or (p_input ? 'locationId' and v_proposal.location_id <> (p_input->>'locationId')::uuid)
        or not exists (
          select 1 from jsonb_array_elements(v_locations) store where store->>'id' = v_proposal.location_id::text
        ) then
        return jsonb_build_object('error', 'NOT_FOUND');
      end if;
      v_location_id := v_proposal.location_id;
      v_response := jsonb_build_object('data',
        private.developer_api_proposal_result(v_proposal) ||
        case when p_input ? 'locationId' then private.developer_api_source_fields('developer_proposal', v_proposal.created_at)
          else '{}'::jsonb end);
    end if;
  else
    v_location_id := (p_input->>'locationId')::uuid;
    select store into v_location from jsonb_array_elements(v_locations) store where store->>'id' = v_location_id::text;
    if v_location is null then return jsonb_build_object('error', 'FORBIDDEN'); end if;
    if p_operation = 'location' then
      v_response := jsonb_build_object('data', v_location);
    elsif p_operation in ('feedback_analysis', 'audit') then
      v_response := jsonb_build_object('data', private.developer_api_aggregate(v_location_id, p_operation, v_now));
    elsif p_operation in ('feedback', 'rankings', 'improvements', 'history') then
      v_response := jsonb_build_object('data',
        private.developer_api_page(v_location_id, p_operation, (p_input->>'after')::uuid, (p_input->>'limit')::integer));
    else
      if p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$' then
        return jsonb_build_object('error', 'INVALID_INPUT');
      end if;
      if v_is_artifact then
        select array_agg(id::uuid order by ordinal) into v_evidence
        from jsonb_array_elements_text(p_input->'evidenceIds') with ordinality refs(id, ordinal);
        if v_evidence is null or p_input->>'requestHash' is null then
          return jsonb_build_object('error', 'INVALID_INPUT');
        end if;
        -- Never retain visitor words or caller-supplied text in the replay ledger.
        v_request := jsonb_build_object('hash', p_input->>'requestHash');
        perform private.developer_api_lock_sources(v_location_id, v_evidence);
      end if;
      select * into v_previous from private.developer_api_operations
      where token_id = v_token.id and key_hash = p_key_hash;
      if found then
        if v_previous.operation <> p_operation or v_previous.request <> v_request then
          return jsonb_build_object('error', 'IDEMPOTENCY_CONFLICT');
        end if;
        if v_is_artifact then
          select * into v_artifact from private.developer_api_artifacts
          where id = (v_previous.response->>'id')::uuid and location_id = v_location_id;
          if not found then return jsonb_build_object('error', 'INVALID_EVIDENCE'); end if;
          v_record := private.developer_api_artifact_result(v_artifact);
          if v_record is null then return jsonb_build_object('error', 'INVALID_EVIDENCE'); end if;
          v_response := jsonb_build_object('data', v_record);
        else
          v_response := v_previous.response;
          -- Original v1 snapshots had no ID. Allocate a persistent ID once,
          -- using the original observed state and time during replay.
          if p_operation = 'create_report' and not ((v_response->'data') ? 'id') then
            insert into private.developer_api_location_reports (location_id, status_at_creation, created_at)
            values (v_location_id, v_response#>>'{data,location,status}',
              (v_response#>>'{data,provenance,timestamp}')::timestamptz)
            returning * into v_report;
            v_response := jsonb_set(v_response, '{data,id}', to_jsonb(v_report.id));
            update private.developer_api_operations set response = v_response
              where token_id = v_token.id and key_hash = p_key_hash;
          end if;
        end if;
        v_outcome := 'replayed';
      else
        if v_is_artifact then
          v_artifact.id := gen_random_uuid();
          v_artifact.location_id := v_location_id;
          v_artifact.operation := substring(p_operation from 8);
          v_artifact.draft_type := p_input->>'type';
          v_artifact.evidence_ids := v_evidence;
          v_artifact.created_at := v_now;
          v_record := private.developer_api_artifact_result(v_artifact);
          if v_record is null or (p_input->>'type' = 'review' and
              (p_input->>'visitorText' is distinct from v_record->>'text' or p_input->>'visitorParticipating' is distinct from 'true'))
          then return jsonb_build_object('error', 'INVALID_EVIDENCE'); end if;
          insert into private.developer_api_artifacts values (v_artifact.*);
          v_response := jsonb_build_object('data', v_record);
        elsif p_operation = 'create_proposal' and p_input->>'kind' = 'verify_location_status' then
          insert into private.developer_api_proposals (location_id, kind)
          values (v_location_id, p_input->>'kind') returning * into v_proposal;
          v_response := jsonb_build_object('data', private.developer_api_proposal_result(v_proposal));
        elsif p_operation = 'create_report' and p_input->>'kind' = 'location_status' then
          insert into private.developer_api_location_reports (location_id, status_at_creation, created_at)
          values (v_location_id, v_location->>'status', v_now) returning * into v_report;
          v_response := jsonb_build_object('data', jsonb_build_object(
            'id', v_report.id, 'kind', 'location_status', 'location', v_location,
            'provenance', private.developer_api_provenance('developer_report', v_now)
          ));
        else
          return jsonb_build_object('error', 'INVALID_INPUT');
        end if;
        insert into private.developer_api_operations (token_id, key_hash, operation, request, response)
        values (v_token.id, p_key_hash, p_operation, v_request,
          case when v_is_artifact then jsonb_build_object('id', v_artifact.id) else v_response end);
      end if;
    end if;
  end if;

  insert into private.developer_api_access_log (token_id, operation, location_id, outcome)
  values (v_token.id, p_operation, v_location_id, v_outcome);
  return v_response;
end;
$$;
