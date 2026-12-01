-- Reuse the Developer API's current owner/admin audience and consent rules.
-- This read returns an allowlisted aggregate, never responses or provider data.
create function private.agency_comparison(p_group uuid, p_after uuid, p_limit integer)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_limit integer := least(greatest(coalesce(p_limit, 10), 1), 10);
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

  with eligible_stores as materialized (
    select (accessible->>'id')::uuid id, accessible->>'name' name, organization.id organization_id
    from jsonb_array_elements(api.internal_zero_meo_accessible_stores(v_actor)) accessible
    join private.zero_meo_store_workspaces workspace on workspace.store_id = (accessible->>'id')::uuid
    join private.zero_meo_organizations organization on organization.id = workspace.organization_id
    where accessible->>'access_role' in ('owner', 'admin') and organization.status = 'active'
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
        'name', store.name,
        'feedbackCount', feedback.data->'feedbackCount',
        'ratedCount', feedback.data->'ratedCount',
        'averageRating', feedback.data->'averageRating',
        'proposals', coalesce((
          select jsonb_agg(jsonb_build_object(
            'metric', check_result.metric,
            'evidenceId', check_result.evidence_id,
            'observedAt', check_result.observed_at
          ) order by check_result.metric)
          from private.developer_api_checks(store.id) check_result
          where check_result.state = 'missing' and check_result.evidence_id is not null
        ), '[]'::jsonb)
      ) order by store.id)
      from page store
      cross join lateral (
        select private.developer_api_aggregate(store.id, 'feedback_analysis', statement_timestamp()) data
        offset 0
      ) feedback
    ), '[]'::jsonb),
    'nextCursor', case when (select count(*) from candidates) > v_limit
      then (select id from page order by id desc limit 1) end,
    'groups', coalesce((select jsonb_agg(to_jsonb(group_options) order by name, id) from group_options), '[]'::jsonb),
    'moreGroups', (select count(*) from eligible_groups) > (select count(*) from group_options)
  ) into v_result
  where p_group is null or exists (select 1 from eligible_groups where id = p_group);

  if v_result is null then
    raise insufficient_privilege using message = 'AGENCY_COMPARISON_FORBIDDEN';
  end if;
  return v_result;
end;
$$;

-- SQL-standard body resolves the private function at definition time. Callers
-- receive function EXECUTE, with no USAGE on the private schema or data grants.
create function api.agency_comparison(p_group uuid default null, p_after uuid default null, p_limit integer default 10)
returns jsonb
language sql stable security invoker set search_path = ''
begin atomic
  select private.agency_comparison(p_group, p_after, p_limit);
end;

revoke all on function private.agency_comparison(uuid, uuid, integer),
  api.agency_comparison(uuid, uuid, integer) from public, anon, authenticated, service_role;
grant execute on function private.agency_comparison(uuid, uuid, integer),
  api.agency_comparison(uuid, uuid, integer) to authenticated;
