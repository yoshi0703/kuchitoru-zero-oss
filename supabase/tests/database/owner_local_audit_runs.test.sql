begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;
select no_plan();

create function pg_temp.audit_id(n integer) returns uuid language sql immutable as $$
  select ('ad300000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.audit_hash(n integer) returns text language sql immutable as $$
  select lpad(to_hex(n), 64, '0');
$$;
create function pg_temp.audit_statuses() returns jsonb language sql immutable as $$
  select '{"name":"match","address":"differs","phone":"missing","website":"invalid","faq":"unknown",
    "live_website_jsonld":"unknown","search_indexing":"unknown","external_citations":"unknown","ai_visibility":"unknown"}'::jsonb;
$$;
create function pg_temp.audit_state(p_owner integer, p_store integer, p_login integer)
returns jsonb language sql as $$
  select api.internal_meo_local_audit_run_state(
    pg_temp.audit_id(p_owner), pg_temp.audit_id(p_store), pg_temp.audit_id(p_login));
$$;
create function pg_temp.audit_complete(
  p_owner integer, p_store integer, p_login integer, p_revision integer, p_key integer,
  p_request integer, p_destination integer default null, p_confirm boolean default false,
  p_statuses jsonb default pg_temp.audit_statuses(), p_settings timestamptz default '2026-07-02 00:00:00+00'
) returns jsonb language sql as $$
  select api.internal_meo_local_audit_complete(
    pg_temp.audit_id(p_owner), pg_temp.audit_id(p_store), pg_temp.audit_id(p_login),
    pg_temp.audit_id(p_revision), p_settings, p_statuses, pg_temp.audit_id(p_destination),
    p_confirm, pg_temp.audit_hash(p_key), pg_temp.audit_hash(p_request));
$$;

insert into auth.users (id, email, email_confirmed_at, is_anonymous, banned_until)
select pg_temp.audit_id(n), 'audit-fixture-' || n || '@example.test',
  case when n <> 6 then now() end, n = 7, case when n = 8 then now() + interval '1 day' end
from generate_series(1, 8) n;
insert into auth.sessions (id, user_id, not_after)
select pg_temp.audit_id(n + 10), pg_temp.audit_id(n),
  case when n = 5 then now() - interval '1 minute' end
from generate_series(1, 8) n;
insert into auth.sessions (id, user_id, not_after)
values (pg_temp.audit_id(19), pg_temp.audit_id(1), now() - interval '1 second');
insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, updated_at, status)
select pg_temp.audit_id(n), pg_temp.audit_id(owner), slot, 'synthetic-audit-run-store-' || n,
  'Fixture store ' || n, '2026-07-02 00:00:00+00', case when n = 25 then 'draft' else 'published' end
from (values (20, 1, 1), (21, 2, 1), (22, 1, 2), (23, 1, 3), (24, 1, 4), (25, 1, 5)) stores(n, owner, slot);
insert into private.zero_meo_store_members (organization_id, store_id, user_id, role, status)
select workspace.organization_id, workspace.store_id, pg_temp.audit_id(n), role, 'active'
from private.zero_meo_store_workspaces workspace
cross join (values (3, 'admin'), (4, 'editor'), (5, 'analyst')) member(n, role)
where workspace.store_id = pg_temp.audit_id(20);

insert into private.meo_local_audit_first_party (
  store_id, revision, attested_by, nap, jsonld, settings_verified, settings_snapshot, key_hash, request_hash
)
select pg_temp.audit_id(store), pg_temp.audit_id(rev), pg_temp.audit_id(owner),
  '{"name":"Private fixture content"}', '{"name":"Private fixture JSON-LD content"}', false, '{}',
  pg_temp.audit_hash(store), pg_temp.audit_hash(rev)
from (values (20, 30, 1), (21, 31, 2), (22, 32, 1), (24, 34, 2), (25, 35, 1)) evidence(store, rev, owner);

insert into private.developer_api_tokens (id, member_id, token_hash, label, location_ids, scopes, revoked_at)
select pg_temp.audit_id(n), pg_temp.audit_id(owner), pg_temp.audit_hash(n), 'Fixture audit receiver',
  array[pg_temp.audit_id(location)], array[scope], case when n = 43 then now() end
from (values (40, 1, 20, 'audit:read'), (41, 2, 21, 'audit:read'),
  (42, 1, 20, 'reports:write'), (43, 1, 20, 'audit:read'), (44, 1, 20, 'audit:read'),
  (45, 1, 22, 'audit:read'), (46, 1, 25, 'audit:read')) fixture(n, owner, location, scope);

insert into private.outbox_destinations (id, store_id, url, recipient_token_id, disabled_at)
select pg_temp.audit_id(n), pg_temp.audit_id(location), 'https://receiver' || n || '.example.test/hidden-path',
  pg_temp.audit_id(token), case when n = 54 then now() end
from (values (50, 20, 40), (51, 21, 41), (52, 20, 42), (53, 20, 43), (54, 20, 44),
  (55, 22, 45), (56, 25, 46)) fixture(n, location, token);

select ok(not has_function_privilege('anon', 'api.internal_meo_local_audit_run_state(uuid,uuid,uuid)', 'execute'),
  'anonymous cannot read through SQL RPC');
select ok(not has_function_privilege('authenticated', 'api.internal_meo_local_audit_run_state(uuid,uuid,uuid)', 'execute'),
  'authenticated cannot pass their own SQL RPC identity');
select ok(not has_function_privilege('authenticated',
  'api.internal_meo_local_audit_complete(uuid,uuid,uuid,uuid,timestamptz,jsonb,uuid,boolean,text,text)', 'execute'),
  'authenticated cannot supply statuses directly');
select ok(not has_table_privilege('service_role', 'private.meo_local_audit_runs', 'insert,update,delete,select'),
  'service role accesses receipts through the narrow RPCs');

set local role service_role;
select ok(not has_function_privilege('authenticated', 'api.internal_meo_local_audit_run_inputs(uuid,uuid,uuid)', 'EXECUTE'),
  'authenticated cannot supply an actor for the evaluation-input RPC');
select is(api.internal_meo_local_audit_run_inputs(pg_temp.audit_id(1),pg_temp.audit_id(20),pg_temp.audit_id(11))#>>'{record,revision}',
  pg_temp.audit_id(30)::text, 'current owner can evaluate the approved revision');
select throws_ok($$select pg_temp.audit_state(1,20,19)$$, 'P0001', 'AUDIT_LOGIN_REQUIRED',
  'expired owner session cannot read');
select throws_ok($$select pg_temp.audit_state(1,20,12)$$, 'P0001', 'AUDIT_LOGIN_REQUIRED',
  'login UUID must match the actor');
select throws_ok($$select pg_temp.audit_state(6,20,16)$$, 'P0001', 'AUDIT_LOGIN_REQUIRED',
  'unconfirmed login cannot reach the audit');
select throws_ok($$select pg_temp.audit_state(7,20,17)$$, 'P0001', 'AUDIT_LOGIN_REQUIRED',
  'anonymous login cannot reach the audit');
select throws_ok($$select pg_temp.audit_state(8,20,18)$$, 'P0001', 'AUDIT_LOGIN_REQUIRED',
  'banned actor cannot reach the audit');
select throws_ok($$select pg_temp.audit_state(2,20,12)$$, 'P0001', 'STORE_ACCESS_DENIED',
  'an adjacent tenant cannot read state');
select throws_ok($$select pg_temp.audit_state(3,20,13)$$, 'P0001', 'AUDIT_OWNER_REQUIRED',
  'an active admin cannot read owner completion state');
select throws_ok($$select pg_temp.audit_complete(4,20,14,30,100,200)$$, 'P0001', 'AUDIT_OWNER_REQUIRED',
  'an active editor cannot complete');
select throws_ok($$select pg_temp.audit_complete(3,20,13,30,100,200)$$, 'P0001', 'AUDIT_OWNER_REQUIRED',
  'an active admin cannot complete');
select throws_ok($$select pg_temp.audit_state(1,23,11)$$, 'P0001', 'AUDIT_ATTESTATION_REQUIRED',
  'attested inputs are required');
select throws_ok($$select pg_temp.audit_state(1,24,11)$$, 'P0001', 'AUDIT_ATTESTATION_REQUIRED',
  'a prior owner attestation is ineligible');
select is(pg_temp.audit_state(1,25,11)->'destinations', '[]'::jsonb,
  'a draft store does not display eligible webhook recipients');
select throws_ok($$select pg_temp.audit_complete(1,25,11,35,130,230,56,true)$$, 'P0001',
  'AUDIT_WEBHOOK_DESTINATION_UNAVAILABLE', 'a draft store cannot enqueue an external notification');
select is(pg_temp.audit_complete(1,25,11,35,130,230)->'notificationRequested', 'false'::jsonb,
  'a draft store can still record an internal completion');
select is(pg_temp.audit_state(1,20,11)->'receipt', 'null'::jsonb, 'viewing state creates no completion');
select is(pg_temp.audit_state(1,20,11)->'destinations',
  jsonb_build_array(jsonb_build_object('id',pg_temp.audit_id(50),'host','receiver50.example.test')),
  'the recipient list shows only eligible same-store IDs and hostnames');

select throws_ok($$select pg_temp.audit_complete(1,20,11,31,100,200)$$, 'P0001', 'AUDIT_REVISION_CONFLICT',
  'a different tenant revision cannot complete');
select throws_ok($$select pg_temp.audit_complete(1,20,11,30,100,200,null,false,
  pg_temp.audit_statuses(),'2026-07-01 00:00:00+00')$$, 'P0001', 'AUDIT_SETTINGS_CHANGED',
  'stale settings cannot complete');
select throws_ok($$select pg_temp.audit_complete(1,20,11,30,100,200,50,false)$$, 'P0001', 'INVALID_AUDIT_INPUTS',
  'notification requires independent confirmation');
select throws_ok($$select pg_temp.audit_complete(1,20,11,30,100,200,null,true)$$, 'P0001', 'INVALID_AUDIT_INPUTS',
  'confirmation without a destination is rejected');
select throws_ok($$select pg_temp.audit_complete(1,20,11,30,100,200,51,true)$$, 'P0001',
  'AUDIT_WEBHOOK_DESTINATION_UNAVAILABLE', 'the destination must be for the same store');
select throws_ok($$select pg_temp.audit_complete(1,20,11,30,100,200,52,true)$$, 'P0001',
  'AUDIT_WEBHOOK_DESTINATION_UNAVAILABLE', 'the recipient requires audit:read');
select throws_ok($$select pg_temp.audit_complete(1,20,11,30,100,200,53,true)$$, 'P0001',
  'AUDIT_WEBHOOK_DESTINATION_UNAVAILABLE', 'a revoked token cannot receive an audit');
select throws_ok($$select pg_temp.audit_complete(1,20,11,30,100,200,54,true)$$, 'P0001',
  'AUDIT_WEBHOOK_DESTINATION_UNAVAILABLE', 'a disabled destination cannot receive an audit');
select throws_ok($$select pg_temp.audit_complete(1,20,11,30,100,200,null,false,
  pg_temp.audit_statuses() || '{"ai_visibility":"match"}')$$, '23514', null,
  'the DB disallows claims about externally unobserved results');
select throws_ok($$select pg_temp.audit_complete(1,20,11,30,100,200,null,false,
  pg_temp.audit_statuses() || '{"rawEvidence":"fixture"}')$$, '23514', null,
  'the DB rejects extra content in a receipt');
select throws_ok($$select pg_temp.audit_complete(1,20,11,30,100,200,null,false,
  pg_temp.audit_statuses() || '{"name":["match"]}')$$, '23514', null,
  'the DB rejects non-string statuses');

select is(pg_temp.audit_complete(1,20,11,30,100,200)->'notificationRequested', 'false'::jsonb,
  'the owner can explicitly complete locally');
select is(pg_temp.audit_complete(1,20,11,30,100,200), pg_temp.audit_state(1,20,11)->'receipt',
  'the same request returns the exact stored receipt');
select throws_ok($$select pg_temp.audit_complete(1,20,11,30,101,200)$$, 'P0001', 'AUDIT_RUN_CONFLICT',
  'a new key cannot complete the same revision twice');
select throws_ok($$select pg_temp.audit_complete(1,20,11,30,100,201)$$, 'P0001', 'AUDIT_RUN_CONFLICT',
  'a recorded key cannot change its logical request');
select throws_ok($$select pg_temp.audit_complete(1,20,11,30,101,201,50,true)$$, 'P0001', 'AUDIT_RUN_CONFLICT',
  'a repeat cannot add a webhook to a local-only result');
select is((select array_agg(name order by name) from jsonb_object_keys(pg_temp.audit_state(1,20,11)->'receipt') keys(name)),
  array['completedAt','id','notificationRequested','revision','statuses']::text[],
  'the receipt exposes only version and status metadata');
select is(pg_temp.audit_state(1,20,11)->'receipt'->'statuses', pg_temp.audit_statuses(),
  'the receipt preserves the server outcomes');
select is(pg_temp.audit_state(1,20,11)->'destinations', '[]'::jsonb,
  'already completed revisions advertise no further destinations');
select is(pg_temp.audit_complete(1,22,11,32,110,210,55,true)->'notificationRequested', 'true'::jsonb,
  'an eligible notification requires explicit owner action');
select ok((pg_temp.audit_complete(1,22,11,32,110,210,55,true)->>'completedAt')::timestamptz >
  clock_timestamp() - interval '1 minute', 'the receipt time is generated by the database');
reset role;

select is((select count(*) from private.meo_local_audit_runs where store_id = pg_temp.audit_id(20)), 1::bigint,
  'replays leave one receipt row');
select is((select count(*) from private.outbox_events where store_id = pg_temp.audit_id(20)), 0::bigint,
  'the local-only completion emits no external event');
select is((select count(*) from private.outbox_events event
  join private.outbox_deliveries delivery on delivery.event_id = event.id
  join private.meo_local_audit_runs audit on audit.id = event.resource_id and audit.store_id = event.store_id
  where audit.store_id = pg_temp.audit_id(22) and event.event_type = 'audit.completed'
    and event.origin = 'local_first_party_audit' and delivery.destination_id = pg_temp.audit_id(55)), 1::bigint,
  'an explicit notification creates one delivery to the selected recipient, including on replay');
delete from private.outbox_destinations where id = pg_temp.audit_id(55);
update api.stores set name = 'Fixture changed' where id = pg_temp.audit_id(20);
set local role service_role;
select is(pg_temp.audit_state(1,22,11)->'receipt'->'notificationRequested', 'true'::jsonb,
  'deleting the destination preserves the notification request in the receipt');
select is(pg_temp.audit_state(1,20,11)->'receipt', 'null'::jsonb, 'a settings change makes the old receipt historical');
select throws_ok($$select pg_temp.audit_complete(1,20,11,30,100,200)$$, 'P0001', 'AUDIT_SETTINGS_CHANGED',
  'an old request cannot replay over changed settings');
reset role;

delete from auth.sessions where id = pg_temp.audit_id(11);
set local role service_role;
select throws_ok($$select pg_temp.audit_state(1,22,11)$$, 'P0001', 'AUDIT_LOGIN_REQUIRED',
  'logging out prevents readback on the old session');
select throws_ok($$select pg_temp.audit_complete(1,22,11,32,110,210,55,true)$$, 'P0001',
  'AUDIT_LOGIN_REQUIRED', 'exact replay still requires a current owner session');

select throws_ok($$select api.internal_meo_local_audit_run_inputs(pg_temp.audit_id(1),pg_temp.audit_id(22),pg_temp.audit_id(11))$$,
  'P0001', 'AUDIT_LOGIN_REQUIRED', 'revoked sessions cannot consult the inputs before evaluation');
select * from finish();
rollback;
