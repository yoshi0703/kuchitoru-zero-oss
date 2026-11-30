-- Run the same rollback and replay checks for each of Stream C's real
-- creation paths. Create the positive nested evidence through C's RPC.
set role service_role;
select api.internal_developer_api_operator_evidence_v1(
  'e1000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000005',
  'e1000000-0000-4000-8000-000000000002', 'create', '{"kind":"owned_profile"}', repeat('7', 64), repeat('8', 64)
);
reset role;
create temp table developer_cases (
  position integer primary key, operation text, event_type text, key_hash text,
  request jsonb, resource_id uuid
);
insert into developer_cases values
  (1, 'create_proposal', 'proposal.created', repeat('c', 64), '{"kind":"verify_location_status"}', null),
  (2, 'create_report', 'report.generated', repeat('d', 64), '{"kind":"location_status"}', null),
  (3, 'record_proposal', 'proposal.created', repeat('e', 64), '{}', null),
  (4, 'record_report', 'report.generated', repeat('1', 64), '{}', null);
update developer_cases
set request = request || jsonb_build_object('locationId', 'e1000000-0000-4000-8000-000000000002');
update developer_cases
set request = request || jsonb_build_object(
  'requestHash', key_hash, 'evidenceIds', (select jsonb_agg(id) from private.developer_api_evidence where kind = 'owned_profile')
)
where operation in ('record_proposal', 'record_report');
grant select, update on developer_cases to service_role;

create function pg_temp.force_rollback() returns trigger language plpgsql as $$
begin
  raise exception using errcode = 'ZX001', message = 'Intentional fixture rollback';
end;
$$;

create function pg_temp.assert_developer_rollback() returns void language plpgsql as $$
declare
  sample pg_temp.developer_cases;
begin
  for sample in select * from developer_cases loop
    begin
      perform api.internal_developer_api_request_v1(
        repeat('a', 64), sample.operation, sample.request, sample.key_hash
      );
      raise exception 'Expected the injected failure for %', sample.operation;
    exception when sqlstate 'ZX001' then null;
    end;
  end loop;
  if (select count(*) from private.developer_api_operations) <> 1
    or exists (select 1 from private.developer_api_proposals)
    or exists (select 1 from private.developer_api_artifacts)
    or exists (select 1 from private.developer_api_location_reports)
    or (select count(*) from private.outbox_events) <> 0
    or (select count(*) from private.outbox_deliveries) <> 0
  then raise exception 'Developer business or outbox rows survived rollback'; end if;
end;
$$;

create trigger rehearsal_fail_developer_audit before insert on private.developer_api_access_log
  for each row when (new.operation in ('create_report', 'create_proposal', 'record_report', 'record_proposal'))
  execute function pg_temp.force_rollback();
select pg_temp.assert_developer_rollback();
drop trigger rehearsal_fail_developer_audit on private.developer_api_access_log;

create trigger rehearsal_fail_developer_capture before insert on private.outbox_events
  for each row when (new.origin in ('developer_report', 'developer_proposal'))
  execute function pg_temp.force_rollback();
select pg_temp.assert_developer_rollback();
drop trigger rehearsal_fail_developer_capture on private.outbox_events;

set role service_role;
do $$
declare
  sample pg_temp.developer_cases;
  v_result jsonb;
  v_legacy jsonb;
begin
  for sample in select * from developer_cases order by position loop
    v_result := api.internal_developer_api_request_v1(
      repeat('a', 64), sample.operation, sample.request, sample.key_hash
    );
    if v_result #>> '{data,id}' is null or v_result is distinct from
      api.internal_developer_api_request_v1(repeat('a', 64), sample.operation, sample.request, sample.key_hash)
    then raise exception 'Developer ID or replay changed for %', sample.operation; end if;
    update developer_cases set resource_id = (v_result #>> '{data,id}')::uuid
    where position = sample.position;
  end loop;

  v_legacy := api.internal_developer_api_request_v1(
    repeat('a', 64), 'create_report',
    '{"locationId":"e1000000-0000-4000-8000-000000000002","kind":"location_status"}', repeat('f', 64)
  );
  if v_legacy #>> '{data,id}' is null then
    raise exception 'Legacy replay did not materialize a persistent report ID';
  end if;
end;
$$;
reset role;

-- A persistence-only insertion also must not be mistaken for a new request.
insert into private.developer_api_location_reports (location_id, status_at_creation, created_at)
values ('e1000000-0000-4000-8000-000000000002', 'published', now() - interval '1 day');

do $$
begin
  if (select count(*) from private.outbox_events where event_type = 'report.generated') <> 2
    or (select count(*) from private.outbox_events where event_type = 'proposal.created') <> 2
    or (select count(*) from private.developer_api_location_reports) <> 3
    or (select count(*) from private.developer_api_proposals) <> 1
    or (select count(*) from private.developer_api_artifacts) <> 2
    or exists (select 1 from private.outbox_events where event_type like 'action.%')
  then raise exception 'Replay, backfill, or proposals produced unintended events'; end if;

  if (
    select count(*) from developer_cases sample
    join private.outbox_events event on event.resource_id = sample.resource_id and event.event_type = sample.event_type
    join private.outbox_deliveries delivery on delivery.event_id = event.id
    where event.store_id = 'e1000000-0000-4000-8000-000000000002'
      and delivery.state = 'pending'
      and (event.event_type, event.origin) in (
        ('proposal.created', 'developer_proposal'), ('report.generated', 'developer_report')
      )
  ) <> 4 then raise exception 'Outbox events do not use the returned persistent resource IDs'; end if;
end;
$$;

-- C's authorization to read the survey (and produce an artifact for its API)
-- does not let E share either with a webhook.
do $$
declare
  v_consent private.developer_api_survey_consent;
  v_request jsonb;
  v_report jsonb;
begin
  select * into strict v_consent from private.developer_api_survey_consent where withdrawn_at is null;
  v_request := jsonb_build_object(
    'locationId', v_consent.location_id, 'evidenceIds', jsonb_build_array(v_consent.id), 'requestHash', repeat('6', 64)
  );
  v_report := api.internal_developer_api_request_v1(repeat('a', 64), 'record_report', v_request, repeat('6', 64));
  if v_report #>> '{data,id}' is null or exists (
    select 1 from private.outbox_events where resource_id = (v_report #>> '{data,id}')::uuid
  ) then raise exception 'A feedback-derived report became deliverable'; end if;

  v_report := api.internal_developer_api_request_v1(repeat('a', 64), 'record_proposal', v_request, repeat('5', 64));
  if v_report #>> '{data,id}' is null or exists (
    select 1 from private.outbox_events where resource_id = (v_report #>> '{data,id}')::uuid
  ) then raise exception 'A feedback-derived proposal became deliverable'; end if;

  if not api.internal_withdraw_developer_survey_v1(v_consent.withdrawal_hash) then
    raise exception 'Synthetic withdrawal failed';
  end if;
  if api.internal_developer_api_request_v1(repeat('a', 64), 'record_report', v_request, repeat('6', 64))
      ->> 'error' is distinct from 'INVALID_EVIDENCE'
    or (select count(*) from private.outbox_deliveries) <> 4
  then raise exception 'Withdrawal did not preserve the no-delivery boundary'; end if;
end;
$$;
