begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

insert into auth.users (id, email, is_anonymous)
values ('c0000000-0000-4000-8000-000000000001', 'stream-c-owner@example.test', false),
       ('c0000000-0000-4000-8000-000000000002', 'stream-c-admin@example.test', false);
insert into auth.sessions (id, user_id)
values ('c0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000002');

insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, google_place_id)
select ('c0000000-0000-4000-8000-00000000001' || slot)::uuid,
       'c0000000-0000-4000-8000-000000000001', slot,
       'synthetic-developer-location-' || slot, 'Unverified profile content', 'synthetic-place'
from generate_series(1, 3) slot;

insert into private.zero_meo_store_members (organization_id, store_id, user_id, role)
select organization_id, store_id, 'c0000000-0000-4000-8000-000000000002', 'admin'
from private.zero_meo_store_workspaces
where store_id in ('c0000000-0000-4000-8000-000000000011', 'c0000000-0000-4000-8000-000000000012');

create function pg_temp.admin(operation text, input jsonb, key_letter text default null)
returns jsonb language sql as $$
  select api.internal_developer_api_admin_v1(
    'c0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000003',
    operation, input, repeat(key_letter, 64), repeat('a', 64)
  );
$$;
create function pg_temp.call_api(operation text, input jsonb, key_letter text default null)
returns jsonb language sql as $$
  select api.internal_developer_api_request_v1(repeat('a', 64), operation, input, repeat(key_letter, 64));
$$;

select ok(not has_function_privilege('authenticated',
  'api.internal_developer_api_request_v1(text,text,jsonb,text)', 'EXECUTE'), 'bearer RPC is service-role only');
select ok(not has_function_privilege('anon',
  'api.internal_developer_api_admin_v1(uuid,uuid,text,jsonb,text,text)', 'EXECUTE'), 'admin RPC is service-role only');
select ok(not has_table_privilege('authenticated', 'private.developer_api_tokens', 'SELECT'), 'token hashes are private');
select is(api.internal_developer_api_admin_v1(
  'c0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000003', 'list', '{}', null, null
)->>'error', 'UNAUTHORIZED', 'session must belong to the verified human');

select is(pg_temp.admin('create', '{
  "label":"Synthetic","locationIds":["c0000000-0000-4000-8000-000000000013"],"scopes":["locations:read"]
}', 'b')->>'error', 'FORBIDDEN', 'admin cannot delegate a third store');
create temp view fixture_token as
select id from private.developer_api_tokens where member_id = 'c0000000-0000-4000-8000-000000000002';

create temp table token_input as select '{
  "label":"Synthetic","locationIds":["c0000000-0000-4000-8000-000000000011","c0000000-0000-4000-8000-000000000012"],
  "scopes":["locations:read","proposals:write","proposals:read"]
}'::jsonb as payload;
select is(pg_temp.admin('create', (select payload from token_input), 'b')->>'issued',
  'true', 'human admin can issue a token');
select is(pg_temp.admin('create', (select payload from token_input), 'b')->>'issued',
  'false', 'create replay does not issue another token');
select is((select count(*)::integer from fixture_token), 1, 'one token is stored');
select ok(not (pg_temp.admin('list', '{}')->'tokens'->0 ? 'token_hash'), 'list omits token hashes');

select is(pg_temp.call_api('locations', '{"limit":1}')->'data'->0->>'id',
  'c0000000-0000-4000-8000-000000000011', 'first page is ordered by location ID');
select is(pg_temp.call_api('locations', '{"limit":1,"after":"c0000000-0000-4000-8000-000000000011"}')->'data'->0->>'id',
  'c0000000-0000-4000-8000-000000000012', 'seek pagination retains a second authorized location');
select is(pg_temp.call_api('location', '{"locationId":"c0000000-0000-4000-8000-000000000013"}')->>'error',
  'FORBIDDEN', 'cross-store access is denied');
select is(pg_temp.call_api('create_report', '{
  "locationId":"c0000000-0000-4000-8000-000000000011","kind":"location_status"
}', 'c')->>'error', 'FORBIDDEN', 'token scope is enforced separately from membership');
select is(pg_temp.call_api('feedback', '{"locationId":"c0000000-0000-4000-8000-000000000011","limit":10}')->>'error',
  'FORBIDDEN', 'an existing token does not acquire feedback access automatically');

create temp table proposal_input as select '{
  "locationId":"c0000000-0000-4000-8000-000000000011","kind":"verify_location_status"
}'::jsonb as payload;
create temp table first_proposal as select pg_temp.call_api('create_proposal', (select payload from proposal_input), 'c') as response;
select is(pg_temp.call_api('create_proposal', '{
  "kind":"verify_location_status","locationId":"c0000000-0000-4000-8000-000000000011"
}', 'c'), (select response from first_proposal), 'JSON property order does not change an idempotent result');
select is(pg_temp.call_api('create_proposal', '{
  "locationId":"c0000000-0000-4000-8000-000000000012","kind":"verify_location_status"
}', 'c')->>'error', 'IDEMPOTENCY_CONFLICT', 'changed location conflicts under the same key');
select is((select count(*)::integer from private.developer_api_proposals
  where location_id = 'c0000000-0000-4000-8000-000000000011'), 1, 'replay has no second side effect');
select is((select count(*)::integer from private.developer_api_access_log
  where token_id = (select id from fixture_token) and outcome = 'replayed'),
  1, 'a replay is audited');

create function pg_temp.reject_developer_audit() returns trigger language plpgsql as $$
begin
  raise exception 'synthetic audit failure';
end;
$$;
create trigger synthetic_audit_failure before insert on private.developer_api_access_log
for each row execute function pg_temp.reject_developer_audit();
select throws_ok(
  $$select pg_temp.call_api('create_proposal', (select payload from proposal_input), 'd')$$,
  'P0001', 'synthetic audit failure', 'audit write failure aborts the API transaction'
);
select is((select count(*)::integer from private.developer_api_proposals
  where location_id = 'c0000000-0000-4000-8000-000000000011'), 1, 'proposal rolled back');
select is((select count(*)::integer from private.developer_api_operations where token_id = (select id from fixture_token)), 1, 'idempotency record rolled back');
drop trigger synthetic_audit_failure on private.developer_api_access_log;
select ok(pg_temp.call_api('create_proposal', (select payload from proposal_input), 'd') ? 'data',
  'retry after rollback can succeed');

update private.zero_meo_store_members set role = 'analyst'
where store_id = 'c0000000-0000-4000-8000-000000000011'
  and user_id = 'c0000000-0000-4000-8000-000000000002';
select is(pg_temp.call_api('create_proposal', (select payload from proposal_input), 'c')->>'error',
  'FORBIDDEN', 'membership downgrades block even a cached mutation replay');
select is(pg_temp.call_api('proposal', jsonb_build_object('proposalId', (select response->'data'->>'id' from first_proposal)))->>'error',
  'NOT_FOUND', 'proposal lookup hides a now-unauthorized location');
select is(pg_temp.call_api('locations', '{"limit":10}')->'data'->0->>'id',
  'c0000000-0000-4000-8000-000000000012', 'a downgrade leaves unrelated granted locations available');

-- Put the active token over quota at the current window without sleeping.
update private.developer_api_tokens set
  rate_window = date_bin(interval '1 minute', clock_timestamp(), '2000-01-01 UTC'::timestamptz),
  rate_count = 120
where id = (select id from fixture_token);
select is(pg_temp.call_api('locations', '{"limit":10}')->>'error', 'RATE_LIMITED', 'active token is rate limited');
select ok(pg_temp.admin('revoke', jsonb_build_object('tokenId', (select id from fixture_token)), 'e')
  ->'token'->>'revokedAt' is not null, 'issuer can revoke the token');
select is(pg_temp.call_api('locations', '{"limit":10}')->>'error', 'UNAUTHORIZED', 'revocation takes precedence over quota');

delete from auth.sessions where id = 'c0000000-0000-4000-8000-000000000003';
select is(pg_temp.admin('list', '{}')->>'error', 'UNAUTHORIZED', 'logged-out session cannot administer tokens');

select * from finish();
rollback;
