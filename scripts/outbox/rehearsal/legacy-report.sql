-- This runs against Stream C v1 before its persistent reports migration.
insert into auth.users (id, email, email_confirmed_at) values
  ('e1000000-0000-4000-8000-000000000001', 'outbox-rehearsal@example.test', clock_timestamp());
insert into api.stores (id, owner_id, public_slug, name, status, published_at, google_review_url) values
  ('e1000000-0000-4000-8000-000000000002', 'e1000000-0000-4000-8000-000000000001',
    'outbox-rehearsal-fixture', 'Synthetic outbox rehearsal', 'published', clock_timestamp(),
    'https://rehearsal.example.test/reviews');
insert into private.store_survey_revisions (store_id, revision, config_json, source)
select id, (survey_config_json ->> 'revision')::integer, survey_config_json, 'preset'
from api.stores where id = 'e1000000-0000-4000-8000-000000000002';
insert into auth.sessions (id, user_id) values
  ('e1000000-0000-4000-8000-000000000005', 'e1000000-0000-4000-8000-000000000001');

set role service_role;
do $$
declare
  v_result jsonb;
begin
  if api.internal_developer_api_admin_v1(
    'e1000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000005', 'create',
    '{"label":"Disposable report fixture","locationIds":["e1000000-0000-4000-8000-000000000002"],
      "scopes":["proposals:write","reports:write"]}', repeat('b', 64), repeat('a', 64)
  ) ->> 'issued' is distinct from 'true' then
    raise exception 'Synthetic token issuance failed';
  end if;
  v_result := api.internal_developer_api_request_v1(
    repeat('a', 64), 'create_report',
    '{"locationId":"e1000000-0000-4000-8000-000000000002","kind":"location_status"}',
    repeat('f', 64)
  );
  if not (v_result ? 'data') or (v_result -> 'data') ? 'id' then
    raise exception 'Expected a pre-upgrade report snapshot without an ID';
  end if;
end;
$$;
reset role;
