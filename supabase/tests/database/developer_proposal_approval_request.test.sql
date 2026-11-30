begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

insert into auth.users (id, email, email_confirmed_at)
select ('c2100000-0000-4000-8000-00000000000' || i)::uuid,
  'approval-request-' || i || '@example.test', now() from generate_series(1, 3) i;
insert into auth.sessions (id, user_id)
select ('c2100000-0000-4000-8000-00000000001' || i)::uuid,
  ('c2100000-0000-4000-8000-00000000000' || i)::uuid from generate_series(1, 3) i;
insert into api.stores (id, owner_id, public_slug, name, status, published_at) values
  ('c2100000-0000-4000-8000-000000000021', 'c2100000-0000-4000-8000-000000000001',
    'approval-fixture-one', 'Synthetic store one', 'published', now()),
  ('c2100000-0000-4000-8000-000000000022', 'c2100000-0000-4000-8000-000000000003',
    'approval-fixture-two', 'Synthetic store two', 'published', now());
insert into private.store_survey_revisions (store_id, revision, config_json, source)
select id, (survey_config_json->>'revision')::integer, survey_config_json, 'preset'
from api.stores where id = 'c2100000-0000-4000-8000-000000000021';
insert into private.zero_meo_store_members (organization_id, store_id, user_id, role)
select workspace.organization_id, workspace.store_id, members.id::uuid, members.role
from private.zero_meo_store_workspaces workspace
cross join (values ('c2100000-0000-4000-8000-000000000002', 'admin'),
  ('c2100000-0000-4000-8000-000000000003', 'analyst')) members(id, role)
where workspace.store_id = 'c2100000-0000-4000-8000-000000000021';

create temp table approval_proposals (sample integer primary key, id uuid not null);
do $$
declare
  v_evidence jsonb;
  v_result jsonb;
begin
  v_evidence := api.internal_developer_api_operator_evidence_v1(
    'c2100000-0000-4000-8000-000000000001', 'c2100000-0000-4000-8000-000000000011',
    'c2100000-0000-4000-8000-000000000021', 'create', '{"kind":"owned_profile"}', repeat('7', 64), repeat('8', 64)
  );
  if v_evidence #>> '{data,id}' is null then raise exception 'Source fixture creation failed'; end if;
  if api.internal_developer_api_admin_v1(
    'c2100000-0000-4000-8000-000000000001', 'c2100000-0000-4000-8000-000000000011', 'create',
    '{"label":"Approval fixture","locationIds":["c2100000-0000-4000-8000-000000000021"],
      "scopes":["proposals:read","proposals:write"]}', repeat('a', 64), repeat('b', 64)
  )->>'issued' is distinct from 'true' then raise exception 'Source token fixture issuance failed'; end if;
  for sample in 1..5 loop
    v_result := api.internal_developer_api_request_v1(repeat('b', 64), 'record_proposal',
      jsonb_build_object('locationId', 'c2100000-0000-4000-8000-000000000021',
        'requestHash', repeat(sample::text, 64), 'evidenceIds', jsonb_build_array(v_evidence #>> '{data,id}')),
      repeat(sample::text, 64));
    insert into approval_proposals values (sample, (v_result #>> '{data,id}')::uuid);
  end loop;
end;
$$;

-- An older owned-profile-shaped row lacks server-recorded source provenance.
insert into private.developer_api_evidence (id, location_id, kind, observed_at, facts)
values ('c2100000-0000-4000-8000-000000000041', 'c2100000-0000-4000-8000-000000000021',
  'owned_profile', now(), '{"metric":"survey_published","state":"present"}');
insert into private.developer_api_artifacts (id, location_id, operation, evidence_ids)
values ('c2100000-0000-4000-8000-000000000051', 'c2100000-0000-4000-8000-000000000021',
  'proposal', array['c2100000-0000-4000-8000-000000000041']::uuid[]);
insert into approval_proposals values (6, 'c2100000-0000-4000-8000-000000000051');

create temp table approval_destinations (sample integer primary key, id uuid not null);
select is(api.internal_developer_api_admin_v1(
  'c2100000-0000-4000-8000-000000000001', 'c2100000-0000-4000-8000-000000000011', 'create',
  '{"label":"Approval recipient fixture","locationIds":["c2100000-0000-4000-8000-000000000021"],
    "scopes":["proposals:read"]}', repeat('9', 64), repeat('0', 64))->>'issued',
  'true', 'issue a read-only approval recipient');
insert into approval_destinations
select sample, api.internal_outbox_register_destination(
  'c2100000-0000-4000-8000-000000000021', 'https://receiver.example.com/approval-' || sample, token.id
)
from private.developer_api_tokens token cross join generate_series(1, 2) sample where token.token_hash = repeat('0', 64);
select is(api.internal_developer_api_admin_v1(
  'c2100000-0000-4000-8000-000000000003', 'c2100000-0000-4000-8000-000000000013', 'create',
  '{"label":"Other store fixture","locationIds":["c2100000-0000-4000-8000-000000000022"],
    "scopes":["proposals:read","proposals:write"]}', repeat('c', 64), repeat('d', 64))->>'issued',
  'true', 'issue the other store synthetic token');
insert into approval_destinations select 3, api.internal_outbox_register_destination(
  'c2100000-0000-4000-8000-000000000022', 'https://receiver.example.com/other-store', id
) from private.developer_api_tokens where token_hash = repeat('d', 64);
select is(api.internal_developer_api_admin_v1(
  'c2100000-0000-4000-8000-000000000001', 'c2100000-0000-4000-8000-000000000011', 'create',
  '{"label":"Report receiver fixture","locationIds":["c2100000-0000-4000-8000-000000000021"],
    "scopes":["reports:write"]}', repeat('e', 64), repeat('f', 64))->>'issued',
  'true', 'issue a same-store synthetic token outside the proposal read scope');
insert into approval_destinations select 4, api.internal_outbox_register_destination(
  'c2100000-0000-4000-8000-000000000021', 'https://receiver.example.com/reports', id
) from private.developer_api_tokens where token_hash = repeat('f', 64);

create function pg_temp.request_approval(p_member integer, p_proposal integer, p_destination integer default null,
  p_confirmed boolean default false, p_store integer default 1) returns jsonb language sql as $$
  select api.internal_developer_api_approval_request_v1(
    ('c2100000-0000-4000-8000-00000000000' || p_member)::uuid,
    ('c2100000-0000-4000-8000-00000000001' || p_member)::uuid,
    ('c2100000-0000-4000-8000-00000000002' || p_store)::uuid,
    (select id from approval_proposals where sample = p_proposal),
    (select id from approval_destinations where sample = p_destination), p_confirmed
  )
$$;
create function pg_temp.decide(p_proposal integer) returns jsonb language sql as $$
  select api.internal_developer_api_proposal_review_v1(
    'c2100000-0000-4000-8000-000000000001', 'c2100000-0000-4000-8000-000000000011',
    'c2100000-0000-4000-8000-000000000021', null,
    (select id from approval_proposals where sample = p_proposal), 'approved')
$$;

select ok(has_function_privilege('service_role',
  'api.internal_developer_api_approval_request_v1(uuid,uuid,uuid,uuid,uuid,boolean)', 'EXECUTE')
  and not has_function_privilege('authenticated',
    'api.internal_developer_api_approval_request_v1(uuid,uuid,uuid,uuid,uuid,boolean)', 'EXECUTE')
  and not has_table_privilege('service_role', 'private.developer_api_proposal_approval_requests', 'INSERT'),
  'only the scoped human-request RPC can write approval requests in normal operation');
select is((select count(*) from private.outbox_events where event_type = 'action.approval_requested'),
  0::bigint, 'proposal generation never implicitly requests approval');
select is(pg_temp.request_approval(3, 1)->>'error', 'FORBIDDEN', 'analyst cannot list destinations');
select is(pg_temp.request_approval(3, 1, 1, true)->>'error', 'FORBIDDEN', 'analyst cannot request approval');
select is(pg_temp.request_approval(3, 1, 3, true, 2)->>'error', 'NOT_FOUND', 'other store owner cannot request a foreign proposal');
select is(pg_temp.request_approval(1, 1, 1)->>'error', 'INVALID_INPUT', 'selecting a destination requires explicit confirmation');
select is(pg_temp.request_approval(1, 1, 3, true)->>'error', 'FORBIDDEN', 'foreign destination is denied');
select is(pg_temp.request_approval(1, 1, 4, true)->>'error', 'FORBIDDEN', 'report-only destination is denied');
select is(pg_temp.request_approval(1, 6, 1, true)->>'error', 'INVALID_EVIDENCE', 'legacy source without owner attestation is denied');
select is(jsonb_array_length(pg_temp.request_approval(2, 1)#>'{data,destinations}'), 2,
  'admin only sees active same-store proposal recipients');
select is(pg_temp.decide(5)#>>'{data,status}', 'approved', 'human can decide directly without a request');
select is(pg_temp.request_approval(1, 5, 1, true)->>'error', 'INVALID_EVIDENCE', 'a completed decision cannot create a new request');
select is((select count(*) from private.outbox_events where event_type = 'action.approval_requested'),
  0::bigint, 'read and decision operations leave the approval notification queue empty');

create function pg_temp.fail_approval_enqueue() returns trigger language plpgsql as $$
begin
  raise exception using errcode = 'ZX001', message = 'Synthetic queue failure';
end;
$$;
create trigger fail_approval_enqueue before insert on private.outbox_deliveries
  for each row execute function pg_temp.fail_approval_enqueue();
select throws_ok('select pg_temp.request_approval(2, 1, 2, true)', 'ZX001', 'Synthetic queue failure',
  'fail the delivery insert');
drop trigger fail_approval_enqueue on private.outbox_deliveries;
select is((select count(*) from private.developer_api_proposal_approval_requests), 0::bigint,
  'queue failure rolls back the durable request');
select is((select count(*) from private.outbox_events where event_type = 'action.approval_requested'), 0::bigint,
  'queue failure also rolls back the event');

create temp table approval_result as select pg_temp.request_approval(2, 1, 2, true) as result;
select ok((select result #>> '{data,requestedAt}' is not null from approval_result), 'admin requests approval');
select is(pg_temp.request_approval(2, 1, 2, true), (select result from approval_result), 'exact replay restores the same request');
select is(pg_temp.request_approval(1, 1), (select result from approval_result), 'the request persists across reads');
select is(pg_temp.request_approval(2, 1, 1, true)->>'error', 'IDEMPOTENCY_CONFLICT', 'an exact replay cannot substitute a recipient');
select is((select count(*) from private.outbox_deliveries), 1::bigint, 'only one notification is queued');
select is((select destination_id from private.outbox_deliveries), (select id from approval_destinations where sample = 2),
  'only the selected destination is queued');
select is((select count(*) from private.developer_api_proposal_decisions
  where proposal_id = (select id from approval_proposals where sample = 1)), 0::bigint,
  'requesting approval does not decide or execute the proposal');

create temp table approval_claim as select api.internal_outbox_claim_v2() as value;
create function pg_temp.authorize() returns boolean language sql as $$
  select api.internal_outbox_authorize_delivery((value->>'deliveryId')::uuid, (value->>'leaseToken')::uuid, value->>'url')
  from approval_claim
$$;
select is((select array_agg(key order by key)::text from approval_claim cross join jsonb_object_keys(value->'event') key),
  '{id,occurredAt,origin,resourceId,storeId,type,version}', 'the claim contains only the seven public metadata fields');
select is((select value #>> '{event,type}' from approval_claim), 'action.approval_requested', 'worker claims an approval request event');
select is((select (value #>> '{event,resourceId}')::uuid from approval_claim),
  (select id from approval_proposals where sample = 1), 'event binds the persisted proposal ID');
select ok(pg_temp.authorize(), 'the valid recipient and requester pass before dispatch');
update private.zero_meo_store_members set role = 'analyst' where user_id = 'c2100000-0000-4000-8000-000000000002';
select ok(not pg_temp.authorize(), 'requester role removal after claim denies dispatch');

select ok(pg_temp.request_approval(1, 2, 1, true) #>> '{data,requestedAt}' is not null, 'owner requests a second approval');
update approval_claim set value = api.internal_outbox_claim_v2();
select ok(pg_temp.authorize(), 'the second request is eligible before a decision');
select is(pg_temp.decide(2)#>>'{data,status}', 'approved', 'human decision succeeds with a leased approval notification');
select is(pg_temp.request_approval(1, 2, 1, true) #>> '{data,requestedAt}',
  (select to_jsonb(requested_at) #>> '{}' from private.developer_api_proposal_approval_requests
    where proposal_id = (select id from approval_proposals where sample = 2)),
  'an exact replay after a decision restores the saved request without creating a new notification');
select ok(not pg_temp.authorize(), 'a human decision after claim cancels the outstanding notification');

select ok(pg_temp.request_approval(1, 3, 1, true) #>> '{data,requestedAt}' is not null, 'third proposal can be requested');
update approval_claim set value = api.internal_outbox_claim_v2();
select ok(pg_temp.authorize(), 'the third request is initially eligible');
select ok(api.internal_outbox_settle((value->>'deliveryId')::uuid, (value->>'leaseToken')::uuid, 'http', 503),
  'a transient failure schedules a retry') from approval_claim;
update private.outbox_deliveries set next_attempt_at = now() where state = 'pending';
update approval_claim set value = api.internal_outbox_claim_v2();
select is((select value->>'attempt' from approval_claim), '2', 'the same request is claimed again');
select ok(pg_temp.authorize(), 'the retry is eligible before recipient revocation');
update private.developer_api_tokens set revoked_at = now() where token_hash = repeat('0', 64);
select ok(not pg_temp.authorize(), 'recipient revocation after retry claim denies dispatch');
select is(pg_temp.request_approval(1, 4, 2, true)->>'error', 'FORBIDDEN', 'revoked recipient cannot receive another request');

delete from auth.sessions where id = 'c2100000-0000-4000-8000-000000000011';
select is(pg_temp.request_approval(1, 4)->>'error', 'UNAUTHORIZED', 'expired human session cannot list recipients');
select * from finish();
rollback;
