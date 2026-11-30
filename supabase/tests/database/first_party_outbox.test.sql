begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;
select no_plan();

select ok(
  not has_function_privilege('anon', 'api.internal_outbox_claim_v2()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'api.internal_outbox_register_destination(uuid,text,uuid)', 'EXECUTE')
  and not has_table_privilege('authenticated', 'private.outbox_events', 'SELECT')
  and has_function_privilege('service_role', 'api.internal_outbox_claim_v2()', 'EXECUTE')
  and not has_function_privilege('service_role', 'api.internal_outbox_claim()', 'EXECUTE'),
  'outbox operations are restricted to server roles'
);

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
) values (
  '00000000-0000-0000-0000-000000000000', 'e0000000-0000-4000-8000-000000000001',
  'authenticated', 'authenticated', 'outbox-owner@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
);

insert into api.stores (id, owner_id, public_slug, name) values
  ('e0000000-0000-4000-8000-000000000002', 'e0000000-0000-4000-8000-000000000001',
   'synthetic-outbox-test', 'Synthetic outbox fixture');

insert into api.interview_sessions (id, store_id)
  values ('e0000000-0000-4000-8000-000000000003', 'e0000000-0000-4000-8000-000000000002');
insert into private.interview_session_secrets (session_id, store_id, session_token_hash, expires_at)
  values ('e0000000-0000-4000-8000-000000000003', 'e0000000-0000-4000-8000-000000000002',
    repeat('a', 64), now() + interval '10 minutes');

insert into auth.sessions (id, user_id)
values ('e0000000-0000-4000-8000-000000000010', 'e0000000-0000-4000-8000-000000000001');
do $$
begin
  if api.internal_developer_api_admin_v1(
    'e0000000-0000-4000-8000-000000000001', 'e0000000-0000-4000-8000-000000000010', 'create',
    '{"label":"Synthetic recipient","locationIds":["e0000000-0000-4000-8000-000000000002"],
      "scopes":["reports:write"]}', repeat('9', 64), repeat('8', 64)
  ) ->> 'issued' is distinct from 'true' then raise exception 'Synthetic token issuance failed'; end if;
end;
$$;

-- SQL exercises authorization; none of these addresses is contacted.
create temporary table outbox_fixture (destination_id uuid not null);
insert into outbox_fixture select api.internal_outbox_register_destination(
  'e0000000-0000-4000-8000-000000000002', 'https://receiver.example.com/hooks/outbox',
  (select id from private.developer_api_tokens where token_hash = repeat('8', 64))
);
select is(api.internal_outbox_register_destination(
  'e0000000-0000-4000-8000-000000000002', 'https://receiver.example.com/hooks/outbox',
  (select id from private.developer_api_tokens where token_hash = repeat('8', 64))
), (select destination_id from outbox_fixture), 'registering the same authorized binding preserves the destination');

create function pg_temp.submit_outbox_report(key_digit text default 'd') returns jsonb language sql as $$
  select api.internal_developer_api_request_v1(
    repeat('8', 64), 'create_report',
    '{"kind":"location_status","locationId":"e0000000-0000-4000-8000-000000000002"}', repeat(key_digit, 64)
  )
$$;

select throws_ok($test$
  do $body$
  begin
    perform pg_temp.submit_outbox_report();
    if not exists (
      select 1 from private.outbox_deliveries
      where destination_id = (select destination_id from outbox_fixture)
    ) then raise exception 'expected a delivery in the business transaction'; end if;
    raise exception using errcode = 'ZX001', message = 'synthetic business rollback';
  end;
  $body$;
$test$, 'ZX001', 'synthetic business rollback',
  'the normal first-party report RPC enqueues before its transaction commits');

select is((select count(*) from private.outbox_events
  where store_id = 'e0000000-0000-4000-8000-000000000002'
    and event_type = 'report.generated'), 0::bigint,
  'rolling back the business transaction also rolls back the event');
select is((select count(*) from private.outbox_deliveries
  where destination_id = (select destination_id from outbox_fixture)), 0::bigint,
  'rolling back the business transaction also rolls back the delivery');

create function pg_temp.fail_outbox_capture() returns trigger language plpgsql as $$
begin
  raise exception 'synthetic outbox write failure';
end;
$$;
create trigger test_fail_outbox_capture before insert on private.outbox_events
  for each row execute function pg_temp.fail_outbox_capture();

select throws_ok('select pg_temp.submit_outbox_report()', 'P0001', 'synthetic outbox write failure',
  'an outbox insert failure aborts the normal first-party report RPC');
select is((select count(*) from private.developer_api_location_reports), 0::bigint,
  'the report row did not survive the outbox failure');
select is((select count(*) from private.developer_api_operations), 0::bigint,
  'the report idempotency record did not survive the outbox failure');
drop trigger test_fail_outbox_capture on private.outbox_events;

create temporary table outbox_saved_event (id uuid not null);
select lives_ok('select pg_temp.submit_outbox_report()', 'the first-party report succeeds when capture succeeds');
insert into outbox_saved_event select id from private.outbox_events
  where store_id = 'e0000000-0000-4000-8000-000000000002'
    and event_type = 'report.generated';
select is(pg_temp.submit_outbox_report(), (select response from private.developer_api_operations
  where operation = 'create_report'),
  'business replay returns the original result');
select is((select id from private.outbox_events where store_id = 'e0000000-0000-4000-8000-000000000002'
    and event_type = 'report.generated'),
  (select id from outbox_saved_event), 'business replay preserves the event UUID');

create temporary table outbox_claims (number integer primary key, payload jsonb);
insert into outbox_claims values (1, api.internal_outbox_claim_v2());
select is((select payload #>> '{event,origin}' from outbox_claims where number = 1),
  'developer_report', 'event origin is fixed by the producer');
select is((select array_agg(field order by field) from outbox_claims
  cross join lateral jsonb_object_keys(payload -> 'event') as fields(field) where number = 1),
  array['id', 'occurredAt', 'origin', 'resourceId', 'storeId', 'type', 'version'],
  'only the allowlisted envelope fields leave the queue');
select ok(api.internal_outbox_claim_v2() is null, 'a leased delivery cannot be claimed again');

-- First simulate losing the worker before settlement, then run the remaining
-- retries without sleeping. The test advances only the due time, never the counter.
update private.outbox_deliveries set lease_until = clock_timestamp() - interval '1 second'
  where destination_id = (select destination_id from outbox_fixture);
select is(api.internal_outbox_claim_v2(), '{"skipped":true}'::jsonb, 'an expired attempt is recovered');
select is((select a.outcome from private.outbox_attempts a join private.outbox_deliveries d
  on d.id = a.delivery_id where d.destination_id = (select destination_id from outbox_fixture)),
  'lease_expired', 'lease expiry is persisted in attempt history');

create temporary table outbox_backoff (number integer primary key, delay interval);

insert into outbox_backoff
  select a.attempt_number, d.next_attempt_at - a.finished_at
  from private.outbox_deliveries d join private.outbox_attempts a on a.delivery_id = d.id
  where d.destination_id = (select destination_id from outbox_fixture);

do $$
declare
  v_claim jsonb;
begin
  for attempt in 2..7 loop
    update private.outbox_deliveries set next_attempt_at = clock_timestamp()
      where destination_id = (select destination_id from outbox_fixture);
    v_claim := api.internal_outbox_claim_v2();
    insert into outbox_claims values (attempt, v_claim);
    if api.internal_outbox_settle(
      (v_claim ->> 'deliveryId')::uuid,
      (select (payload ->> 'leaseToken')::uuid from outbox_claims where number = 1),
      'http', 204
    ) then raise exception 'stale token settled a later attempt'; end if;
    if not api.internal_outbox_settle(
      (v_claim ->> 'deliveryId')::uuid, (v_claim ->> 'leaseToken')::uuid, 'http', 503
    ) then raise exception 'fresh token failed to settle'; end if;
    insert into outbox_backoff
      select a.attempt_number, d.next_attempt_at - a.finished_at
      from private.outbox_deliveries d join private.outbox_attempts a on a.delivery_id = d.id
      where d.id = (v_claim ->> 'deliveryId')::uuid and a.attempt_number = attempt
        and d.state = 'pending';
  end loop;
end;
$$;

select is((select count(distinct payload -> 'event') from outbox_claims), 1::bigint,
  'all attempts return the same envelope and stable event UUID');
select is((select array_agg(a.outcome order by a.attempt_number)
  from private.outbox_attempts a join private.outbox_deliveries d on d.id = a.delivery_id
  where d.destination_id = (select destination_id from outbox_fixture)),
  array['lease_expired', 'http', 'http', 'http', 'http', 'http', 'http'],
  'attempt history is durable and bounded to seven records per delivery');
select is((select array_agg(delay order by number) from outbox_backoff),
  array[interval '30 seconds', interval '1 minute', interval '2 minutes',
    interval '4 minutes', interval '8 minutes', interval '15 minutes'],
  'backoff is exponential and capped at fifteen minutes');
select is((select state from private.outbox_deliveries
  where destination_id = (select destination_id from outbox_fixture)),
  'failed', 'the seventh failed attempt is terminal');
select ok(api.internal_outbox_claim_v2() is null, 'exhausted delivery is never reclaimed');

insert into private.meo_rank_observations (store_id, keyword, normalized_keyword, own_place_id, source, observed_at)
values
  ('e0000000-0000-4000-8000-000000000002', 'Synthetic key', 'synthetic key', 'synthetic_place', 'manual', now()),
  ('e0000000-0000-4000-8000-000000000002', 'Synthetic key', 'synthetic key', 'synthetic_place', 'owner_provider', now());

insert into private.meo_manual_health_diagnoses (store_id, key_hash, request_hash, result_json)
select 'e0000000-0000-4000-8000-000000000002', repeat('a', 64), repeat('b', 64),
  jsonb_build_object('score', 0, 'checks', jsonb_agg(jsonb_build_object(
    'id', id, 'title', id, 'status', 'unknown', 'summary', 'Synthetic', 'nextAction', null
  )))
from unnest(array[
  'category', 'description', 'hours', 'media', 'phone', 'posts',
  'recent-reviews', 'review-replies', 'website'
]) as checks(id);

insert into private.meo_export_requests (id, store_id, export_type, format, artifact_path)
values ('e0000000-0000-4000-8000-000000000004', 'e0000000-0000-4000-8000-000000000002',
  'insights', 'json', 'synthetic/report.json');
select is((select count(*) from private.outbox_events
  where resource_id = 'e0000000-0000-4000-8000-000000000004'), 0::bigint,
  'requested exports do not emit report.generated');
update private.meo_export_requests set status = 'ready'
  where id = 'e0000000-0000-4000-8000-000000000004';

insert into private.zero_meo_change_requests (
  id, store_id, organization_id, resource, action, payload, requested_by
)
select request.id, store_id, organization_id, 'profile', 'save',
  '{"profile":{"description":"Synthetic"}}', 'e0000000-0000-4000-8000-000000000001'
from private.zero_meo_store_workspaces
cross join (values ('e0000000-0000-4000-8000-000000000005'::uuid),
  ('e0000000-0000-4000-8000-000000000006'::uuid)) as request(id)
where store_id = 'e0000000-0000-4000-8000-000000000002';
update private.zero_meo_change_requests set status = 'applied', reviewed_at = now(), applied_at = now()
  where id = 'e0000000-0000-4000-8000-000000000005';
update private.zero_meo_change_requests set status = 'failed', reviewed_at = now()
  where id = 'e0000000-0000-4000-8000-000000000006';

select api.internal_claim_consented_survey_v1(
  'e0000000-0000-4000-8000-000000000003', repeat('a', 64), repeat('b', 64), repeat('c', 64), repeat('d', 64),
  'survey', '{}',
  '{"schemaVersion":3,"answers":{"q_000000000001":{"type":"long_text","value":"Synthetic note"}}}',
  5, null, '["Synthetic note"]', 1, repeat('e', 64), 'q_000000000001', false
);
select is((select array_agg(event_type order by event_type) from private.outbox_events
  where store_id = 'e0000000-0000-4000-8000-000000000002'),
  array['report.generated'], 'legacy sources and Developer API QR consent cannot emit events');

do $$
begin
  perform pg_temp.submit_outbox_report('1');
  perform pg_temp.submit_outbox_report('2');
  perform pg_temp.submit_outbox_report('3');
end;
$$;

insert into outbox_claims values (8, api.internal_outbox_claim_v2());
select ok(api.internal_outbox_settle(
  (select (payload ->> 'deliveryId')::uuid from outbox_claims where number = 8),
  (select (payload ->> 'leaseToken')::uuid from outbox_claims where number = 8), 'http', 302
), 'redirect responses are recorded');
select is((select state from private.outbox_deliveries
  where id = (select (payload ->> 'deliveryId')::uuid from outbox_claims where number = 8)),
  'failed', 'redirects are terminal');

insert into outbox_claims values (9, api.internal_outbox_claim_v2());
select ok(api.internal_outbox_settle(
  (select (payload ->> 'deliveryId')::uuid from outbox_claims where number = 9),
  (select (payload ->> 'leaseToken')::uuid from outbox_claims where number = 9), 'http', 204
), 'a successful response settles the delivery');
select is((select state from private.outbox_deliveries
  where id = (select (payload ->> 'deliveryId')::uuid from outbox_claims where number = 9)),
  'delivered', '2xx is recorded as delivered');

select ok(api.internal_outbox_disable_destination((select destination_id from outbox_fixture)),
  'a destination can be disabled');
select is(api.internal_outbox_claim_v2(), '{"skipped":true}'::jsonb,
  'pending work for a disabled destination is skipped');
select is((select count(*) from private.outbox_deliveries
  where destination_id = (select destination_id from outbox_fixture) and state = 'cancelled'),
  1::bigint, 'skipping disabled work persists a cancellation without starting an attempt');

select * from finish();
rollback;
