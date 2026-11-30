-- Reproduce outstanding work from the previously published candidate.
insert into private.outbox_destinations (id, store_id, url)
values ('e3000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000002',
  'https://old-receiver.example.com/hooks/outbox');
insert into private.outbox_events (id, store_id, event_type, origin, resource_id)
values
  ('e3000000-0000-4000-8000-000000000002', 'e1000000-0000-4000-8000-000000000002',
    'feedback.received', 'public_interview', 'e3000000-0000-4000-8000-000000000011'),
  ('e3000000-0000-4000-8000-000000000003', 'e1000000-0000-4000-8000-000000000002',
    'report.generated', 'developer_report', 'e3000000-0000-4000-8000-000000000012');
insert into private.outbox_deliveries (id, event_id, destination_id)
values ('e3000000-0000-4000-8000-000000000004', 'e3000000-0000-4000-8000-000000000002',
  'e3000000-0000-4000-8000-000000000001');
insert into private.outbox_deliveries (id, event_id, destination_id, state, attempt_count, lease_token, lease_until)
values ('e3000000-0000-4000-8000-000000000005', 'e3000000-0000-4000-8000-000000000003',
  'e3000000-0000-4000-8000-000000000001', 'in_progress', 1, 'e3000000-0000-4000-8000-000000000006',
  now() + interval '1 minute');
insert into private.outbox_attempts (delivery_id, attempt_number, started_at)
values ('e3000000-0000-4000-8000-000000000005', 1, clock_timestamp());
