-- Share the dashboard's eligibility, keyset page and aggregate between its
-- human session and the service-only Developer API entry point.
create function private.agency_comparison_page(
  v_actor uuid, p_locations uuid[], p_group uuid, p_after uuid, p_limit integer
)
returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 10), 1), 10);
  v_result jsonb;
begin
  with eligible_stores as materialized (
    select (accessible->>'id')::uuid id, accessible->>'name' name, organization.id organization_id
    from jsonb_array_elements(api.internal_zero_meo_accessible_stores(v_actor)) accessible
    join private.zero_meo_store_workspaces workspace on workspace.store_id = (accessible->>'id')::uuid
    join private.zero_meo_organizations organization on organization.id = workspace.organization_id
    where accessible->>'access_role' in ('owner', 'admin') and organization.status = 'active'
      and (p_locations is null or (accessible->>'id')::uuid = any(p_locations))
  ), eligible_groups as materialized (
    select groups.id, groups.name
    from private.zero_meo_store_groups groups
    where groups.status = 'active' and exists (
      select 1
      from private.zero_meo_group_stores membership
      join eligible_stores store on store.id = membership.store_id
        and store.organization_id = membership.organization_id
      where membership.group_id = groups.id and membership.organization_id = groups.organization_id
    )
  ), candidates as materialized (
    select store.id, store.name
    from eligible_stores store
    where (p_after is null or store.id > p_after)
      and (p_group is null or exists (
        select 1
        from eligible_groups groups
        join private.zero_meo_group_stores membership on membership.group_id = groups.id
        where groups.id = p_group and membership.store_id = store.id
          and membership.organization_id = store.organization_id
      ))
    order by store.id
    limit v_limit + 1
  ), page as (
    select id, name from candidates order by id limit v_limit
  ), group_options as (
    select id, name from eligible_groups where id = p_group
    union all
    select id, name from (
      select id, name from eligible_groups where id is distinct from p_group
      order by name, id limit 50
    ) remaining
  )
  select jsonb_build_object(
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', store.id,
        'feedbackCount', feedback.data->'feedbackCount',
        'ratedCount', feedback.data->'ratedCount',
        'averageRating', feedback.data->'averageRating'
      ) || case when p_locations is null then jsonb_build_object(
        'name', store.name,
        'proposals', coalesce((
          select jsonb_agg(jsonb_build_object(
            'metric', check_result.metric,
            'evidenceId', check_result.evidence_id,
            'observedAt', check_result.observed_at
          ) order by check_result.metric)
          from private.developer_api_checks(store.id) check_result
          where check_result.state = 'missing' and check_result.evidence_id is not null
        ), '[]'::jsonb)
      ) else '{}'::jsonb end order by store.id)
      from page store
      cross join lateral (
        select private.developer_api_aggregate(store.id, 'feedback_analysis', statement_timestamp()) data
        offset 0
      ) feedback
    ), '[]'::jsonb),
    'nextCursor', case when (select count(*) from candidates) > v_limit
      then (select id from page order by id desc limit 1) end
  ) || case when p_locations is null then jsonb_build_object(
    'groups', coalesce((select jsonb_agg(to_jsonb(group_options) order by name, id) from group_options), '[]'::jsonb),
    'moreGroups', (select count(*) from eligible_groups) > (select count(*) from group_options)
  ) else '{}'::jsonb end into v_result
  where (p_group is null or exists (select 1 from eligible_groups where id = p_group))
    and (p_locations is null or exists (select 1 from eligible_stores));

  return v_result;
end;
$$;

create or replace function private.agency_comparison(p_group uuid, p_after uuid, p_limit integer)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_result jsonb;
begin
  if not exists (
    select 1
    from auth.sessions session
    join auth.users member on member.id = session.user_id
    where member.id = v_actor
      and session.id::text = auth.jwt()->>'session_id'
      and member.is_anonymous is false
      and (session.not_after is null or session.not_after > statement_timestamp())
      and (member.banned_until is null or member.banned_until <= statement_timestamp())
  ) then
    raise insufficient_privilege using message = 'AGENCY_COMPARISON_FORBIDDEN';
  end if;

  v_result := private.agency_comparison_page(v_actor, null, p_group, p_after, p_limit);
  if v_result is null then
    raise insufficient_privilege using message = 'AGENCY_COMPARISON_FORBIDDEN';
  end if;
  return v_result;
end;
$$;

create function api.internal_developer_api_comparison_v1(
  p_token_hash text, p_group uuid, p_after uuid, p_limit integer
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_auth jsonb;
  v_token private.developer_api_tokens%rowtype;
  v_page jsonb;
begin
  -- Authenticate and count this request through the existing rate limiter.
  -- It holds the token row lock through the aggregate read and audit insert.
  v_auth := api.internal_developer_api_request_v1(p_token_hash, 'authenticate', '{}'::jsonb, null);
  if v_auth ? 'error' then return v_auth; end if;
  select * into strict v_token from private.developer_api_tokens where token_hash = p_token_hash;

  if not 'feedback:read' = any(v_token.scopes) then
    return jsonb_build_object('error', 'FORBIDDEN');
  end if;
  if p_after is not null and not p_after = any(v_token.location_ids) then
    return jsonb_build_object('error', 'INVALID_CURSOR');
  end if;

  v_page := private.agency_comparison_page(v_token.member_id, v_token.location_ids, p_group, p_after, p_limit);
  if v_page is null then return jsonb_build_object('error', 'FORBIDDEN'); end if;

  insert into private.developer_api_access_log (token_id, operation, outcome)
  values (v_token.id, 'store_comparison', 'served');
  return jsonb_build_object('data', v_page->'items', 'nextCursor', v_page->'nextCursor');
end;
$$;

revoke all on function private.agency_comparison_page(uuid,uuid[],uuid,uuid,integer),
  api.internal_developer_api_comparison_v1(text,uuid,uuid,integer) from public, anon, authenticated, service_role;
grant execute on function api.internal_developer_api_comparison_v1(text,uuid,uuid,integer) to service_role;
