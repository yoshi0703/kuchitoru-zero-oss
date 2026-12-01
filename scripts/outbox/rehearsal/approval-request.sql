-- Rehearse the explicit human operation on an already persisted Stream C
-- proposal. Creation has already been delivered as its own event.
do $$
declare
  v_member uuid := 'e1000000-0000-4000-8000-000000000001';
  v_store uuid := 'e1000000-0000-4000-8000-000000000002';
  v_destination uuid := 'e1000000-0000-4000-8000-000000000003';
  v_session uuid := 'e1000000-0000-4000-8000-000000000005';
  v_proposal uuid;
  v_response jsonb;
begin
  select resource_id into strict v_proposal from private.outbox_events where store_id = v_store
    and event_type = 'proposal.created' and source_operation = 'record_proposal';
  if exists (select 1 from private.outbox_events where event_type = 'action.approval_requested') then
    raise exception 'An existing proposal implicitly queued an approval notice';
  end if;
  v_response := api.internal_developer_api_approval_request_v1(
    v_member, v_session, v_store, v_proposal, v_destination, true
  );
  if v_response #>> '{data,requestedAt}' is null or v_response is distinct from
    api.internal_developer_api_approval_request_v1(v_member, v_session, v_store, v_proposal, v_destination, true)
  then raise exception 'Request did not persist or replay as expected'; end if;
  if (select count(*) from private.outbox_deliveries delivery
      join private.outbox_events event on event.id = delivery.event_id
      where event.event_type = 'action.approval_requested' and event.resource_id = v_proposal
        and delivery.destination_id = v_destination) <> 1
  then raise exception 'Expected exactly one approval notice to the selected receiver'; end if;
end;
$$;
