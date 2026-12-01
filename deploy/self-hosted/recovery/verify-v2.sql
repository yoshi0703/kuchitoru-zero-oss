begin;

-- Verify the real policies and comparison RPC as the regular signed-in actor.
set local role authenticated;
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-000000000001","session_id":"d0000000-0000-4100-8000-000000000001"}';

do $$
declare
  comparison jsonb := api.agency_comparison()->'items';
begin
  if (
    select array_agg(structured_answers_json #>> '{answers,q_000000000005,value}' order by id)
    from api.interview_sessions
  ) is distinct from array['おいしいコーヒー', 'Fresh cake']
     or jsonb_array_length(comparison) is distinct from 1
     or comparison->0->>'id' is distinct from 'd0000000-0000-4000-8000-000000000011'
     or comparison->0->'feedbackCount' is distinct from '1'::jsonb
     or comparison->0->'ratedCount' is distinct from '1'::jsonb
     or comparison->0->'averageRating' is distinct from '5'::jsonb then
    raise exception 'The owner must retain both responses while only the opted-in v2 rating qualifies for comparison';
  end if;
end
$$;

set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-000000000002","session_id":"d0000000-0000-4100-8000-000000000002"}';
do $$
declare comparison jsonb := api.agency_comparison()->'items';
begin
  if jsonb_array_length(comparison) is distinct from 1
     or comparison->0->>'id' is distinct from 'd0000000-0000-4000-8000-000000000012'
     or comparison->0->'feedbackCount' is distinct from '0'::jsonb then
    raise exception 'The other owner must only see store B and its unconsented response must not qualify';
  end if;
end
$$;

set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-000000000003","session_id":"d0000000-0000-4100-8000-000000000003"}';
do $$
declare comparison jsonb := api.agency_comparison()->'items';
begin
  if jsonb_array_length(comparison) is distinct from 1
     or comparison->0->>'id' is distinct from 'd0000000-0000-4000-8000-000000000011'
     or comparison->0->'feedbackCount' is distinct from '1'::jsonb then
    raise exception 'The admin role must see store A and the analyst role must not elevate store B';
  end if;
end
$$;

reset role;
set local role service_role;
do $$
begin
  if api.internal_withdraw_developer_survey_v1(repeat('c', 64)) is not true then
    raise exception 'The existing v2 withdrawal reference did not survive';
  end if;
end
$$;

reset role;
set local role authenticated;
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-000000000001","session_id":"d0000000-0000-4100-8000-000000000001"}';
do $$
begin
  if api.agency_comparison()->'items'->0->'feedbackCount' is distinct from '0'::jsonb
     or (select count(*) from api.interview_sessions) <> 2 then
    raise exception 'Withdrawal must only remove comparison eligibility and preserve the owner history';
  end if;
end
$$;

rollback;
