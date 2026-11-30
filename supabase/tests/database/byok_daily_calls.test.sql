begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;
select no_plan();

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('bc000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.digest(n integer) returns text language sql immutable as $$
  select lpad(to_hex(n), 64, '0');
$$;
create function pg_temp.settings(p_store integer, p_owner integer, p_login integer, p_update boolean default false,
    p_limit integer default null, p_expected integer default null) returns jsonb language sql as $$
  select api.internal_owner_byok_daily_calls_v1(pg_temp.id(p_store), pg_temp.id(p_owner),
    pg_temp.id(p_login), p_update, p_limit, p_expected);
$$;
create function pg_temp.reserve(p_store integer, p_op integer, p_scope text,
    p_interview integer default null, p_token integer default null,
    p_owner integer default null, p_login integer default null, p_use_old_key boolean default false)
returns text language sql as $$
  select api.internal_reserve_byok_call_v1(pg_temp.id(p_store), pg_temp.id(p_op), p_scope,
    pg_temp.id(p_interview), pg_temp.digest(p_token), pg_temp.id(p_owner), pg_temp.id(p_login),
    'openai', encode(sha256(convert_to(
      repeat(case when p_use_old_key then 'b' else 'a' end, 32) || ':' || repeat('z',16) || ':1:fixture-model',
      'UTF8'
    )), 'hex'));
$$;

insert into auth.users (id, email, is_anonymous, banned_until)
select pg_temp.id(n), 'budget-' || n || '@example.test', n = 3,
  case when n = 4 then now() + interval '1 day' end from generate_series(1, 4) n;
insert into auth.sessions (id, user_id, not_after)
select pg_temp.id(n + 10), pg_temp.id(n), null from generate_series(1, 4) n;
insert into auth.sessions (id, user_id, not_after) values
  (pg_temp.id(15), pg_temp.id(1), now() - interval '1 day');
insert into api.stores (id, owner_id, public_slug, name, status)
values (pg_temp.id(20), pg_temp.id(1), 'synthetic-byok-budget-store-a', 'Fixture A', 'published'),
       (pg_temp.id(21), pg_temp.id(2), 'synthetic-byok-budget-store-b', 'Fixture B', 'published');
insert into private.store_ai_provider_connections
  (store_id, provider, credential_ciphertext, credential_iv, key_version, key_last4,
   status, is_active, validated_at, model)
select pg_temp.id(n), 'openai', repeat('a',32), repeat('z',16), 1, 'test', 'active',
    true, now(), 'fixture-model' from generate_series(20,21) n;
insert into api.interview_sessions (id, store_id)
select pg_temp.id(n), pg_temp.id(case when n = 34 then 21 else 20 end)
from generate_series(30, 34) n;
insert into private.interview_session_secrets (session_id, store_id, session_token_hash, expires_at, revoked_at)
select session.id, store_id, pg_temp.digest(n),
  now() + case when n = 32 then -interval '1 minute' else interval '10 minutes' end,
  case when n = 33 then now() end
from generate_series(30, 34) n join api.interview_sessions session on session.id = pg_temp.id(n);

insert into private.request_idempotency (id, scope, subject_id, key_hash, request_hash, lease_expires_at, expires_at)
select pg_temp.id(n), scope, pg_temp.id(subject), pg_temp.digest(n), pg_temp.digest(n + 100),
    now() + interval '2 minutes', now() + interval '1 day'
from (values
  (40,'review',30), (41,'rewrite',30), (42,'review',32), (43,'review',33),
  (44,'review',34), (45,'owner_connection_save',20), (46,'owner_connection_revalidate',20),
  (47,'review',30), (48,'review',31)
) row(n, scope, subject);

select ok(not has_function_privilege('anon', 'api.internal_reserve_byok_call_v1(uuid,uuid,text,uuid,text,uuid,uuid,text,text)', 'execute'), 'anonymous client cannot reserve');
select ok(not has_function_privilege('authenticated', 'api.internal_settle_byok_call_v1(uuid,uuid,text,bigint,bigint)', 'execute'), 'signed-in client cannot forge usage');
select ok(not has_function_privilege('authenticated', 'api.internal_owner_byok_daily_calls_v1(uuid,uuid,uuid,boolean,integer,integer)', 'execute'), 'settings require the owner Edge path');
select ok(not has_table_privilege('authenticated', 'private.service_usage', 'select,insert,update'), 'usage remains private');

set local role service_role;
select is(pg_temp.settings(20, 1, 11)->'data'->'limit', 'null'::jsonb, 'new stores have no limit');
select is(pg_temp.settings(20, 2, 12)->>'error', 'FORBIDDEN', 'another owner cannot read');
select is(pg_temp.settings(20, 2, 12, true, 0)->>'error', 'FORBIDDEN', 'another owner cannot modify');
select is(pg_temp.settings(20, 1, 12)->>'error', 'UNAUTHORIZED', 'another login is denied');
select is(pg_temp.settings(20, 1, 15)->>'error', 'UNAUTHORIZED', 'expired login is denied');
select is(pg_temp.settings(20, 3, 13)->>'error', 'UNAUTHORIZED', 'anonymous login is denied');
select is(pg_temp.settings(20, 4, 14)->>'error', 'UNAUTHORIZED', 'banned login is denied');
select is(pg_temp.settings(20, 1, 11, true, -1)->>'error', 'INVALID_INPUT', 'negative limit is rejected');
select is(pg_temp.reserve(21, 40, 'review', 30, 30), 'forbidden', 'valid token cannot cross stores');
select throws_ok($$select pg_temp.reserve(20, 42, 'review', 32, 32)$$, 'P0001',
  'SESSION_INVALID_OR_EXPIRED', 'expired interview cannot spend');
select throws_ok($$select pg_temp.reserve(20, 43, 'review', 33, 33)$$, 'P0001',
  'SESSION_INVALID_OR_EXPIRED', 'revoked interview cannot spend');
select is(pg_temp.reserve(20, 40, 'rewrite', 30, 30), 'invalid_operation', 'claim scope must match');
select is(pg_temp.reserve(20, 47, 'review', 31, 31), 'invalid_operation', 'claim subject must match');
select is(pg_temp.reserve(20, 45, 'owner_connection_save', null, null, 1, 15),
  'unauthorized', 'expired owner login cannot validate a key');

select is(pg_temp.reserve(20, 40, 'review', 30, 30, null, null, true), 'credential_changed',
  'a stale encrypted credential generation cannot take a permit');
select is(pg_temp.reserve(20, 46, 'owner_connection_revalidate', null, null, 1, 11, true),
  'credential_changed', 'owner revalidation cannot send a replaced key');
select is(pg_temp.reserve(20, 40, 'review', 30, 30), 'reserved', 'unlimited mode preserves admission');
select is(pg_temp.reserve(20, 40, 'review', 30, 30), 'duplicate', 'same operation cannot send again');
select is(pg_temp.settings(20, 1, 11, true, 2)->'data'->>'limit', '2', 'owner sets a limit');
select is(pg_temp.settings(20, 1, 11, true, 2)->'data'->>'limit', '2', 'exact settings retry succeeds');
select is(pg_temp.settings(20, 1, 11, true, 0)->>'error', 'CONFLICT', 'stale edit cannot disable calls');
select is(pg_temp.settings(20, 1, 11)->'data'->>'uncertain', '1', 'an unsettled call stays counted and marked unconfirmed');
select ok(not api.internal_settle_byok_call_v1(pg_temp.id(21), pg_temp.id(40), 'succeeded', 999, 999),
  'a settlement cannot cross stores');
select ok(api.internal_settle_byok_call_v1(pg_temp.id(20), pg_temp.id(40), 'succeeded', 11, 7), 'records observed counts');
select ok(not api.internal_settle_byok_call_v1(pg_temp.id(20), pg_temp.id(40), 'failed', null, null), 'settlement cannot overwrite');
select is(pg_temp.reserve(20, 41, 'rewrite', 30, 30), 'reserved', 'rewrite shares the cap');
select ok(api.internal_settle_byok_call_v1(pg_temp.id(20), pg_temp.id(41), 'attention_required', null, null), 'ambiguous completion stays charged against the cap');
select is(pg_temp.reserve(20, 45, 'owner_connection_save', null, null, 1, 11), 'limit', 'owner validation shares the cap');
select is(pg_temp.reserve(20, 48, 'review', 31, 31), 'limit', 'another session shares the cap');
select is(pg_temp.reserve(21, 44, 'review', 34, 34), 'reserved', 'tenant B has its own cap');
select is(pg_temp.settings(20, 1, 11, true, 4, 2)->'data'->>'limit', '4', 'current owner can raise the cap');
select is(pg_temp.reserve(20, 45, 'owner_connection_save', null, null, 1, 11), 'reserved', 'key validation counts');
select ok(api.internal_settle_byok_call_v1(pg_temp.id(20), pg_temp.id(45), 'failed', null, null), 'confirmed failure uses a permit');
select is(pg_temp.reserve(20, 46, 'owner_connection_revalidate', null, null, 1, 11), 'reserved', 'key revalidation counts');
select is((pg_temp.settings(20, 1, 11)->'data') - 'utcDay'::text,
  '{"limit":4,"admitted":4,"failed":1,"uncertain":2,"inputTokens":"11","outputTokens":"7"}'::jsonb,
  'only observed tokens are summed and unresolved or failed calls stay counted');
select is(pg_temp.settings(21, 2, 12)->'data'->'outputTokens', 'null'::jsonb, 'missing provider data stays unknown');

reset role;
set local timezone = 'Pacific/Kiritimati';
select is((select usage_date from private.service_usage where operation_id = pg_temp.id(40)),
  (clock_timestamp() at time zone 'UTC')::date, 'admission is assigned to the UTC day');
-- Replay still denies a second dispatch if the existing operation ledger has expired.
delete from private.request_idempotency where id = pg_temp.id(40);
insert into private.request_idempotency (id, scope, subject_id, key_hash, request_hash, lease_expires_at, expires_at)
values (pg_temp.id(50), 'review', pg_temp.id(30), pg_temp.digest(40), pg_temp.digest(140),
  now() + interval '2 minutes', now() + interval '1 day');
set local role service_role;
select is(pg_temp.reserve(20, 50, 'review', 30, 30), 'duplicate', 'stable key prevents redispatch after operation expiry');
select is(pg_temp.settings(20, 1, 11, true, 0, 4)->'data'->>'limit', '0', 'zero pauses new calls');
select is(pg_temp.reserve(20, 47, 'review', 30, 30), 'limit', 'zero blocks new reservations');
select is(pg_temp.settings(20, 1, 11, true, null, 0)->'data'->'limit', 'null'::jsonb, 'owner can remove the cap');
select is(pg_temp.reserve(20, 47, 'review', 30, 30), 'reserved', 'removing the cap allows new distinct requests');
reset role;

delete from auth.sessions where id = pg_temp.id(11);
set local role service_role;
select is(pg_temp.settings(20, 1, 11)->>'error', 'UNAUTHORIZED', 'a revoked owner login cannot view counters');

select * from finish();
rollback;
