begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
)
select '00000000-0000-0000-0000-000000000000', actor.id, 'authenticated', 'authenticated',
  actor.email, '', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
from (values
  ('b2000000-0000-4000-8000-000000000001'::uuid, 'b2-owner@example.test'),
  ('b2000000-0000-4000-8000-000000000002'::uuid, 'b2-requester@example.test')
) actor(id, email);

insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, status)
values
  ('b2000000-0000-4000-8000-000000000010', 'b2000000-0000-4000-8000-000000000001', 1, 'b2-policy-primary', 'Primary fixture', 'draft'),
  ('b2000000-0000-4000-8000-000000000020', 'b2000000-0000-4000-8000-000000000001', 2, 'b2-policy-other-store', 'Other fixture', 'draft');

create temp view b2_stores as
  select id, owner_id from api.stores where public_slug in ('b2-policy-primary', 'b2-policy-other-store');
create temp view b2_fixture as
  select 'b2000000-0000-4000-8000-000000000010'::uuid as store_id,
    'b2000000-0000-4000-8000-000000000001'::uuid as actor_id,
    'https://SEARCH.GOOGLE.COM:443/local/writereview/?x=1&place%69d=abc%2B123#review'::text as gbp_url,
    'https://search.google.com/search?q=opening+hours'::text as search_url;

insert into private.meo_insight_snapshots (store_id, period_start, period_end, source, input_method, metrics)
select store.id, '2026-07-01', '2026-07-02', item.source, item.method, item.metrics
from b2_stores store cross join (values
  ('google_business', 'provider', '{"views":55}'::jsonb),
  ('manual', 'manual', '{"views":7}'::jsonb)
) item(source, method, metrics);

create temp view b2_diagnosis as
select jsonb_build_object('score', 42, 'checks', jsonb_agg(jsonb_build_object(
  'id', marker, 'title', 'Synthetic title', 'status', 'good',
  'summary', 'Synthetic detail', 'nextAction', null))) as content
from unnest(array[
  'category', 'description', 'hours', 'media', 'phone', 'posts', 'recent-reviews', 'review-replies', 'website'
]) as marker;

insert into private.meo_manual_health_diagnoses (store_id, key_hash, request_hash, result_json)
select store.id, repeat('1', 64), repeat('2', 64), fixture.content
from b2_stores store cross join b2_diagnosis fixture;

with usage as (
  insert into private.service_usage (
    store_id, operation_id, service, operation, usage_unit, units, credential_source, status, usage_date
  )
  select store.id, gen_random_uuid(), 'google_business_api', 'google_health_read', 'provider_call', 1,
    'native', 'succeeded', current_date from b2_stores store
  returning id, operation_id, store_id
)
insert into private.meo_health_diagnoses (
  usage_id, operation_id, store_id, key_hash, request_hash, status, result_json, lease_expires_at, completed_at
)
select usage.id, usage.operation_id, usage.store_id, repeat('a', 64), repeat('b', 64),
  'succeeded', fixture.content, now(), now() from usage cross join b2_diagnosis fixture;

insert into private.meo_ai_draft_reservations (
  store_id, key_hash, request_hash, usage_date, credential_source, status,
  denial_count, provider, model, error_code, result_json, settled_at
)
select store.id, fixture.key_hash, fixture.request_hash, current_date, 'owner_provider', fixture.status,
  fixture.denials, fixture.provider, fixture.model, fixture.error, fixture.result,
  case when fixture.provider is not null then now() end
from b2_stores store cross join (values
  (repeat('3', 64), repeat('4', 64), 'succeeded', 0, 'openai', 'synthetic', null,
    '{"reply":"First-party or unclassified","source":"owner_provider","requiresReview":true}'::jsonb),
  (repeat('5', 64), repeat('6', 64), 'failed', 0, 'openai', 'synthetic', 'TEST_FAILED', null),
  (null, null, 'denied', 1, null, null, 'TEST_LIMIT', null)
) fixture(key_hash, request_hash, status, denials, provider, model, error, result);

insert into private.meo_aio_observations (store_id, prompt, engine, mentioned, notes, cited_urls, observed_at)
select store.id, 'Original prompt', 'other', true, 'Sample first-party note',
  array[fixture.gbp_url, fixture.search_url, 'https://example.test/independent'],
  now() from b2_stores store cross join b2_fixture fixture;

insert into private.meo_aio_citation_entries (store_id, source_name, source_type, url, nap_snapshot)
select store.id, item.label, 'directory', item.url,
  case when item.label = 'Search listing' then
    jsonb_build_object('business_name', 'Independent business', 'website_url', fixture.gbp_url)
    else '{}'::jsonb end
from b2_stores store cross join b2_fixture fixture
cross join lateral (values ('Review directory', fixture.gbp_url), ('Search listing', fixture.search_url)) item(label, url);

insert into private.zero_meo_change_requests (organization_id, store_id, resource, action, payload, requested_by)
select workspace.organization_id, workspace.store_id, item.resource, 'create', item.payload, 'b2000000-0000-4000-8000-000000000002'
from private.zero_meo_store_workspaces workspace join b2_stores store on store.id = workspace.store_id
cross join b2_fixture fixture
cross join lateral (values
  ('insights', '{"source":"manual","period_start":"2026-07-01","period_end":"2026-07-02","metrics":{"views":7}}'::jsonb),
  ('insights', '{"source":"google_business","period_start":"2026-07-01","period_end":"2026-07-02","metrics":{"views":55}}'::jsonb),
  ('aio_observations', jsonb_build_object('prompt', 'Pending synthetic prompt', 'engine', 'other',
    'mentioned', true, 'notes', 'Pending synthetic note', 'cited_urls', array[fixture.gbp_url, fixture.search_url])),
  ('aio_citations', jsonb_build_object('source_name','Review directory','source_type','directory','url',fixture.gbp_url))
) item(resource, payload);

insert into private.meo_media_assets (id, store_id, storage_path, media_type, mime_type, safe_metadata)
values
  ('b2000000-0000-4000-8000-000000000031','b2000000-0000-4000-8000-000000000010','gbp-photo','image','image/jpeg','{"source":"google_business"}'),
  ('b2000000-0000-4000-8000-000000000032','b2000000-0000-4000-8000-000000000010','first-party-photo','image','image/jpeg','{"source":"manual"}'),
  ('b2000000-0000-4000-8000-000000000033','b2000000-0000-4000-8000-000000000020','another-gbp-photo','image','image/jpeg','{"source":"google_business"}'),
  ('b2000000-0000-4000-8000-000000000034','b2000000-0000-4000-8000-000000000010','unknown-photo','image','image/jpeg','{}');

insert into private.meo_post_drafts (id, store_id, summary, media_asset_ids)
values
  ('b2000000-0000-4000-8000-000000000041','b2000000-0000-4000-8000-000000000010','First-party copy with mixed attachments',
    array['b2000000-0000-4000-8000-000000000034','b2000000-0000-4000-8000-000000000031','b2000000-0000-4000-8000-000000000032']::uuid[]),
  ('b2000000-0000-4000-8000-000000000042','b2000000-0000-4000-8000-000000000020','Other store copy',
    array['b2000000-0000-4000-8000-000000000033']::uuid[]);

insert into private.meo_post_revisions (store_id, post_id, revision, content, revision_fingerprint)
select post.store_id, post.id, 1, jsonb_build_object('summary',post.summary,'media_asset_ids',post.media_asset_ids), repeat('c',64)
from private.meo_post_drafts post join b2_stores store on store.id = post.store_id;
insert into private.meo_post_revisions (store_id, post_id, revision, content, revision_fingerprint)
values ('b2000000-0000-4000-8000-000000000010','b2000000-0000-4000-8000-000000000041',2,
  '{"summary":"Older independent draft","media_asset_ids":["b2000000-0000-4000-8000-000000000032"]}', repeat('d',64));

insert into private.integration_receipts (store_id, action_type, provider, request_hash, outcome)
select store.id, 'review_reply', 'google_business', repeat('7',64), 'failed' from b2_stores store;

select ok(private.gbp_source_url(fixture.gbp_url) and not private.gbp_source_url(fixture.search_url),
  'classifier recognizes a specific normalized review URL without classifying ordinary search') from b2_fixture fixture;
select ok(not private.gbp_source_url('https://search.google.com/local/writereview?placeid=bad!&placeid=abc'),
  'the invalid first placeid is not replaced by a later duplicate');
select ok(not private.gbp_source_url('https://search.google.com.evil.test/local/writereview?placeid=abc'),
  'a lookalike host is not identified for erasure');
select is(api.internal_zero_meo_list(fixture.actor_id, fixture.store_id, 'aio_citations') -> 'items' -> 0 ->> 'url',
  fixture.search_url, 'citation list preserves ordinary search and suppresses the review link') from b2_fixture fixture;
select is(api.internal_zero_meo_list(fixture.actor_id, fixture.store_id, 'aio_citations') -> 'items' -> 0 -> 'nap_snapshot',
  '{"business_name":"Independent business"}'::jsonb, 'citation readback hides a GBP website without dropping first-party fields')
from b2_fixture fixture;
select is(api.internal_zero_meo_workspace_snapshot(fixture.actor_id, fixture.store_id) -> 'counts' ->> 'pending_changes',
  '1', 'snapshot excludes the review citation request and retains the projected observation request') from b2_fixture fixture;
select is(api.internal_zero_meo_list(fixture.actor_id, fixture.store_id, 'aio_observations') -> 'items' -> 0 -> 'cited_urls',
  to_jsonb(array[fixture.search_url, 'https://example.test/independent']), 'observation list redacts only GBP links') from b2_fixture fixture;
select is(api.internal_zero_meo_list(fixture.actor_id, fixture.store_id, 'change_requests') -> 'items' -> 0 -> 'payload',
  jsonb_build_object('prompt','Pending synthetic prompt','engine','other','mentioned',true,'notes','Pending synthetic note',
    'cited_urls',array[fixture.search_url]), 'pending observation readback redacts only GBP links') from b2_fixture fixture;

select throws_ok(format(
  'select api.internal_zero_meo_mutate(%L,%L,%L,%L,null,%L)',
  fixture.actor_id, fixture.store_id, 'aio_citations', 'create', jsonb_build_object('url',fixture.gbp_url)
), 'P0001','GBP_POLICY_DISABLED','direct citation write rejects a valid review link') from b2_fixture fixture;
select throws_ok(format(
  'select api.internal_zero_meo_mutate(%L,%L,%L,%L,null,%L)',
  fixture.actor_id, fixture.store_id, 'aio_citations', 'create',
  jsonb_build_object('url', fixture.search_url, 'nap_snapshot', jsonb_build_object('website_url', fixture.gbp_url))
), 'P0001','GBP_POLICY_DISABLED','a secondary citation website cannot store a review link') from b2_fixture fixture;
select throws_ok(format(
  'select api.internal_zero_meo_mutate(%L,%L,%L,%L,null,%L)',
  fixture.actor_id, fixture.store_id, 'aio_observations', 'create', jsonb_build_object('cited_urls',array[fixture.gbp_url])
), 'P0001','GBP_POLICY_DISABLED','direct observation write rejects a valid review link') from b2_fixture fixture;
select throws_ok(format(
  'select api.internal_zero_meo_mutate(%L,%L,%L,%L,null,%L)',
  fixture.actor_id, fixture.store_id, 'change_requests', 'create',
  jsonb_build_object('resource','aio_observations','action','create','payload',jsonb_build_object('cited_urls',array[fixture.gbp_url]))
), 'P0001','GBP_POLICY_DISABLED','an indirect observation change cannot insert a review link') from b2_fixture fixture;
select throws_ok(format(
  'select api.internal_zero_meo_mutate(%L,%L,%L,%L,%L)',
  fixture.actor_id, fixture.store_id, 'change_requests', 'approve', request.id
), 'P0001','GBP_POLICY_DISABLED','an existing request cannot write the review link before erasure')
from b2_fixture fixture join private.zero_meo_change_requests request on request.store_id = fixture.store_id
where request.resource = 'aio_observations';
select is(api.internal_zero_meo_mutate(fixture.actor_id, fixture.store_id, 'aio_observations', 'update', observation.id,
    '{"notes":"Updated first-party note"}') -> 'cited_urls',
  to_jsonb(array[fixture.search_url, 'https://example.test/independent']), 'updating an unrelated field returns a projected observation')
from b2_fixture fixture join private.meo_aio_observations observation on observation.store_id = fixture.store_id;

select lives_ok(format('select api.internal_meo_erase_gbp_data(%L,%L)', fixture.actor_id, fixture.store_id),
  'owner erasure succeeds') from b2_fixture fixture;
select lives_ok(format('select api.internal_meo_erase_gbp_data(%L,%L)', fixture.actor_id, fixture.store_id),
  'owner erasure can be repeated') from b2_fixture fixture;

select is((select jsonb_object_agg(source,metrics) from private.meo_insight_snapshots where store_id=fixture.store_id),
  '{"manual":{"views":7}}'::jsonb, 'only tagged GBP snapshots are erased') from b2_fixture fixture;
select is((select array_agg(payload ->> 'source') from private.zero_meo_change_requests
  where store_id=fixture.store_id and resource='insights'), array['manual'], 'manual insight requests stay quarantined')
from b2_fixture fixture;
select is((select result_json from private.meo_manual_health_diagnoses where store_id=fixture.store_id),
  diagnosis.content, 'manual diagnosis survives with its original result') from b2_fixture fixture cross join b2_diagnosis diagnosis;
select is((select status from private.meo_health_diagnoses where store_id=fixture.store_id and result_json is null),
  'expired', 'Google-connected diagnosis loses replay content and retains audit evidence') from b2_fixture fixture;
select is((select jsonb_object_agg(status,result_json) from private.meo_ai_draft_reservations where store_id=fixture.store_id),
  '{"denied":null,"failed":null,"succeeded":{"reply":"First-party or unclassified","source":"owner_provider","requiresReview":true}}'::jsonb,
  'BYOK records retain unclassified content and content-free audit records') from b2_fixture fixture;
select is((select count(*) from private.integration_receipts where store_id=fixture.store_id),
  1::bigint, 'content-free GBP receipt survives') from b2_fixture fixture;
select is((select array_agg(url) from private.meo_aio_citation_entries where store_id=fixture.store_id),
  array[fixture.search_url], 'identified review citation is erased and ordinary search survives') from b2_fixture fixture;
select is((select nap_snapshot from private.meo_aio_citation_entries where store_id=fixture.store_id),
  '{"business_name":"Independent business"}'::jsonb, 'erasure strips the secondary review URL and preserves the citation')
from b2_fixture fixture;
select is((select count(*) from private.zero_meo_change_requests where store_id=fixture.store_id and resource='aio_citations'),
  0::bigint, 'identified review citation request is erased') from b2_fixture fixture;
select is((select jsonb_build_object('prompt',prompt,'notes',notes,'urls',cited_urls) from private.meo_aio_observations where store_id=fixture.store_id),
  jsonb_build_object('prompt','Original prompt','notes','Updated first-party note','urls',array[fixture.search_url,'https://example.test/independent']),
  'observation erasure removes the GBP URL without mutating unrelated details') from b2_fixture fixture;
select is((select payload from private.zero_meo_change_requests where store_id=fixture.store_id and resource='aio_observations'),
  jsonb_build_object('prompt','Pending synthetic prompt','engine','other','mentioned',true,'notes','Pending synthetic note','cited_urls',array[fixture.search_url]),
  'observation request survives with the GBP URL removed') from b2_fixture fixture;
select is((select array_agg(storage_path order by storage_path) from private.meo_media_assets where store_id=fixture.store_id),
  array['first-party-photo','unknown-photo'], 'only identified GBP media are erased') from b2_fixture fixture;
select is((select media_asset_ids from private.meo_post_drafts where store_id=fixture.store_id),
  array['b2000000-0000-4000-8000-000000000034','b2000000-0000-4000-8000-000000000032']::uuid[],
  'draft keeps the order of unrelated media attachments') from b2_fixture fixture;
select is((select revision_fingerprint from private.meo_post_revisions where store_id=fixture.store_id and revision=2),
  repeat('d',64), 'untouched revision keeps its original fingerprint') from b2_fixture fixture;
select ok((select content -> 'media_asset_ids' = '["b2000000-0000-4000-8000-000000000034","b2000000-0000-4000-8000-000000000032"]'::jsonb
  and content ->> 'summary' = 'First-party copy with mixed attachments'
  and revision_fingerprint = encode(extensions.digest(convert_to(content::text,'UTF8'),'sha256'),'hex')
  from private.meo_post_revisions where store_id=fixture.store_id and revision=1),
  'changed revision removes the identified ID and rehashes the remaining content') from b2_fixture fixture;
select ok(
  (select count(*)=2 from private.meo_insight_snapshots where store_id='b2000000-0000-4000-8000-000000000020')
  and (select count(*)=4 from private.zero_meo_change_requests where store_id='b2000000-0000-4000-8000-000000000020')
  and (select count(*)=2 from private.meo_aio_citation_entries where store_id='b2000000-0000-4000-8000-000000000020')
  and (select fixture.gbp_url=any(cited_urls) from private.meo_aio_observations where store_id='b2000000-0000-4000-8000-000000000020')
  and (select status='succeeded' and result_json is not null from private.meo_health_diagnoses where store_id='b2000000-0000-4000-8000-000000000020')
  and (select count(*)=1 from private.meo_media_assets where store_id='b2000000-0000-4000-8000-000000000020')
  and (select revision_fingerprint=repeat('c',64) from private.meo_post_revisions where store_id='b2000000-0000-4000-8000-000000000020'),
  'erasure isolates another store even under the same owner') from b2_fixture fixture;

select * from finish();
rollback;
