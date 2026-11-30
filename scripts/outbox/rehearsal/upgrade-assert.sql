do $$
begin
  if (select count(*) from private.outbox_deliveries where state = 'cancelled') <> 2
    or (select count(*) from private.outbox_events) <> 2
    or (select outcome from private.outbox_attempts) is distinct from 'authorization_denied'
    or not exists (select 1 from private.outbox_destinations where disabled_at is not null)
    or has_function_privilege('service_role', 'api.internal_outbox_claim()', 'EXECUTE')
    or api.internal_outbox_claim_v2() is not null
    or api.internal_outbox_authorize_delivery(
      'e3000000-0000-4000-8000-000000000005', 'e3000000-0000-4000-8000-000000000006',
      'https://old-receiver.example.com/hooks/outbox'
    )
  then raise exception 'Upgrade did not quarantine previous and leased deliveries'; end if;
end;
$$;

-- Clear only the simulated historical rows in this disposable fixture.
delete from private.outbox_events where id in (
  'e3000000-0000-4000-8000-000000000002', 'e3000000-0000-4000-8000-000000000003'
);
delete from private.outbox_destinations where id = 'e3000000-0000-4000-8000-000000000001';
