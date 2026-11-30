begin;

-- Values below deliberately have no authoritative first-party webhook record.
insert into api.interview_sessions (id, store_id)
values ('e2000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000002');
insert into private.interview_session_secrets (session_id, store_id, session_token_hash, expires_at)
values ('e2000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000002',
  repeat('a', 64), now() + interval '10 minutes');
select api.internal_claim_consented_survey_v1(
  'e2000000-0000-4000-8000-000000000001',
  repeat('a', 64), repeat('b', 64), repeat('c', 64), repeat('d', 64),
  'survey', '{}',
  '{"schemaVersion":3,"answers":{"q_000000000001":{"type":"long_text","value":"Synthetic boundary note"}}}',
  5, null, '["Synthetic boundary note"]', 1, repeat('e', 64), 'q_000000000001', false
);
insert into api.interview_sessions (store_id, interview_complete)
values ('e1000000-0000-4000-8000-000000000002', false);
update api.interview_sessions set interview_complete = true where not interview_complete;

insert into private.meo_rank_observations (store_id, keyword, normalized_keyword, own_place_id, source, observed_at)
values
  ('e1000000-0000-4000-8000-000000000002', 'Synthetic rank', 'synthetic rank', 'synthetic_place', 'manual', now()),
  ('e1000000-0000-4000-8000-000000000002', 'Synthetic rank', 'synthetic rank', 'synthetic_place', 'owner_provider', now());
insert into private.meo_manual_health_diagnoses (store_id, key_hash, request_hash, result_json)
select 'e1000000-0000-4000-8000-000000000002', repeat('a', 64), repeat('b', 64),
  jsonb_build_object('score', 0, 'checks', jsonb_agg(jsonb_build_object(
    'id', id, 'title', id, 'status', 'unknown', 'summary', 'Synthetic', 'nextAction', null
  )))
from unnest(array[
  'category', 'description', 'hours', 'media', 'phone', 'posts',
  'recent-reviews', 'review-replies', 'website'
]) as checks(id);
insert into private.meo_export_requests (store_id, export_type, format, status, artifact_path)
values ('e1000000-0000-4000-8000-000000000002', 'insights', 'json', 'ready', 'synthetic/export.json');
insert into private.meo_post_drafts (id, store_id, summary)
values ('e2000000-0000-4000-8000-000000000002', 'e1000000-0000-4000-8000-000000000002', 'Synthetic post');
insert into private.meo_post_publication_events (store_id, post_id, revision, revision_fingerprint, outcome, provider_resource_name)
values ('e1000000-0000-4000-8000-000000000002', 'e2000000-0000-4000-8000-000000000002',
  1, repeat('a', 64), 'confirmed', 'synthetic-gbp-location/post');
insert into private.zero_meo_change_requests (organization_id, store_id, resource, action, payload, requested_by)
select organization_id, store_id, 'profile', 'save', '{"profile":{"description":"Synthetic"}}',
  'e1000000-0000-4000-8000-000000000001'
from private.zero_meo_store_workspaces where store_id = 'e1000000-0000-4000-8000-000000000002';

do $$
begin
  if exists (select 1 from private.outbox_events)
    or api.internal_outbox_claim() is not null
  then raise exception 'A migration exposed a legacy or undisclosed feedback producer'; end if;
end;
$$;
rollback;
