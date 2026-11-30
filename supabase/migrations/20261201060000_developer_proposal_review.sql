-- Decisions on scoped C proposals are internal. One immutable decision row
-- serves as both the terminal state and the audit record.
create table private.developer_api_proposal_decisions (
  proposal_id uuid primary key references private.developer_api_artifacts(id) on delete cascade,
  decision text not null check (decision in ('approved', 'rejected')),
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz not null default clock_timestamp()
);

alter table private.developer_api_proposal_decisions enable row level security;
revoke all on private.developer_api_proposal_decisions from public, anon, authenticated, service_role;

create function private.developer_api_proposal_evidence(p_location uuid, p_ids uuid[])
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_agg(jsonb_build_object(
    'id', source.id, 'kind', source.kind, 'observedAt', source.observed_at,
    'facts', jsonb_strip_nulls(case source.kind
      when 'qr_survey' then jsonb_build_object('rating', source.content->'rating', 'text', source.content->'text')
      when 'manual_first_party' then jsonb_build_object('keyword', source.content->'keyword',
        'rank', source.content->'rank', 'sourceUrl', source.content->'sourceUrl')
      else jsonb_build_object('metric', source.content->'metric', 'state', source.content->'state',
        'sourceUrl', source.content->'sourceUrl')
    end)
  ) order by refs.ordinal)
  from unnest(p_ids) with ordinality refs(id, ordinal)
  join private.developer_api_sources(p_location) source on source.id = refs.id
  where source.kind <> 'qr_survey' or source.content ? 'rating'
    or nullif(btrim(source.content->>'text'), '') is not null
  having count(*) = cardinality(p_ids);
$$;

revoke all on function private.developer_api_proposal_evidence(uuid, uuid[])
  from public, anon, authenticated, service_role;

create or replace function private.developer_api_artifact_result(p_artifact private.developer_api_artifacts)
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
  v_decision text;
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
  if p_artifact.operation = 'proposal' then
    if private.developer_api_proposal_evidence(p_artifact.location_id, p_artifact.evidence_ids) is null then
      return null;
    end if;
    select decision into v_decision from private.developer_api_proposal_decisions
      where proposal_id = p_artifact.id;
  end if;
  return v_result || jsonb_build_object(
    'status', case when p_artifact.operation = 'proposal' then coalesce(v_decision, 'proposed') else 'recorded' end,
    'title', case when p_artifact.operation = 'proposal' then 'Review first-party evidence' else 'First-party location report' end,
    'summary', format(
      '%s dated source records. %s consented survey responses (average rating %s). %s of %s site or profile checks recorded as missing. %s of %s manual observations have a measured rank.',
      v_count, v_feedback, coalesce(v_average::text, 'unknown'), v_missing, v_checked, v_measured, v_manual));
end;
$$;

create function api.internal_developer_api_proposal_review_v1(
  p_member_id uuid, p_session_id uuid, p_location uuid,
  p_after uuid, p_proposal_id uuid, p_decision text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := statement_timestamp();
  v_artifact private.developer_api_artifacts%rowtype;
  v_record jsonb;
  v_page jsonb;
  v_next uuid;
begin
  perform 1 from auth.sessions session join auth.users member on member.id = session.user_id
  where session.id = p_session_id and member.id = p_member_id and member.is_anonymous is false
    and (session.not_after is null or session.not_after > v_now)
    and (member.banned_until is null or member.banned_until <= v_now)
  for share of session, member;
  if not found then return jsonb_build_object('error', 'UNAUTHORIZED'); end if;

  -- Hold the registered site, ownership, and current memberships used by the
  -- shared authorization check while returning evidence or recording a decision.
  perform 1 from api.stores where id = p_location and archived_at is null for share;
  perform 1 from private.zero_meo_store_workspaces where store_id = p_location for share;
  perform 1 from private.zero_meo_store_members
    where store_id = p_location and user_id = p_member_id for share;
  perform 1 from private.zero_meo_organization_members member
  join private.zero_meo_store_workspaces workspace on workspace.organization_id = member.organization_id
  where workspace.store_id = p_location and member.user_id = p_member_id for share of member;
  if not exists (
    select 1 from jsonb_array_elements(api.internal_zero_meo_accessible_stores(p_member_id)) store
    where store->>'id' = p_location::text and store->>'access_role' in ('owner', 'admin')
  ) then return jsonb_build_object('error', 'FORBIDDEN'); end if;

  if p_proposal_id is null and p_decision is null then
    with page as materialized (
      select artifact.id, projection.record || jsonb_build_object('evidence', projection.evidence) as record
      from private.developer_api_artifacts artifact
      cross join lateral (
        select private.developer_api_artifact_result(artifact) as record,
          private.developer_api_proposal_evidence(artifact.location_id, artifact.evidence_ids) as evidence
      ) projection
      where artifact.location_id = p_location and artifact.operation = 'proposal'
        and (p_after is null or artifact.id > p_after)
        and projection.record is not null and projection.evidence is not null
      order by artifact.id limit 26
    ), numbered as (
      select id, record, row_number() over (order by id) as position from page
    )
    select coalesce(jsonb_agg(record order by id) filter (where position <= 25), '[]'),
      (array_agg(id) filter (where position = 25 and (select count(*) from page) = 26))[1]
    into v_page, v_next from numbered;
    return jsonb_build_object('data', jsonb_build_object('items', v_page, 'nextCursor', v_next));
  end if;

  if p_proposal_id is null or p_after is not null or p_decision is null
     or p_decision not in ('approved', 'rejected') then
    return jsonb_build_object('error', 'INVALID_INPUT');
  end if;
  select * into v_artifact from private.developer_api_artifacts
  where id = p_proposal_id and location_id = p_location and operation = 'proposal';
  if not found then return jsonb_build_object('error', 'NOT_FOUND'); end if;

  -- Session rows precede their consent children so a purge or edit cannot
  -- invalidate evidence between the final eligibility read and the decision.
  perform 1 from api.interview_sessions session
  join private.developer_api_survey_consent consent on consent.session_id = session.id
  where consent.location_id = p_location and consent.id = any(v_artifact.evidence_ids)
  order by session.id for share of session;
  perform private.developer_api_lock_sources(p_location, v_artifact.evidence_ids);
  v_record := private.developer_api_artifact_result(v_artifact);
  if v_record is null then return jsonb_build_object('error', 'NOT_FOUND'); end if;

  -- The unique key serializes opposing decisions and rejects every replay.
  insert into private.developer_api_proposal_decisions (proposal_id, decision, decided_by)
  values (p_proposal_id, p_decision, p_member_id) on conflict (proposal_id) do nothing;
  if not found then return jsonb_build_object('error', 'PROPOSAL_ALREADY_DECIDED'); end if;
  return jsonb_build_object('data', jsonb_build_object('id', p_proposal_id, 'status', p_decision));
end;
$$;

revoke all on function api.internal_developer_api_proposal_review_v1(uuid, uuid, uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function api.internal_developer_api_proposal_review_v1(uuid, uuid, uuid, uuid, uuid, text)
  to service_role;
