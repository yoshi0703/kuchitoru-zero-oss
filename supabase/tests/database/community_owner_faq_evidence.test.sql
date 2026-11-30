begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

insert into auth.users (id, aud, role, email, email_confirmed_at, is_anonymous)
values
  ('fc000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'synthetic-faq-owner@example.test', now(), false),
  ('fc000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'synthetic-faq-analyst@example.test', now(), false),
  ('fc000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'synthetic-faq-outsider@example.test', now(), false);
insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, status, website_url)
values
  ('fc000000-0000-4000-8000-000000000010', 'fc000000-0000-4000-8000-000000000001',
    1, 'synthetic-faq-own', 'Synthetic shop', 'draft', 'https://shop.example.test/store'),
  ('fc000000-0000-4000-8000-000000000020', 'fc000000-0000-4000-8000-000000000003',
    1, 'synthetic-faq-other', 'Synthetic other shop', 'draft', 'https://other.example.test/store');
insert into private.zero_meo_store_members (organization_id, store_id, user_id, role)
select organization_id, store_id, 'fc000000-0000-4000-8000-000000000002', 'analyst'
from private.zero_meo_store_workspaces where store_id = 'fc000000-0000-4000-8000-000000000010';

create function pg_temp.read_faq(
  p_actor uuid default 'fc000000-0000-4000-8000-000000000001',
  p_store uuid default 'fc000000-0000-4000-8000-000000000010'
) returns jsonb language sql as $$
  select api.internal_meo_local_audit_faq_inputs(p_actor, p_store);
$$;

create function pg_temp.save_faq(
  p_actor uuid default 'fc000000-0000-4000-8000-000000000001',
  p_store uuid default 'fc000000-0000-4000-8000-000000000010',
  p_source text default 'https://shop.example.test/faq',
  p_attested boolean default true,
  p_request text default 'b'
) returns jsonb language sql as $$
  select api.internal_meo_local_audit_faq_save(
    p_actor, p_store, null, '{}', '{"@type":"FAQPage"}', false, p_attested,
    null, repeat('a', 64), repeat(p_request, 64),
    jsonb_build_object('sourceUrl', p_source, 'question', 'Where is the entrance?', 'answer', 'Use Oak Street.')
  );
$$;

select ok(not has_function_privilege('anon', 'api.internal_meo_local_audit_faq_inputs(uuid,uuid)', 'execute'),
  'anonymous clients cannot read FAQ evidence directly');
select ok(not has_function_privilege('authenticated',
  'api.internal_meo_local_audit_faq_save(uuid,uuid,uuid,jsonb,jsonb,boolean,boolean,timestamptz,text,text,jsonb)', 'execute'),
  'authenticated clients cannot spoof the actor in the FAQ RPC');
select ok(not has_column_privilege('authenticated', 'private.meo_local_audit_first_party', 'faq_evidence', 'select'),
  'FAQ data remains server-only');

set local role service_role;

select is(pg_temp.read_faq() #>> '{record,faq}', null::text, 'new store has no FAQ evidence');
select throws_ok($$ select pg_temp.save_faq(p_actor => 'fc000000-0000-4000-8000-000000000002') $$,
  'P0001', 'AUDIT_OWNER_REQUIRED', 'store analysts cannot write FAQ evidence');
select throws_ok($$ select pg_temp.save_faq(p_store => 'fc000000-0000-4000-8000-000000000020') $$,
  'P0001', 'STORE_ACCESS_DENIED', 'owner cannot attest for a different tenant');
select throws_ok($$ select pg_temp.read_faq(p_actor => 'fc000000-0000-4000-8000-000000000003') $$,
  'P0001', 'STORE_ACCESS_DENIED', 'outsider cannot read FAQ evidence');
select throws_ok($$ select pg_temp.save_faq(p_attested => false) $$,
  'P0001', 'AUDIT_ATTESTATION_REQUIRED', 'owner must explicitly attest');
select throws_ok($$ select pg_temp.save_faq(p_source => 'https://other.example.test/faq') $$,
  'P0001', 'INVALID_AUDIT_INPUTS', 'other-store website is ineligible');
select is(pg_temp.read_faq()->>'record', null::text, 'ineligible source rolls back the entire audit write');

create temp table faq_saved as select pg_temp.save_faq() as result;
select is((select result #>> '{record,faq,sourceUrl}' from faq_saved),
  'https://shop.example.test/faq', 'own registered origin qualifies');
select is(pg_temp.read_faq() #>> '{record,faq,answer}', 'Use Oak Street.', 'owner evidence is persisted');
select is(pg_temp.read_faq() #>> '{record,provenance,source}', 'owner_attested_audit', 'FAQ inherits audit provenance');
select ok((pg_temp.read_faq() #>> '{record,provenance,timestamp}')::timestamptz is not null,
  'record has the database attestation timestamp');
select is(pg_temp.save_faq() #> '{record}', (select result->'record' from faq_saved),
  'identical replay preserves the evidence and timestamp');
select throws_ok($$ select pg_temp.save_faq(p_request => 'c') $$,
  'P0001', 'IDEMPOTENCY_KEY_REUSED', 'same key with changed inputs fails');
select is(pg_temp.read_faq('fc000000-0000-4000-8000-000000000003', 'fc000000-0000-4000-8000-000000000020') #>> '{record,faq}',
  null::text, 'evidence is never reused in the other store');

update api.stores set website_url = 'https://changed.example.test'
where id = 'fc000000-0000-4000-8000-000000000010';
select is(pg_temp.read_faq() #>> '{record,faq}', null::text, 'registered origin change makes old evidence unavailable');
select is(pg_temp.save_faq() #>> '{record,faq}', null::text, 'a replay cannot revive an ineligible source');

update api.stores set website_url = 'https://shop.example.test/store'
where id = 'fc000000-0000-4000-8000-000000000010';
select api.internal_meo_local_audit_save(
  'fc000000-0000-4000-8000-000000000001', 'fc000000-0000-4000-8000-000000000010',
  (select (result #>> '{record,revision}')::uuid from faq_saved), '{}', null, false, true,
  null, repeat('c', 64), repeat('d', 64)
) is not null as saved_without_faq;
select is(pg_temp.read_faq() #>> '{record,faq}', null::text, 'saving without FAQ removes the prior comparison');

select * from finish();
rollback;
