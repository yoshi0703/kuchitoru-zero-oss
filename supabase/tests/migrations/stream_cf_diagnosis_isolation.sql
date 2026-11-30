-- Run after the Stream C/F migration overlay in a disposable local database.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select plan(6);

insert into auth.users (id, email, is_anonymous)
values ('cf000000-0000-4000-8000-000000000001', 'shared-diagnosis@example.test', false);
insert into auth.sessions (id, user_id)
values ('cf000000-0000-4000-8000-000000000002', 'cf000000-0000-4000-8000-000000000001');
insert into api.stores (id, owner_id, public_slug, name, website_url)
values ('cf000000-0000-4000-8000-000000000003', 'cf000000-0000-4000-8000-000000000001',
  'shared-diagnosis-overlay', 'Synthetic store', 'https://overlay.example');

select is(api.internal_meo_local_audit_save(
  'cf000000-0000-4000-8000-000000000001', 'cf000000-0000-4000-8000-000000000003', null,
  '{"name":"F-only owner attestation"}', '{"@type":"LocalBusiness","name":"F-only JSON-LD"}',
  false, true, null, repeat('9', 64), repeat('a', 64)
)#>>'{record,nap,name}', 'F-only owner attestation', 'the F owner audit can reuse its existing observation');

insert into private.meo_gbp_profiles (store_id, profile, source)
values ('cf000000-0000-4000-8000-000000000003', '{"name":"GBP-only source"}', 'google_business');
insert into private.meo_rank_observations (
  store_id, keyword, normalized_keyword, own_place_id, own_position, source, observed_at
) values (
  'cf000000-0000-4000-8000-000000000003', 'Manual Google rank', 'manual google rank',
  'synthetic_place_id', 3, 'manual', now()
);

create temporary table preview as
select api.internal_developer_api_diagnosis_v1(
  'cf000000-0000-4000-8000-000000000001', 'cf000000-0000-4000-8000-000000000002',
  'cf000000-0000-4000-8000-000000000003'
)->'data' as payload;
select ok((select not ((payload->'audit') ? 'evidence') and (payload->'audit'->>'unknown')::boolean from preview),
  'the shared diagnosis has no C evidence until an eligible C observation exists');
select ok((select payload::text !~ 'F-only|GBP-only|Manual Google rank' from preview),
  'the shared Web projection excludes F observations, GBP and manual Google rankings');

select is(api.internal_developer_api_admin_v1(
  'cf000000-0000-4000-8000-000000000001', 'cf000000-0000-4000-8000-000000000002', 'create',
  '{"label":"Overlay fixture","locationIds":["cf000000-0000-4000-8000-000000000003"],"scopes":["audit:read","rankings:read"]}',
  repeat('b', 64), repeat('c', 64)
)->>'issued', 'true', 'the owner can mint a scoped token with the F schema installed');
select is(
  (api.internal_developer_api_request_v1(repeat('c', 64), 'audit',
    '{"locationId":"cf000000-0000-4000-8000-000000000003"}', null)->'data') - array['timestamp','updatedAt'],
  (select (payload->'audit') - array['timestamp','updatedAt'] from preview),
  'the REST audit and Web preview still agree with F installed');
select is(api.internal_developer_api_request_v1(repeat('c', 64), 'rankings',
  '{"locationId":"cf000000-0000-4000-8000-000000000003","limit":10}', null)->'data',
  '[]'::jsonb, 'the manual Google observation is outside the Developer API ranking projection');

select * from finish();
rollback;
