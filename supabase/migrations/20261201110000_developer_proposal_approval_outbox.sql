-- An explicit request is distinct from both proposal creation and its decision.
create table private.developer_api_proposal_approval_requests (
  proposal_id uuid primary key references private.developer_api_artifacts(id) on delete cascade,
  destination_id uuid references private.outbox_destinations(id) on delete set null,
  requested_by uuid references auth.users(id) on delete set null,
  requested_at timestamptz not null default clock_timestamp()
);
alter table private.developer_api_proposal_approval_requests enable row level security;
revoke all on private.developer_api_proposal_approval_requests from public, anon, authenticated, service_role;
create index developer_api_proposal_approval_destination_idx
  on private.developer_api_proposal_approval_requests (destination_id) where destination_id is not null;
create index developer_api_proposal_approval_requester_idx
  on private.developer_api_proposal_approval_requests (requested_by) where requested_by is not null;

alter table private.outbox_events
  drop constraint outbox_events_source_operation_check,
  add constraint outbox_events_source_operation_check check (source_operation in (
    'create_report', 'record_report', 'create_proposal', 'record_proposal',
    'qr_feedback_consent', 'request_proposal_approval'
  )),
  drop constraint outbox_events_type_origin_check,
  add constraint outbox_events_type_origin_check check (
    case event_type
      when 'feedback.received' then origin = 'public_interview'
      when 'ranking.updated' then origin = 'manual_rank'
      when 'audit.completed' then origin = 'manual_health_audit'
      when 'report.generated' then origin in ('report_export', 'developer_report')
      when 'proposal.created' then origin = 'developer_proposal'
      when 'action.approval_requested' then origin in ('workspace_change_request', 'developer_proposal_review')
      when 'action.completed' then origin in ('workspace_change_request', 'workspace_publication_record')
      when 'action.failed' then origin in ('workspace_change_request', 'workspace_publication_record')
      else false
    end
  );

-- A read-only proposal recipient can receive an explicitly requested notice
-- without gaining permission for existing artifact or QR feedback delivery.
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
    or private.outbox_token_has_scope(p_recipient_token_id, p_store_id, 'proposals:read')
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

create function private.outbox_approval_requester_has_access(p_member uuid, p_store uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from auth.users member
    where member.id = p_member and member.is_anonymous is false and member.email_confirmed_at is not null
      and (member.banned_until is null or member.banned_until <= statement_timestamp())
      and exists (
        select 1 from jsonb_array_elements(api.internal_zero_meo_accessible_stores(member.id)) store
        where store->>'id' = p_store::text and store->>'access_role' in ('owner', 'admin')
      )
  );
$$;

create function private.outbox_proposal_accepts_approval_request(p_artifact private.developer_api_artifacts)
returns boolean language sql stable set search_path = '' as $$
  select p_artifact.operation = 'proposal' and private.outbox_artifact_has_local_evidence(p_artifact)
    and not exists (
      select 1 from private.developer_api_proposal_decisions decision where decision.proposal_id = p_artifact.id
    );
$$;

-- A decision and an approval request both lock the proposal before inserting
-- their child row. A decision can go ahead without a prior notification.
create function private.lock_developer_proposal_before_decision()
returns trigger language plpgsql set search_path = ''
as $$
begin
  perform 1 from private.developer_api_artifacts where id = new.proposal_id for update;
  return new;
end;
$$;
create trigger lock_developer_proposal_before_decision
  before insert on private.developer_api_proposal_decisions
  for each row execute function private.lock_developer_proposal_before_decision();

create function api.internal_developer_api_approval_request_v1(
  p_member_id uuid, p_session_id uuid, p_location uuid, p_proposal_id uuid,
  p_destination_id uuid, p_confirmed boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_artifact private.developer_api_artifacts;
  v_request private.developer_api_proposal_approval_requests;
  v_event_id uuid;
begin
  if not exists (
    select 1 from auth.sessions session
    where session.id = p_session_id and session.user_id = p_member_id
      and (session.not_after is null or session.not_after > statement_timestamp())
  ) then return jsonb_build_object('error', 'UNAUTHORIZED'); end if;
  if not private.outbox_approval_requester_has_access(p_member_id, p_location) then
    return jsonb_build_object('error', 'FORBIDDEN');
  end if;
  if p_destination_id is null and p_confirmed is distinct from false
    or p_destination_id is not null and p_confirmed is distinct from true then
    return jsonb_build_object('error', 'INVALID_INPUT');
  end if;

  if p_destination_id is not null then
    perform 1 from private.developer_api_artifacts
    where id = p_proposal_id and location_id = p_location and operation = 'proposal' for update;
    if not private.outbox_approval_requester_has_access(p_member_id, p_location) then
      return jsonb_build_object('error', 'FORBIDDEN');
    end if;
  end if;
  select * into v_artifact from private.developer_api_artifacts
  where id = p_proposal_id and location_id = p_location and operation = 'proposal';

  if not found then return jsonb_build_object('error', 'NOT_FOUND'); end if;
  select * into v_request from private.developer_api_proposal_approval_requests where proposal_id = v_artifact.id;
  if found then
    if p_destination_id is not null and p_destination_id is distinct from v_request.destination_id then
      return jsonb_build_object('error', 'IDEMPOTENCY_CONFLICT');
    end if;
    return jsonb_build_object('data', jsonb_build_object('requestedAt', v_request.requested_at, 'destinations', '[]'::jsonb));
  end if;
  if not private.outbox_proposal_accepts_approval_request(v_artifact) then
    return jsonb_build_object('error', 'INVALID_EVIDENCE');
  end if;

  if p_destination_id is null then
    return jsonb_build_object('data', jsonb_build_object('requestedAt', null, 'destinations', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', candidate.id, 'host', substring(candidate.url from '^https://([^/]+)/')
      ) order by candidate.id), '[]'::jsonb)
      from private.outbox_destinations candidate
      where candidate.store_id = p_location and candidate.disabled_at is null
        and private.outbox_token_has_scope(candidate.recipient_token_id, p_location, 'proposals:read')
    )));
  end if;

  if not exists (
    select 1 from private.outbox_destinations destination
    where destination.id = p_destination_id and destination.store_id = p_location and destination.disabled_at is null
      and private.outbox_token_has_scope(destination.recipient_token_id, p_location, 'proposals:read')
  ) then return jsonb_build_object('error', 'FORBIDDEN'); end if;

  insert into private.developer_api_proposal_approval_requests (proposal_id, destination_id, requested_by)
    values (v_artifact.id, p_destination_id, p_member_id) returning * into v_request;
  insert into private.outbox_events (store_id, event_type, origin, resource_id, occurred_at, source_operation)
    values (p_location, 'action.approval_requested', 'developer_proposal_review', v_artifact.id,
      v_request.requested_at, 'request_proposal_approval') returning id into v_event_id;
  insert into private.outbox_deliveries (event_id, destination_id) values (v_event_id, p_destination_id);

  return jsonb_build_object('data', jsonb_build_object('requestedAt', v_request.requested_at, 'destinations', '[]'::jsonb));
end;
$$;

-- Keep the existing QR and artifact dispatch checks. Approval requests carry
-- a human requester and one explicitly selected destination.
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
      and case
        when event.source_operation = 'request_proposal_approval'
          and event.event_type = 'action.approval_requested' and event.origin = 'developer_proposal_review' then exists (
          select 1 from private.developer_api_proposal_approval_requests request
          join private.developer_api_artifacts artifact on artifact.id = request.proposal_id
          where artifact.id = event.resource_id and artifact.location_id = event.store_id
            and request.destination_id = destination.id
            and private.outbox_proposal_accepts_approval_request(artifact)
            and private.outbox_approval_requester_has_access(request.requested_by, event.store_id)
            and private.outbox_token_has_scope(destination.recipient_token_id, event.store_id, 'proposals:read')
        )
        when event.source_operation = 'qr_feedback_consent'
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

revoke all on function private.outbox_approval_requester_has_access(uuid, uuid),
  private.outbox_proposal_accepts_approval_request(private.developer_api_artifacts),
  private.lock_developer_proposal_before_decision(),
  api.internal_developer_api_approval_request_v1(uuid, uuid, uuid, uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function api.internal_developer_api_approval_request_v1(uuid, uuid, uuid, uuid, uuid, boolean)
  to service_role;
