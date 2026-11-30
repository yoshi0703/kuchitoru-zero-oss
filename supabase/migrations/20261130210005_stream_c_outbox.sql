-- The Developer API stores new report snapshots in its idempotency ledger.
-- Give each new report an opaque resource UUID without changing its API response.
alter table private.developer_api_operations
  add column report_id uuid check (report_id is null or operation = 'create_report');

create unique index developer_api_operations_report_id_idx
  on private.developer_api_operations (report_id) where report_id is not null;

alter table private.outbox_events
  drop constraint outbox_events_check,
  add constraint outbox_events_type_origin_check check (
    (event_type, origin) in (
      ('feedback.received', 'public_interview'),
      ('ranking.updated', 'manual_rank'),
      ('audit.completed', 'manual_health_audit'),
      ('report.generated', 'report_export'),
      ('report.generated', 'developer_report'),
      ('proposal.created', 'developer_proposal'),
      ('action.approval_requested', 'workspace_change_request'),
      ('action.completed', 'workspace_change_request'),
      ('action.failed', 'workspace_change_request'),
      ('action.completed', 'workspace_publication_record'),
      ('action.failed', 'workspace_publication_record')
    )
  );

create function private.outbox_capture_developer_event() returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_store_id uuid;
  v_resource_id uuid;
  v_event_type text;
  v_origin text;
begin
  if tg_relid = 'private.developer_api_proposals'::regclass then
    v_store_id := new.location_id;
    v_resource_id := new.id;
    v_event_type := 'proposal.created';
    v_origin := 'developer_proposal';
  else
    -- This is the snapshot produced by the authorized RPC, not the client request.
    if new.response #>> '{data,kind}' is distinct from 'location_status'
      or new.response #>> '{data,provenance,source}' is distinct from 'developer_report'
    then
      raise exception 'Invalid developer report snapshot';
    end if;
    v_store_id := (new.response #>> '{data,location,id}')::uuid;
    new.report_id := gen_random_uuid();
    v_resource_id := new.report_id;
    v_event_type := 'report.generated';
    v_origin := 'developer_report';
  end if;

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

revoke all on function private.outbox_capture_developer_event()
  from public, anon, authenticated, service_role;

create trigger outbox_developer_report_generated
  before insert on private.developer_api_operations
  for each row when (new.operation = 'create_report')
  execute function private.outbox_capture_developer_event();

create trigger outbox_developer_proposal_created
  after insert on private.developer_api_proposals
  for each row execute function private.outbox_capture_developer_event();
