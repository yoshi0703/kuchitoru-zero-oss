-- All calls target Stream C's actual SQL API. Only Auth and the delivery
-- destination are seeded directly in this disposable database.
insert into auth.sessions (id, user_id) values
  ('e1000000-0000-4000-8000-000000000005', 'e1000000-0000-4000-8000-000000000001');

create function pg_temp.call_developer(operation text, kind text, key_digit text)
returns jsonb language sql as $$
  select api.internal_developer_api_request_v1(
    repeat('a', 64), operation,
    jsonb_build_object('kind', kind, 'locationId', 'e1000000-0000-4000-8000-000000000002'),
    repeat(key_digit, 64)
  );
$$;

set role service_role;
do $$
begin
  if api.internal_developer_api_admin_v1(
    'e1000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000005', 'create',
    '{"label":"Disposable report fixture","locationIds":["e1000000-0000-4000-8000-000000000002"],
      "scopes":["proposals:write","reports:write"]}', repeat('b', 64), repeat('a', 64)
  ) ->> 'issued' is distinct from 'true' then
    raise exception 'Synthetic token issuance failed';
  end if;
end;
$$;
reset role;

create function pg_temp.force_rollback() returns trigger language plpgsql as $$
begin
  raise exception using errcode = 'ZX001', message = 'Intentional fixture rollback';
end;
$$;
create trigger rehearsal_fail_developer_audit before insert on private.developer_api_access_log
  for each row when (new.operation in ('create_report', 'create_proposal'))
  execute function pg_temp.force_rollback();

do $$
begin
  begin
    perform pg_temp.call_developer('create_report', 'location_status', 'd');
    raise exception 'Report did not roll back after an audit failure';
  exception when sqlstate 'ZX001' then null;
  end;
  begin
    perform pg_temp.call_developer('create_proposal', 'verify_location_status', 'c');
    raise exception 'Proposal did not roll back after an audit failure';
  exception when sqlstate 'ZX001' then null;
  end;
  if exists (select 1 from private.developer_api_operations)
    or exists (select 1 from private.developer_api_proposals)
    or exists (select 1 from private.outbox_events where origin in ('developer_report', 'developer_proposal'))
    or (select count(*) from private.outbox_deliveries) <> 1
  then raise exception 'Developer operation or outbox rows survived the business rollback'; end if;
end;
$$;
drop trigger rehearsal_fail_developer_audit on private.developer_api_access_log;

create trigger rehearsal_fail_developer_capture before insert on private.outbox_events
  for each row when (new.origin in ('developer_report', 'developer_proposal'))
  execute function pg_temp.force_rollback();
do $$
begin
  begin
    perform pg_temp.call_developer('create_report', 'location_status', 'd');
    raise exception 'Report did not roll back after an outbox failure';
  exception when sqlstate 'ZX001' then null;
  end;
  begin
    perform pg_temp.call_developer('create_proposal', 'verify_location_status', 'c');
    raise exception 'Proposal did not roll back after an outbox failure';
  exception when sqlstate 'ZX001' then null;
  end;
  if exists (select 1 from private.developer_api_operations)
    or exists (select 1 from private.developer_api_proposals)
  then raise exception 'Business write survived an outbox failure'; end if;
end;
$$;
drop trigger rehearsal_fail_developer_capture on private.outbox_events;

set role service_role;
do $$
declare
  v_proposal jsonb;
  v_report jsonb;
begin
  v_proposal := pg_temp.call_developer('create_proposal', 'verify_location_status', 'c');
  if v_proposal #>> '{data,status}' is distinct from 'proposed'
    or v_proposal is distinct from pg_temp.call_developer('create_proposal', 'verify_location_status', 'c')
  then raise exception 'Stream C proposal or idempotency contract changed'; end if;
  v_report := pg_temp.call_developer('create_report', 'location_status', 'd');
  if v_report #>> '{data,provenance,source}' is distinct from 'developer_report'
    or v_report #>> '{data,location,id}' is distinct from 'e1000000-0000-4000-8000-000000000002'
    or v_report is distinct from pg_temp.call_developer('create_report', 'location_status', 'd')
    or pg_temp.call_developer('create_proposal', 'verify_location_status', 'd') ->> 'error'
      is distinct from 'IDEMPOTENCY_CONFLICT'
  then raise exception 'Stream C report or idempotency contract changed'; end if;
end;
$$;
reset role;

do $$
begin
  if (select count(*) from private.outbox_events where event_type = 'report.generated') <> 1
    or (select count(*) from private.developer_api_operations where operation = 'create_report') <> 1
    or (
      select count(*) from private.developer_api_operations operation
      join private.outbox_events event on event.resource_id = operation.report_id
      join private.outbox_deliveries delivery on delivery.event_id = event.id
      where operation.operation = 'create_report' and event.event_type = 'report.generated'
        and event.origin = 'developer_report' and delivery.state = 'pending'
    ) <> 1
  then raise exception 'Report replay did not preserve one correctly scoped outbox event'; end if;

  if (select count(*) from private.outbox_events where event_type = 'proposal.created') <> 1
    or (select count(*) from private.developer_api_proposals) <> 1
    or (
      select count(*) from private.developer_api_proposals proposal
      join private.outbox_events event on event.resource_id = proposal.id
      join private.outbox_deliveries delivery on delivery.event_id = event.id
      where event.event_type = 'proposal.created' and event.origin = 'developer_proposal'
        and event.store_id = proposal.location_id and delivery.state = 'pending'
    ) <> 1
    or exists (select 1 from private.outbox_events where event_type like 'action.%')
  then raise exception 'Proposal replay did not preserve one correctly scoped creation event'; end if;
end;
$$;
