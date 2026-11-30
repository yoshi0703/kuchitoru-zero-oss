-- Only explicit consent creates a first-party feedback event.
drop trigger outbox_feedback_received on api.interview_sessions;

-- The provisional trigger assigned a separate ledger UUID. C now returns the
-- persistent report UUID. Keep earlier ledger rows and delivery history intact.
drop trigger outbox_developer_report_generated on private.developer_api_operations;

create or replace function private.outbox_capture_developer_event() returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_store_id uuid;
  v_resource_id uuid;
  v_event_type text;
  v_origin text;
begin
  case tg_relid
    when 'private.developer_api_survey_consent'::regclass then
      v_store_id := new.location_id;
      v_resource_id := new.id;
      v_event_type := 'feedback.received';
      v_origin := 'public_interview';
    when 'private.developer_api_artifacts'::regclass then
      v_store_id := new.location_id;
      v_resource_id := new.id;
      if new.operation = 'report' then
        v_event_type := 'report.generated';
        v_origin := 'developer_report';
      else
        v_event_type := 'proposal.created';
        v_origin := 'developer_proposal';
      end if;
    when 'private.developer_api_proposals'::regclass then
      v_store_id := new.location_id;
      v_resource_id := new.id;
      v_event_type := 'proposal.created';
      v_origin := 'developer_proposal';
    when 'private.developer_api_operations'::regclass then
      -- Only a new operation inserts a ledger row. Legacy replay may insert a
      -- location report to give the old snapshot an ID, then updates its ledger.
      select report.location_id, report.id into strict v_store_id, v_resource_id
      from private.developer_api_location_reports report
      where report.id = (new.response #>> '{data,id}')::uuid
        and report.location_id = (new.response #>> '{data,location,id}')::uuid;
      v_event_type := 'report.generated';
      v_origin := 'developer_report';
    else
      raise exception 'Unknown Developer API outbox producer';
  end case;

  with event as (
    insert into private.outbox_events (store_id, event_type, origin, resource_id)
      values (v_store_id, v_event_type, v_origin, v_resource_id)
      returning id
  )
  insert into private.outbox_deliveries (event_id, destination_id)
    select event.id, destination.id from event
    join private.outbox_destinations destination
      on destination.store_id = v_store_id and destination.disabled_at is null;

  return new;
end;
$$;

create trigger outbox_consented_feedback_received
  after insert on private.developer_api_survey_consent
  for each row execute function private.outbox_capture_developer_event();

create trigger outbox_developer_artifact_created
  after insert on private.developer_api_artifacts
  for each row when (new.operation in ('report', 'proposal'))
  execute function private.outbox_capture_developer_event();

create trigger outbox_developer_report_generated
  after insert on private.developer_api_operations
  for each row when (new.operation = 'create_report')
  execute function private.outbox_capture_developer_event();

-- Only an insert or a real state transition can signal a pending approval.
drop trigger outbox_workspace_action on private.zero_meo_change_requests;
create trigger outbox_workspace_action
  after insert on private.zero_meo_change_requests
  for each row execute function private.outbox_capture_event();
create trigger outbox_workspace_action_transition
  after update of status on private.zero_meo_change_requests
  for each row when (old.status is distinct from new.status)
  execute function private.outbox_capture_event();
