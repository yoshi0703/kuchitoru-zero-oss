begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, private;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable strict as $$
  select ('ed000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.key(n integer) returns text language sql immutable strict as $$
  select lpad(to_hex(n), 64, '0')
$$;
create temp table audit_recipients (sample integer primary key, id uuid not null);
insert into auth.users (id, email, email_confirmed_at)
select pg_temp.id(n), 'audit-outbox-' || n || '@example.test', now() from generate_series(1,2) n;
insert into auth.sessions (id, user_id)
select pg_temp.id(n+10), pg_temp.id(n) from generate_series(1,2) n;
insert into api.stores (id, owner_id, public_slug, name, status, published_at, updated_at) values
  (pg_temp.id(3), pg_temp.id(1), 'local-audit-notice-store-a', 'Synthetic A', 'published', now(), now() - interval '1 second'),
  (pg_temp.id(4), pg_temp.id(2), 'local-audit-notice-store-b', 'Synthetic B', 'published', now(), now() - interval '1 second');

create function pg_temp.issue(p_member integer, p_store integer, p_key integer, p_scope text)
returns jsonb language sql as $$
  select api.internal_developer_api_admin_v1(pg_temp.id(p_member), pg_temp.id(p_member+10), 'create',
    jsonb_build_object('label','Synthetic recipient','locationIds',jsonb_build_array(pg_temp.id(p_store)),
      'scopes',jsonb_build_array(p_scope)), pg_temp.key(p_key+100), pg_temp.key(p_key))
$$;
select is(pg_temp.issue(1,3,30,'audit:read')->>'issued','true','issue read-only audit token');
select is(pg_temp.issue(1,3,31,'proposals:read')->>'issued','true','issue token outside audit scope');
select is(pg_temp.issue(2,4,32,'audit:read')->>'issued','true','issue audit token in a different store');
insert into audit_recipients
select recipient, api.internal_outbox_register_destination(pg_temp.id(store),
    'https://receiver.example.com/fixture-' || recipient, token.id)
from (values (1,3,30), (2,3,30), (3,3,31), (4,4,32)) sample(recipient,store,key)
join private.developer_api_tokens token on token.token_hash = pg_temp.key(sample.key);

create function pg_temp.save_evidence(n integer) returns jsonb language sql as $$
  select api.internal_meo_local_audit_save(pg_temp.id(1), pg_temp.id(3),
    (select revision from private.meo_local_audit_first_party where store_id = pg_temp.id(3)),
    (select jsonb_build_object('name',name) from api.stores where id = pg_temp.id(3)), null, true, true, (select updated_at from api.stores where id = pg_temp.id(3)),
    pg_temp.key(1000+n), pg_temp.key(1001+n))
$$;
create function pg_temp.complete_audit(n integer, p_recipient integer default null, p_share boolean default false)
returns jsonb language sql as $$
  select api.internal_meo_local_audit_complete(pg_temp.id(1), pg_temp.id(3), pg_temp.id(11),
    (select revision from private.meo_local_audit_first_party where store_id = pg_temp.id(3)),
    (select updated_at from api.stores where id = pg_temp.id(3)),
    '{"name":"match","address":"unknown","phone":"unknown","website":"unknown","faq":"unknown",
      "live_website_jsonld":"unknown","search_indexing":"unknown","external_citations":"unknown","ai_visibility":"unknown"}',
    (select id from audit_recipients where sample = p_recipient), p_share, pg_temp.key(n), pg_temp.key(n+100))
$$;
create function pg_temp.audit_events() returns bigint language sql as $$
  select count(*) from private.outbox_events where event_type = 'audit.completed' and origin = 'local_first_party_audit'
$$;

select ok(not has_table_privilege('authenticated', 'private.meo_local_audit_runs', 'insert')
  and not has_table_privilege('service_role', 'private.meo_local_audit_runs', 'insert'),
  'only the confirmed owner completion RPC can write a run in ordinary operation');
select ok((pg_temp.save_evidence(1)->'record'->>'revision') is not null, 'owner saves first-party inputs');
select is(pg_temp.audit_events(), 0::bigint, 'saving an attestation does not create an event');
select lives_ok('select pg_temp.complete_audit(40)', 'owner records a private audit completion');
select is((select count(*) from private.meo_local_audit_runs), 1::bigint, 'no-sharing decision still saves a run');
select is(pg_temp.audit_events(), 0::bigint, 'no-sharing completion creates no event');
select throws_ok('select pg_temp.complete_audit(41,2,true)', 'P0001', 'AUDIT_RUN_CONFLICT',
  'a completed private run cannot be retroactively shared');
select ok((pg_temp.save_evidence(2)->'record'->>'revision') is not null, 'save a new explicit audit revision');
select throws_ok('select pg_temp.complete_audit(41,3,true)', 'P0001',
  'AUDIT_WEBHOOK_DESTINATION_UNAVAILABLE', 'a recipient without audit scope is refused');
select throws_ok('select pg_temp.complete_audit(41,4,true)', 'P0001',
  'AUDIT_WEBHOOK_DESTINATION_UNAVAILABLE', 'an explicitly selected foreign recipient is refused');
select is(pg_temp.audit_events(), 0::bigint, 'invalid recipients neither queue nor fall back');

create function pg_temp.reject_enqueue() returns trigger language plpgsql as $$
begin
  raise exception using errcode = 'ZX001', message = 'Synthetic audit queue failure';
end;
$$;
create trigger reject_enqueue before insert on private.outbox_deliveries
  for each row execute function pg_temp.reject_enqueue();
select throws_ok('select pg_temp.complete_audit(41,2,true)', 'ZX001', 'Synthetic audit queue failure',
  'the delivery write is inside the same transaction');
drop trigger reject_enqueue on private.outbox_deliveries;
select is(pg_temp.audit_events(), 0::bigint, 'a failed enqueue rolls back the event');
select is((select count(*) from private.meo_local_audit_runs), 1::bigint, 'a failed enqueue rolls back the completed shared run');

create temp table audit_result as select pg_temp.complete_audit(41,2,true) as value;
select is(pg_temp.audit_events(), 1::bigint, 'explicit sharing creates one event');
select is(pg_temp.complete_audit(41,2,true), (select value from audit_result),
  'a duplicate request restores the original receipt');
select throws_ok('select pg_temp.complete_audit(41,1,true)', 'P0001', 'AUDIT_RUN_CONFLICT',
  'a repeated key cannot replace the originally selected recipient');
select throws_ok('select pg_temp.complete_audit(47,2,true)', 'P0001', 'AUDIT_RUN_CONFLICT',
  'a new key cannot requeue a previously completed revision');
select is(pg_temp.audit_events(), 1::bigint, 'replay creates no second event');
select is((select count(*) from private.outbox_deliveries), 1::bigint, 'one delivery even with multiple registered recipients');
select is((select destination_id from private.outbox_deliveries), (select id from audit_recipients where sample = 2),
  'the selected recipient is the only delivery target');
select is((select resource_id from private.outbox_events where origin = 'local_first_party_audit'),
  (select id from private.meo_local_audit_runs where destination_id = (select id from audit_recipients where sample=2)),
  'metadata identifies the durable completion');

create temp table audit_claim as select api.internal_outbox_claim_v2() as value;
create function pg_temp.authorize() returns boolean language sql as $$
  select api.internal_outbox_authorize_delivery((value->>'deliveryId')::uuid, (value->>'leaseToken')::uuid, value->>'url')
  from audit_claim
$$;
select is((select array_agg(key order by key)::text from audit_claim cross join jsonb_object_keys(value->'event') key),
  '{id,occurredAt,origin,resourceId,storeId,type,version}', 'the notice exposes only the seven metadata fields');
select ok(pg_temp.authorize(), 'a current completion and live recipient may send');
select ok((pg_temp.save_evidence(3)->'record'->>'revision') is not null, 'owner replaces the audit revision');
select ok(not pg_temp.authorize(), 'the old evidence revision stops a claimed notice');

select lives_ok('select pg_temp.complete_audit(42,2,true)', 'a later current revision may produce another requested notice');
update audit_claim set value = api.internal_outbox_claim_v2();
select ok(pg_temp.authorize(), 'the next notice is current on claim');
update api.stores set name = 'Synthetic changed setting' where id = pg_temp.id(3);
select ok(not pg_temp.authorize(), 'settings version changes stop a claimed notice');

select ok((pg_temp.save_evidence(5)->'record'->>'revision') is not null, 'the owner captures the changed settings');
select lives_ok('select pg_temp.complete_audit(43,2,true)', 'the new settings can be shared with explicit permission');
update audit_claim set value = api.internal_outbox_claim_v2();
select ok(pg_temp.authorize(), 'a valid recipient passes immediate authorization');
update private.developer_api_tokens set revoked_at = now() where token_hash = pg_temp.key(30);
select ok(not pg_temp.authorize(), 'revoking the selected recipient stops a claimed notice');

insert into private.outbox_events (id, store_id, event_type, origin, resource_id)
values (pg_temp.id(55), pg_temp.id(3), 'audit.completed', 'manual_health_audit', pg_temp.id(56));
select ok(not private.outbox_delivery_is_authorized(pg_temp.id(55), (select id from audit_recipients where sample = 1)),
  'legacy manual audit history is never shareable');
select * from finish();
rollback;
