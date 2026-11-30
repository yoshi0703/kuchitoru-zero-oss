begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
)
select
  '00000000-0000-0000-0000-000000000000', id, 'authenticated', 'authenticated',
  email, '', statement_timestamp(), '{"provider":"email"}'::jsonb, '{}'::jsonb,
  statement_timestamp(), statement_timestamp(), '', '', '', ''
from (values
  ('20000000-0000-4000-8000-000000000001'::uuid, 'instagram-owner-fixture@example.test'),
  ('20000000-0000-4000-8000-000000000002'::uuid, 'instagram-other-fixture@example.test')
) fixture(id, email);

insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, status)
values
  ('20000000-0000-4000-8000-000000000010', '20000000-0000-4000-8000-000000000001',
   1, 'instagram-refresh-fixture', 'Instagram Refresh Fixture', 'draft'),
  ('20000000-0000-4000-8000-000000000020', '20000000-0000-4000-8000-000000000002',
   1, 'instagram-other-fixture', 'Instagram Other Fixture', 'draft');

insert into private.meo_provider_connections (
  store_id, provider, credential_ciphertext, credential_iv, key_version, expires_at, external_account_id
) values (
  '20000000-0000-4000-8000-000000000010', 'instagram', repeat('A', 32),
  repeat('B', 16), 1, clock_timestamp() + interval '1 minute', 'original-fixture-account'
);

create function pg_temp.claim_instagram(p_iv text, p_version integer) returns uuid
language sql as $$
  select api.internal_meo_claim_instagram_refresh(
    '20000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000010',
    p_iv, p_version::smallint
  );
$$;

create function pg_temp.finish_instagram(p_claim uuid, p_version integer) returns boolean
language sql as $$
  select api.internal_meo_finish_instagram_refresh(
    '20000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000010', p_claim,
    repeat('C', 32), repeat('D', 16), p_version::smallint,
    clock_timestamp() + interval '1 hour'
  );
$$;

select ok(
  not has_function_privilege('authenticated', 'api.internal_meo_claim_instagram_refresh(uuid,uuid,text,smallint)', 'EXECUTE')
    and not has_function_privilege('anon', 'api.internal_meo_finish_instagram_refresh(uuid,uuid,uuid,text,text,smallint,timestamptz)', 'EXECUTE')
    and has_function_privilege('service_role', 'api.internal_meo_claim_instagram_refresh(uuid,uuid,text,smallint)', 'EXECUTE')
    and not has_table_privilege('service_role', 'private.meo_instagram_refresh_claims', 'SELECT'),
  'only service-role RPCs can touch Instagram refresh claims'
);

select throws_ok(
  $$select api.internal_meo_claim_instagram_refresh(
    '20000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000010',
    repeat('B', 16), 1::smallint
  )$$, 'P0001', 'STORE_ACCESS_DENIED',
  'another store owner cannot claim this Instagram credential'
);

create temp table instagram_refresh_fixture_claims (name text primary key, claim_id uuid);
insert into instagram_refresh_fixture_claims values ('original', pg_temp.claim_instagram(repeat('B', 16), 1));
select ok((select claim_id is not null from instagram_refresh_fixture_claims where name = 'original'), 'first request claims the observed Instagram credential');
select ok(pg_temp.claim_instagram(repeat('B', 16), 1) is null, 'second request cannot claim the same credential');
select ok(pg_temp.claim_instagram(repeat('Z', 16), 1) is null, 'a different IV cannot claim the credential');

select throws_ok(
  $$select api.internal_meo_refresh_connection(
    '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000010',
    'instagram', repeat('C', 32), repeat('D', 16), 2::smallint,
    clock_timestamp() + interval '1 hour'
  )$$, 'P0001', 'INSTAGRAM_REFRESH_CLAIM_REQUIRED',
  'the older update RPC cannot bypass the Instagram claim'
);

-- Simulate new credentials from an authorized reconnect during the first refresh.
update private.meo_provider_connections
set credential_ciphertext = repeat('E', 32), credential_iv = repeat('F', 16),
    key_version = 2, external_account_id = 'reconnected-fixture-account'
where store_id = '20000000-0000-4000-8000-000000000010' and provider = 'instagram';

insert into instagram_refresh_fixture_claims values ('reconnected', pg_temp.claim_instagram(repeat('F', 16), 2));
select ok((select claim_id is not null from instagram_refresh_fixture_claims where name = 'reconnected'), 'a reconnect can claim its own credential immediately');
select is(pg_temp.finish_instagram((select claim_id from instagram_refresh_fixture_claims where name = 'original'), 2), false, 'late refresh cannot overwrite the new account');
select is(pg_temp.finish_instagram((select claim_id from instagram_refresh_fixture_claims where name = 'reconnected'), 1), false, 'older active key cannot replace a newer credential');

insert into instagram_refresh_fixture_claims values ('expiring', pg_temp.claim_instagram(repeat('F', 16), 2));
update private.meo_instagram_refresh_claims set expires_at = '-infinity'
where store_id = '20000000-0000-4000-8000-000000000010';
select is(pg_temp.finish_instagram((select claim_id from instagram_refresh_fixture_claims where name = 'expiring'), 2), false, 'expired lease cannot store an OAuth result');
insert into instagram_refresh_fixture_claims values ('current', pg_temp.claim_instagram(repeat('F', 16), 2));
select is(pg_temp.finish_instagram((select claim_id from instagram_refresh_fixture_claims where name = 'current'), 2), true, 'new request can finish after the old lease expires');

select is(
  (select external_account_id from private.meo_provider_connections where store_id = '20000000-0000-4000-8000-000000000010' and provider = 'instagram'),
  'reconnected-fixture-account',
  'refresh does not modify the reconnection account metadata'
);

update private.meo_provider_connections set expires_at = clock_timestamp() + interval '1 minute'
where store_id = '20000000-0000-4000-8000-000000000010' and provider = 'instagram';
insert into instagram_refresh_fixture_claims values ('disconnected', pg_temp.claim_instagram(repeat('D', 16), 2));
delete from private.meo_provider_connections
where store_id = '20000000-0000-4000-8000-000000000010' and provider = 'instagram';
select is(pg_temp.finish_instagram((select claim_id from instagram_refresh_fixture_claims where name = 'disconnected'), 2), false, 'disconnected credentials cannot be restored by a late refresh');
select is((select count(*) from private.meo_instagram_refresh_claims where store_id = '20000000-0000-4000-8000-000000000010'), 0::bigint, 'disconnect removes any outstanding claim');

select * from finish();
rollback;
