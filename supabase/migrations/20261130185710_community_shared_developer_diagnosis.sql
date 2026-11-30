-- The authenticated browser previews the same projections as the Developer API.
-- Keep the authorization check and both aggregate reads in one database call.
create function api.internal_developer_api_diagnosis_v1(
  p_member_id uuid, p_session_id uuid, p_location uuid
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_now timestamptz := statement_timestamp();
begin
  if not exists (
    select 1 from auth.sessions session
    join auth.users member on member.id = session.user_id
    where session.id = p_session_id and member.id = p_member_id and member.is_anonymous is false
      and (session.not_after is null or session.not_after > v_now)
      and (member.banned_until is null or member.banned_until <= v_now)
  ) then
    return jsonb_build_object('error', 'UNAUTHORIZED');
  end if;
  if not exists (
    select 1 from jsonb_array_elements(api.internal_zero_meo_accessible_stores(p_member_id)) store
    where store->>'id' = p_location::text and store->>'access_role' in ('owner', 'admin')
  ) then
    return jsonb_build_object('error', 'FORBIDDEN');
  end if;

  return jsonb_build_object('data', jsonb_build_object(
    'audit', private.developer_api_aggregate(p_location, 'audit', v_now),
    'feedbackAnalysis', private.developer_api_aggregate(p_location, 'feedback_analysis', v_now)
  ));
end;
$$;

revoke all on function api.internal_developer_api_diagnosis_v1(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function api.internal_developer_api_diagnosis_v1(uuid, uuid, uuid)
  to service_role;
