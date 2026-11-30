-- A newly completed and explicitly shared first-party run queues one notice.
alter table private.outbox_events
  drop constraint outbox_events_source_operation_check,
  add constraint outbox_events_source_operation_check check (source_operation in (
    'create_report', 'record_report', 'create_proposal', 'record_proposal',
    'qr_feedback_consent', 'request_proposal_approval', 'complete_local_audit'
  )),
  drop constraint outbox_events_type_origin_check,
  add constraint outbox_events_type_origin_check check (
    case event_type
      when 'feedback.received' then origin = 'public_interview'
      when 'ranking.updated' then origin = 'manual_rank'
      when 'audit.completed' then origin in ('manual_health_audit', 'local_first_party_audit')
      when 'report.generated' then origin in ('report_export', 'developer_report')
      when 'proposal.created' then origin = 'developer_proposal'
      when 'action.approval_requested' then origin in ('workspace_change_request', 'developer_proposal_review')
      when 'action.completed' then origin in ('workspace_change_request', 'workspace_publication_record')
      when 'action.failed' then origin in ('workspace_change_request', 'workspace_publication_record')
      else false
    end
  );

-- A read-only audit recipient needs no report, proposal or QR scope.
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
    or private.outbox_token_has_scope(p_recipient_token_id, p_store_id, 'audit:read')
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

create function private.outbox_local_audit_run_is_authorized(
  p_run private.meo_local_audit_runs, p_destination uuid
) returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from api.stores store
    join private.meo_local_audit_first_party evidence on evidence.store_id = store.id
    join auth.users actor on actor.id = store.owner_id
    join private.outbox_destinations destination on destination.store_id = store.id
    where store.id = p_run.store_id and store.status = 'published' and store.archived_at is null
      and store.updated_at = p_run.settings_version and evidence.revision = p_run.evidence_revision
      and actor.id = p_run.actor_id and actor.id = evidence.attested_by
      and actor.is_anonymous is false and actor.email_confirmed_at is not null
      and (actor.banned_until is null or actor.banned_until <= statement_timestamp())
      and p_run.notification_requested and destination.id = p_run.destination_id
      and destination.id = p_destination and destination.disabled_at is null
      and private.outbox_token_has_scope(destination.recipient_token_id, store.id, 'audit:read')
  );
$$;

create function private.outbox_capture_local_audit_run()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_event uuid;
begin
  if not private.outbox_local_audit_run_is_authorized(new, new.destination_id) then
    raise exception using errcode = 'P0001', message = 'AUDIT_WEBHOOK_DESTINATION_UNAVAILABLE';
  end if;
  insert into private.outbox_events (store_id, event_type, origin, resource_id, occurred_at, source_operation)
  values (new.store_id, 'audit.completed', 'local_first_party_audit', new.id,
    new.completed_at, 'complete_local_audit')
  returning id into v_event;
  insert into private.outbox_deliveries (event_id, destination_id) values (v_event, new.destination_id);
  return new;
end;
$$;

create trigger outbox_capture_local_audit_run after insert on private.meo_local_audit_runs
  for each row when (new.destination_id is not null)
  execute function private.outbox_capture_local_audit_run();

revoke all on function private.outbox_local_audit_run_is_authorized(private.meo_local_audit_runs, uuid),
  private.outbox_capture_local_audit_run() from public, anon, authenticated, service_role;

-- Keep the existing approval, QR and artifact checks.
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
        when event.source_operation = 'complete_local_audit'
          and event.event_type = 'audit.completed' and event.origin = 'local_first_party_audit' then exists (
          select 1 from private.meo_local_audit_runs run
          where run.id = event.resource_id and run.store_id = event.store_id
            and run.completed_at = event.occurred_at
            and private.outbox_local_audit_run_is_authorized(run, destination.id)
        )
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
