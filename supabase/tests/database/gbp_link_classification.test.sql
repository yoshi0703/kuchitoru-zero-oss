begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, api, private;
select no_plan();

-- The Edge regression imports these same cases. URLs are local test strings only.
create temp view gbp_url_cases as
select * from jsonb_to_recordset($gbp_url_cases$
[
  {"label":"web search","url":"https://www.google.com/search?q=sushi","kind":null},
  {"label":"search.google.com search","url":"https://search.google.com/search?q=writereview","kind":null},
  {"label":"Maps keyword path","url":"https://www.google.com/maps/search/ramen/@35,139,15z","kind":null},
  {"label":"legacy Maps keyword query","url":"https://maps.google.com/maps?q=ramen","kind":null},
  {"label":"Japan Maps keyword query","url":"https://maps.google.co.jp/?q=ramen","kind":null},
  {"label":"Maps directions","url":"https://www.google.com/maps/dir/Station/Library","kind":null},
  {"label":"Maps empty place route","url":"https://www.google.com/maps/place/?q=ramen","kind":null},
  {"label":"Maps place path","url":"https://www.google.com/maps/place/Sample+Shop/@35,139,15z","kind":"listing"},
  {"label":"Maps selected place ID","url":"https://www.google.com/maps/search/?api=1&query=shop&query_place_id=ChIJ_fixture","kind":"listing"},
  {"label":"Maps explicit place ID","url":"https://www.google.com/maps/place/?q=place_id%3AChIJ_fixture","kind":"listing"},
  {"label":"Maps CID","url":"https://maps.google.co.jp/?cid=1234567890","kind":"listing"},
  {"label":"Maps short link","url":"https://maps.app.goo.gl/Fixture","kind":"opaque"},
  {"label":"legacy Maps short link","url":"https://goo.gl/maps/Fixture","kind":"opaque"},
  {"label":"encoded legacy Maps short link","url":"https://GOO.GL:443/m%61ps/Test_123/?fixture=1","kind":"opaque"},
  {"label":"generic goo.gl short link","url":"https://goo.gl/Fixture","kind":null},
  {"label":"legacy Maps link lookalike","url":"https://goo.gl.example.test/maps/Fixture","kind":null},
  {"label":"GBP business short name","url":"https://g.page/fixture","kind":"listing"},
  {"label":"GBP review shortcut","url":"https://g.page/r/Fixture_123/review","kind":"listing"},
  {"label":"GBP location","url":"https://business.google.com/locations/123456","kind":"listing"},
  {"label":"Google Business landing page","url":"https://business.google.com/","kind":null},
  {"label":"review default port and form encoding","url":"https://SEARCH.GOOGLE.COM:0443/local/writereview/?x=1&place%69d=abc%2B123#comment","kind":"listing"},
  {"label":"encoded path and Unicode whitespace","url":"\u00a0https://search.google.com/%2e/local/cache/%2E%2e/writ%65review?placeid=%E3%80%80abc123%C2%A0\u3000","kind":"listing","normalized":"https://search.google.com/local/writereview?placeid=abc123"},
  {"label":"encoded host and URL line whitespace","url":"\thttps://%73earch.google.com/lo\ncal/writereview?placeid=%09abc123%0d\r","kind":"listing","normalized":"https://search.google.com/local/writereview?placeid=abc123"},
  {"label":"review backslash path","url":"https://search.google.com\\local\\writereview?placeid=abc123","kind":"listing"},
  {"label":"reserved path stays encoded","url":"https://search.google.com/local%2Fwritereview?placeid=abc123","kind":null},
  {"label":"encoded dot segment leaves review route","url":"https://search.google.com/local/writereview/%2e%2e/search?placeid=abc123","kind":null},
  {"label":"invalid first duplicate stays invalid","url":"https://search.google.com/local/writereview?placeid=bad!&placeid=abc123","kind":null},
  {"label":"invalid UTF-8 query remains invalid","url":"https://search.google.com/local/writereview?placeid=%E3abc123&placeid=abc123","kind":null},
  {"label":"explicit nondefault port","url":"https://search.google.com:444/local/writereview?placeid=abc123","kind":null},
  {"label":"credentialed URL","url":"https://synthetic@search.google.com/local/writereview?placeid=abc123","kind":null},
  {"label":"lookalike host","url":"https://www.google.com.example.test/maps/place/Shop","kind":null}
]
$gbp_url_cases$::jsonb) as cases(label text, url text, kind text, normalized text);

select is(private.gbp_url_kind(url), kind, label) from gbp_url_cases;

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
) values (
  '00000000-0000-0000-0000-000000000000', 'b3000000-0000-4000-8000-000000000001',
  'authenticated', 'authenticated', 'b3-owner@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
), (
  '00000000-0000-0000-0000-000000000000', 'b3000000-0000-4000-8000-000000000002',
  'authenticated', 'authenticated', 'b3-requester@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
);

insert into api.stores (id, owner_id, owner_store_slot, public_slug, name, status)
values
  ('b3000000-0000-4000-8000-000000000010', 'b3000000-0000-4000-8000-000000000001', 1, 'b3-policy-primary', 'Primary fixture', 'draft'),
  ('b3000000-0000-4000-8000-000000000020', 'b3000000-0000-4000-8000-000000000001', 2, 'b3-policy-other-store', 'Other fixture', 'draft');

create temp view fixture_stores as
  select id, owner_id from api.stores where public_slug in ('b3-policy-primary', 'b3-policy-other-store');
create temp view fixture as
  select 'b3000000-0000-4000-8000-000000000010'::uuid as store_id,
    'b3000000-0000-4000-8000-000000000020'::uuid as other_store_id,
    'b3000000-0000-4000-8000-000000000001'::uuid as actor_id,
    (select url from gbp_url_cases where label = 'encoded path and Unicode whitespace') as review_url,
    (select url from gbp_url_cases where label = 'Maps keyword path') as maps_search,
    (select url from gbp_url_cases where label = 'Maps place path') as maps_place,
    (select url from gbp_url_cases where label = 'Maps short link') as shortcut,
    (select url from gbp_url_cases where label = 'legacy Maps short link') as legacy_shortcut;

insert into private.meo_review_inbox (store_id, provider, rating)
select store.id, provider, 4 from fixture_stores store
cross join (values ('manual'), ('google_business')) providers(provider);

insert into private.zero_meo_change_requests (organization_id, store_id, resource, action, record_id, payload, requested_by)
select workspace.organization_id, review.store_id, 'reviews', 'update', review.id,
  jsonb_build_object('reply', 'Synthetic ' || review.provider), store.owner_id
from private.meo_review_inbox review
join fixture_stores store on store.id = review.store_id
join private.zero_meo_store_workspaces workspace on workspace.store_id = review.store_id;

insert into private.zero_meo_change_requests (organization_id, store_id, resource, action, record_id, payload, requested_by)
select workspace.organization_id, fixture.store_id, 'reviews', 'update', 'b3000000-0000-4000-8000-000000000099',
  '{"reply":"Synthetic unknown"}', fixture.actor_id
from fixture join private.zero_meo_store_workspaces workspace on workspace.store_id = fixture.store_id;

insert into private.meo_media_assets (id, store_id, storage_path, media_type, mime_type, safe_metadata)
values
  ('b3000000-0000-4000-8000-0000000000a1','b3000000-0000-4000-8000-000000000010','known-photo','image','image/jpeg','{"source":"google_business"}'),
  ('b3000000-0000-4000-8000-0000000000b1','b3000000-0000-4000-8000-000000000010','local-photo','image','image/jpeg','{"source":"manual"}'),
  ('b3000000-0000-4000-8000-0000000000c1','b3000000-0000-4000-8000-000000000020','other-photo','image','image/jpeg','{"source":"google_business"}');

insert into private.zero_meo_change_requests (organization_id, store_id, resource, action, payload, requested_by)
select workspace.organization_id, store.id, 'posts', 'create', '{
  "summary":"Keep first-party copy",
  "details":{"note":"Keep first-party detail"},
  "media_asset_ids":[
    "{B3000000-0000-4000-8000-0000000000A1}",
    "b3000000-0000-4000-8000-0000000000b1",
    "b3000000-0000-4000-8000-0000000000c1",
    "b3000000-0000-4000-8000-0000000000a1"
  ]
}', store.owner_id from fixture_stores store
join private.zero_meo_store_workspaces workspace on workspace.store_id = store.id;

insert into private.zero_meo_change_requests (
  organization_id, store_id, resource, action, payload, status, requested_by, request_reason,
  reviewed_by, reviewed_at, review_note, applied_at, updated_by
)
select pending.organization_id, pending.store_id, pending.resource, pending.action, pending.payload,
  history.status, 'b3000000-0000-4000-8000-000000000002', 'Synthetic change request',
  store.owner_id, '2026-08-01T10:00:00Z', 'Keep decision note',
  case when history.status = 'applied' then '2026-08-01T10:05:00Z'::timestamptz end, store.owner_id
from private.zero_meo_change_requests pending
join fixture_stores store on store.id = pending.store_id
cross join (values ('applied'), ('approved'), ('rejected'), ('cancelled'), ('failed')) history(status)
where pending.resource = 'posts' and pending.status = 'pending';

create temp table original_post_history as
select request.id, request.store_id, to_jsonb(request) as data
from private.zero_meo_change_requests request join fixture_stores store on store.id = request.store_id
where request.resource = 'posts' and request.status <> 'pending';

insert into private.meo_aio_citation_entries (store_id, source_name, source_type, url, notes)
select store.id, citation.label, 'directory', citation.url, 'Keep independent note'
from fixture_stores store cross join fixture
cross join lateral (values
  ('Google Maps', fixture.maps_search), ('Explicit place', fixture.maps_place),
  ('Review link', private.gbp_trim_url_whitespace(fixture.review_url)), ('Short link', fixture.shortcut),
  ('Legacy short link', fixture.legacy_shortcut)
) citation(label, url);

insert into private.meo_aio_observations (store_id, prompt, engine, mentioned, notes, cited_urls, observed_at)
select store.id, 'Synthetic prompt', 'other', true, 'Keep observation note',
  array[fixture.review_url, fixture.maps_search, fixture.shortcut, fixture.legacy_shortcut, fixture.maps_place], now()
from fixture_stores store cross join fixture;

insert into private.zero_meo_change_requests (organization_id, store_id, resource, action, payload, requested_by)
select workspace.organization_id, store.id, 'aio_observations', 'create',
  jsonb_build_object('prompt','Synthetic request', 'engine','other', 'mentioned',true,
    'cited_urls', array[fixture.review_url, fixture.maps_search, fixture.shortcut, fixture.legacy_shortcut, fixture.maps_place]), store.owner_id
from fixture_stores store
join private.zero_meo_store_workspaces workspace on workspace.store_id = store.id
cross join fixture;

insert into private.zero_meo_change_requests (organization_id, store_id, resource, action, payload, requested_by)
select workspace.organization_id, store.id, 'aio_citations', 'create',
  jsonb_build_object('source_name', 'Legacy short link', 'source_type', 'directory', 'url', fixture.legacy_shortcut),
  store.owner_id
from fixture_stores store
join private.zero_meo_store_workspaces workspace on workspace.store_id = store.id
cross join fixture;

select is(api.internal_zero_meo_list(fixture.actor_id, fixture.store_id, 'aio_citations') -> 'items' -> 0 ->> 'url',
  fixture.maps_search, 'Maps keyword citation remains visible even with a Maps source label') from fixture;
select is(jsonb_array_length(api.internal_zero_meo_list(fixture.actor_id, fixture.store_id, 'aio_citations') -> 'items'),
  1, 'encoded review, explicit listing, and opaque shortcut are hidden from the citation list') from fixture;
select is(api.internal_zero_meo_list(fixture.actor_id, fixture.store_id, 'aio_observations') -> 'items' -> 0 -> 'cited_urls',
  to_jsonb(array[fixture.maps_search]), 'observation readback preserves only the ordinary Maps search') from fixture;
select is((select item -> 'payload' -> 'cited_urls'
    from jsonb_array_elements(api.internal_zero_meo_list(fixture.actor_id, fixture.store_id, 'change_requests') -> 'items') item
    where item ->> 'resource' = 'aio_observations'),
  to_jsonb(array[fixture.maps_search]), 'change request readback hides the encoded review and opaque shortcut') from fixture;
select is((select count(*)
    from jsonb_array_elements(api.internal_zero_meo_list(fixture.actor_id, fixture.store_id, 'change_requests') -> 'items') item
    where item ->> 'resource' = 'aio_citations'),
  0::bigint, 'legacy Maps short link is quarantined in citation change-request readback') from fixture;

select lives_ok(format('select api.internal_meo_erase_gbp_data(%L,%L)', actor_id, store_id), 'erasure succeeds') from fixture;
select lives_ok(format('select api.internal_meo_erase_gbp_data(%L,%L)', actor_id, store_id), 'erasure is repeatable') from fixture;

select is((select array_agg(payload ->> 'reply' order by payload ->> 'reply') from private.zero_meo_change_requests
    where store_id = fixture.store_id and resource = 'reviews'),
  array['Synthetic manual', 'Synthetic unknown'], 'erasure retains manual and unclassifiable review requests') from fixture;
select is((select array_agg(provider) from private.meo_review_inbox where store_id = fixture.store_id),
  array['manual'], 'only the known GBP review is erased') from fixture;
select is((select payload from private.zero_meo_change_requests
    where store_id = fixture.store_id and resource = 'posts' and status = 'pending'),
  '{"summary":"Keep first-party copy","details":{"note":"Keep first-party detail"},"media_asset_ids":[
    "b3000000-0000-4000-8000-0000000000b1","b3000000-0000-4000-8000-0000000000c1"
  ]}'::jsonb, 'pending post retains its text and remaining media in order') from fixture;
-- The shared updated_at trigger records the payload edit; approval metadata is stable.
select is(
  (select jsonb_agg(to_jsonb(request) - 'updated_at' order by original.id)
    from original_post_history original join private.zero_meo_change_requests request using (id)
    where original.store_id = fixture.store_id),
  (select jsonb_agg(jsonb_set(original.data - 'updated_at', '{payload,media_asset_ids}',
    '["b3000000-0000-4000-8000-0000000000b1","b3000000-0000-4000-8000-0000000000c1"]') order by original.id)
    from original_post_history original where original.store_id = fixture.store_id),
  'historical post requests retain their text, other media, status, and approval metadata') from fixture;
select is(
  (select jsonb_agg(to_jsonb(request) order by original.id)
    from original_post_history original join private.zero_meo_change_requests request using (id)
    where original.store_id = fixture.other_store_id),
  (select jsonb_agg(original.data order by original.id)
    from original_post_history original where original.store_id = fixture.other_store_id),
  'historical post requests in another store remain unchanged') from fixture;
select is((select array_agg(source_name order by source_name) from private.meo_aio_citation_entries where store_id = fixture.store_id),
  array['Google Maps', 'Legacy short link', 'Short link'], 'erasure retains the ordinary Maps citation and both unresolved shortcuts') from fixture;
select is((select cited_urls from private.meo_aio_observations where store_id = fixture.store_id),
  array[fixture.maps_search, fixture.shortcut, fixture.legacy_shortcut], 'erasure strips identified URLs and retains opaque observation references') from fixture;
select is((select payload -> 'cited_urls' from private.zero_meo_change_requests
    where store_id = fixture.store_id and resource = 'aio_observations'),
  to_jsonb(array[fixture.maps_search, fixture.shortcut, fixture.legacy_shortcut]), 'erasure trims the request and retains its opaque references in storage') from fixture;
select is((select payload ->> 'url' from private.zero_meo_change_requests
    where store_id = fixture.store_id and resource = 'aio_citations'),
  fixture.legacy_shortcut, 'erasure retains the opaque legacy link in citation request storage') from fixture;
select ok(
  (select count(*) = 2 from private.zero_meo_change_requests where store_id = fixture.other_store_id and resource = 'reviews')
  and (select count(*) = 2 from private.meo_review_inbox where store_id = fixture.other_store_id)
  and (select jsonb_array_length(payload -> 'media_asset_ids') = 4 from private.zero_meo_change_requests
    where store_id = fixture.other_store_id and resource = 'posts' and status = 'pending')
  and (select count(*) = 5 from private.meo_aio_citation_entries where store_id = fixture.other_store_id)
  and (select cardinality(cited_urls) = 5 from private.meo_aio_observations where store_id = fixture.other_store_id)
  and (select count(*) = 1 from private.meo_media_assets where store_id = fixture.other_store_id),
  'related reviews, requests, media, and citations in another store remain intact') from fixture;

select * from finish();
rollback;
