-- Session and store eligibility follow the agency comparison (#82).
create function private.batch_diagnosis_session()
returns table (actor_id uuid, session_id uuid)
language plpgsql stable set search_path = ''
as $$
begin
  return query
  select member.id, session.id
  from auth.sessions session
  join auth.users member on member.id = session.user_id
  where member.id = auth.uid()
    and session.id::text = auth.jwt()->>'session_id'
    and member.is_anonymous is false
    and (session.not_after is null or session.not_after > statement_timestamp())
    and (member.banned_until is null or member.banned_until <= statement_timestamp());
  if not found then
    raise insufficient_privilege using message = 'BATCH_DIAGNOSIS_FORBIDDEN';
  end if;
end;
$$;

-- Both group membership and workspace ownership must match the same organization.
create function private.batch_diagnosis_in_group(p_store uuid, p_group uuid)
returns boolean language sql stable set search_path = ''
as $$
  select p_group is null or exists (
    select 1 from private.zero_meo_store_groups groups
    join private.zero_meo_group_stores membership
      on membership.group_id = groups.id and membership.organization_id = groups.organization_id
    join private.zero_meo_store_workspaces workspace
      on workspace.store_id = membership.store_id and workspace.organization_id = groups.organization_id
    where groups.id = p_group and groups.status = 'active' and workspace.store_id = p_store
  );
$$;

create function private.batch_diagnosis_eligible_stores(p_actor uuid, p_group uuid default null)
returns table (id uuid, name text)
language sql stable set search_path = ''
as $$
  select workspace.store_id, accessible->>'name'
  from jsonb_array_elements(api.internal_zero_meo_accessible_stores(p_actor)) accessible
  join private.zero_meo_store_workspaces workspace on workspace.store_id = (accessible->>'id')::uuid
  join private.zero_meo_organizations organization on organization.id = workspace.organization_id
  where accessible->>'access_role' in ('owner', 'admin') and organization.status = 'active'
    and private.batch_diagnosis_in_group(workspace.store_id, p_group);
$$;

create function private.batch_diagnosis_check_group(p_actor uuid, p_group uuid)
returns void language plpgsql stable set search_path = ''
as $$
begin
  if p_group is not null and not exists (
    select 1 from private.batch_diagnosis_eligible_stores(p_actor, p_group)
  ) then
    raise insufficient_privilege using message = 'BATCH_DIAGNOSIS_FORBIDDEN';
  end if;
end;
$$;

create function private.batch_diagnosis_store_page(p_after uuid, p_group uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_actor uuid;
begin
  select actor_id into strict v_actor from private.batch_diagnosis_session();
  perform private.batch_diagnosis_check_group(v_actor, p_group);
  return (with candidates as materialized (
    select store.id
    from private.batch_diagnosis_eligible_stores(v_actor, p_group) store
    where p_after is null or store.id > p_after
    order by store.id limit 11
  ), page as (
    select id from candidates order by id limit 10
  )
  select jsonb_build_object(
    'storeIds', coalesce((select jsonb_agg(id order by id) from page), '[]'::jsonb),
    'nextCursor', case when (select count(*) from candidates) > 10
      then (select id from page order by id desc limit 1) end
  ));
end;
$$;

-- One snapshot per store. Reuse C's diagnosis, projecting only known checks
-- and numeric summaries. Fingerprint the eligible QR IDs as well as the
-- projection so replacing a withdrawn answer with an equal rating changes it.
create function private.batch_diagnosis_current(p_actor uuid, p_session uuid, p_store uuid)
returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  v_name text;
  v_diagnosis jsonb;
  v_feedback jsonb;
  v_checks jsonb;
  v_report jsonb;
  v_qr_digest text;
begin
  select name into v_name from private.batch_diagnosis_eligible_stores(p_actor) where id = p_store;
  if not found then return jsonb_build_object('status', 'denied'); end if;

  v_diagnosis := api.internal_developer_api_diagnosis_v1(p_actor, p_session, p_store);
  if v_diagnosis ? 'error' then return jsonb_build_object('status', 'denied'); end if;

  select jsonb_agg(jsonb_build_object(
    'metric', check_result->'metric', 'state', check_result->'state',
    'evidenceId', check_result->'evidenceId', 'observedAt', check_result->'observedAt'
  ) order by check_result->>'metric') into v_checks
  from jsonb_array_elements(v_diagnosis#>'{data,audit,checks}') check_result
  where check_result->>'metric' in ('hours', 'contact', 'accessibility', 'survey_published')
    and check_result->>'state' in ('present', 'missing')
    and check_result->>'evidenceId' is not null and check_result->>'observedAt' is not null;

  v_feedback := v_diagnosis#>'{data,feedbackAnalysis}';
  if coalesce((v_feedback->>'feedbackCount')::bigint, 0) > 0 then
    select encode(sha256(convert_to(string_agg(id::text, ',' order by id), 'UTF8')), 'hex')
      into v_qr_digest from private.developer_api_sources(p_store) where kind = 'qr_survey';
    v_feedback := jsonb_strip_nulls(jsonb_build_object(
      'feedbackCount', v_feedback->'feedbackCount',
      'ratedCount', v_feedback->'ratedCount',
      'averageRating', v_feedback->'averageRating'
    ));
  else
    v_feedback := null;
  end if;
  if v_checks is null and v_feedback is null then
    return jsonb_build_object('status', 'unknown');
  end if;

  v_report := jsonb_strip_nulls(jsonb_build_object('checks', v_checks, 'feedback', v_feedback));
  return jsonb_build_object(
    'status', 'success', 'name', v_name, 'report', v_report,
    'fingerprint', encode(sha256(convert_to(v_report::text || ':' || coalesce(v_qr_digest, ''), 'UTF8')), 'hex')
  );
exception when others then
  -- A store-specific failure must not expose partial data or abort its peers.
  return jsonb_build_object('status', 'unknown');
end;
$$;

create function private.batch_diagnosis_read(p_chunk uuid)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_session record;
  v_operation private.request_idempotency%rowtype;
  v_saved jsonb;
  v_group uuid;
  v_store uuid;
  v_current jsonb;
  v_items jsonb := '[]'::jsonb;
begin
  select * into v_session from private.batch_diagnosis_session();
  select * into v_operation
  from private.request_idempotency
  where id = p_chunk and subject_id = v_session.actor_id and scope = 'owner_store'
    and status = 'completed' and result_json->>'type' = 'batch_diagnosis_v1'
    and expires_at > statement_timestamp();
  if not found then
    raise insufficient_privilege using message = 'BATCH_DIAGNOSIS_FORBIDDEN';
  end if;

  v_group := (v_operation.result_json->>'groupId')::uuid;
  perform private.batch_diagnosis_check_group(v_session.actor_id, v_group);
  for v_saved in select value from jsonb_array_elements(v_operation.result_json->'stores') loop
    v_store := (v_saved->>'storeId')::uuid;
    if private.batch_diagnosis_in_group(v_store, v_group) then
      v_current := private.batch_diagnosis_current(v_session.actor_id, v_session.session_id, v_store);
    else
      v_current := jsonb_build_object('status', 'denied');
    end if;

    if v_saved->>'status' = 'denied' or v_current->>'status' = 'denied' then
      v_current := jsonb_build_object('status', 'denied');
    elsif v_saved->>'status' <> 'success' or v_current->>'status' <> 'success'
      or v_current->>'fingerprint' is distinct from v_saved->>'fingerprint' then
      v_current := jsonb_build_object('status', 'unknown');
    end if;
    v_items := v_items || jsonb_build_array(
      (v_current - 'fingerprint') || jsonb_build_object('storeId', v_store)
    );
  end loop;

  return jsonb_build_object('chunkId', p_chunk, 'createdAt', v_operation.created_at, 'items', v_items);
end;
$$;

create function private.batch_diagnosis_generate(p_store_ids uuid[], p_key uuid, p_group uuid, p_run uuid)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_session record;
  v_chunk uuid;
  v_ids uuid[];
  v_store uuid;
  v_record jsonb;
  v_stores jsonb := '[]'::jsonb;
  v_claim jsonb;
begin
  select * into v_session from private.batch_diagnosis_session();
  perform private.batch_diagnosis_check_group(v_session.actor_id, p_group);
  if p_key is null or coalesce(cardinality(p_store_ids), 0) not between 1 and 10
    or array_ndims(p_store_ids) <> 1 or array_position(p_store_ids, null::uuid) is not null then
    raise invalid_parameter_value using message = 'INVALID_BATCH_DIAGNOSIS_CHUNK';
  end if;
  select array_agg(distinct id order by id) into v_ids from unnest(p_store_ids) id;
  if cardinality(v_ids) <> cardinality(p_store_ids) then
    raise invalid_parameter_value using message = 'INVALID_BATCH_DIAGNOSIS_CHUNK';
  end if;

  -- Domain-separate the key within the existing account-owned operation bucket.
  v_claim := api.internal_claim_owner_operation(
    v_session.actor_id, 'owner_store',
    encode(sha256(convert_to('batch-diagnosis:v1:' || p_key::text, 'UTF8')), 'hex'),
    encode(sha256(convert_to('batch-diagnosis:v1:' || v_ids::text
      || case when p_group is null and p_run is null then ''
              else ':' || coalesce(p_group::text, 'all') || ':' || coalesce(p_run::text, '') end, 'UTF8')), 'hex')
  );
  v_chunk := (v_claim->>'operation_id')::uuid;
  if (v_claim->>'replayed')::boolean is false then
    if p_group is not null and exists (
      select id from unnest(v_ids) id except
      select store.id from private.batch_diagnosis_eligible_stores(v_session.actor_id, p_group) store
    ) then
      raise insufficient_privilege using message = 'BATCH_DIAGNOSIS_FORBIDDEN';
    end if;
    foreach v_store in array v_ids loop
      v_record := private.batch_diagnosis_current(v_session.actor_id, v_session.session_id, v_store);
      v_stores := v_stores || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'storeId', v_store, 'status', v_record->'status', 'fingerprint', v_record->'fingerprint'
      )));
    end loop;
    perform api.internal_complete_owner_operation(v_chunk, jsonb_strip_nulls(jsonb_build_object(
      'type', 'batch_diagnosis_v1', 'stores', v_stores, 'groupId', p_group, 'runId', p_run
    )));
  end if;
  return private.batch_diagnosis_read(v_chunk);
end;
$$;

-- These indexes only cover generated batch references. The existing ledger
-- expiry bounds retention; snapshots, store names and report bodies are never saved.
create index batch_diagnosis_latest_run on private.request_idempotency
  (subject_id, (coalesce(result_json->>'groupId', '')), created_at desc, id desc)
  where result_json->>'type' = 'batch_diagnosis_v1' and result_json ? 'runId';
create index batch_diagnosis_run_chunks on private.request_idempotency
  (subject_id, (result_json->>'runId'), id)
  where result_json->>'type' = 'batch_diagnosis_v1' and result_json ? 'runId';

create function private.batch_diagnosis_history(p_group uuid, p_run uuid, p_after uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  v_actor uuid;
  v_run uuid := p_run;
begin
  select actor_id into strict v_actor from private.batch_diagnosis_session();
  perform private.batch_diagnosis_check_group(v_actor, p_group);
  if v_run is null then
    select (result_json->>'runId')::uuid into v_run from private.request_idempotency
    where subject_id = v_actor and scope = 'owner_store' and status = 'completed'
      and result_json->>'type' = 'batch_diagnosis_v1' and result_json ? 'runId'
      and coalesce(result_json->>'groupId', '') = coalesce(p_group::text, '')
      and expires_at > statement_timestamp()
    order by created_at desc, id desc limit 1;
  end if;
  return (with candidates as materialized (
    select id, result_json->'stores' stores from private.request_idempotency
    where subject_id = v_actor and scope = 'owner_store' and status = 'completed'
      and result_json->>'type' = 'batch_diagnosis_v1' and result_json ? 'runId'
      and result_json->>'runId' = v_run::text
      and coalesce(result_json->>'groupId', '') = coalesce(p_group::text, '')
      and expires_at > statement_timestamp() and (p_after is null or id > p_after)
    order by id limit 26
  ), page as (
    select id, stores from candidates order by id limit 25
  ), eligible as materialized (
    select id from private.batch_diagnosis_eligible_stores(v_actor, p_group)
  )
  select jsonb_build_object(
    'runId', v_run,
    'chunks', coalesce((select jsonb_agg(jsonb_build_object(
      'chunkId', page.id, 'storeIds', coalesce((select jsonb_agg(eligible.id order by eligible.id)
        from jsonb_array_elements(page.stores) saved
        join eligible on eligible.id = (saved->>'storeId')::uuid), '[]'::jsonb)
    ) order by page.id) from page), '[]'::jsonb),
    'nextCursor', case when (select count(*) from candidates) > 25
      then (select id from page order by id desc limit 1) end
  ));
end;
$$;

-- Keep definer entrypoints out of the exposed schema. SQL-standard bodies
-- resolve private function names at migration time without granting USAGE.
create function api.batch_diagnosis_stores(p_after uuid default null)
returns jsonb language sql stable security invoker set search_path = ''
begin atomic
  select private.batch_diagnosis_store_page(p_after, null);
end;

create function api.batch_diagnosis_generate(p_store_ids uuid[], p_key uuid)
returns jsonb language sql volatile security invoker set search_path = ''
begin atomic
  select private.batch_diagnosis_generate(p_store_ids, p_key, null, null);
end;

create function api.batch_diagnosis_read(p_chunk uuid)
returns jsonb language sql volatile security invoker set search_path = ''
begin atomic
  select private.batch_diagnosis_read(p_chunk);
end;

create function api.batch_diagnosis_stores(p_after uuid, p_group uuid)
returns jsonb language sql stable security invoker set search_path = ''
begin atomic
  select private.batch_diagnosis_store_page(p_after, p_group);
end;

create function api.batch_diagnosis_generate(p_store_ids uuid[], p_key uuid, p_group uuid, p_run uuid)
returns jsonb language sql volatile security invoker set search_path = ''
begin atomic
  select private.batch_diagnosis_generate(p_store_ids, p_key, p_group, p_run);
end;

create function api.batch_diagnosis_history(p_group uuid, p_run uuid, p_after uuid)
returns jsonb language sql stable security invoker set search_path = ''
begin atomic
  select private.batch_diagnosis_history(p_group, p_run, p_after);
end;

revoke all on function private.batch_diagnosis_session(), private.batch_diagnosis_in_group(uuid, uuid),
  private.batch_diagnosis_check_group(uuid, uuid), private.batch_diagnosis_eligible_stores(uuid, uuid),
  private.batch_diagnosis_current(uuid, uuid, uuid), private.batch_diagnosis_store_page(uuid, uuid),
  private.batch_diagnosis_generate(uuid[], uuid, uuid, uuid), private.batch_diagnosis_read(uuid),
  private.batch_diagnosis_history(uuid, uuid, uuid), api.batch_diagnosis_history(uuid, uuid, uuid),
  api.batch_diagnosis_stores(uuid), api.batch_diagnosis_stores(uuid, uuid),
  api.batch_diagnosis_generate(uuid[], uuid), api.batch_diagnosis_generate(uuid[], uuid, uuid, uuid),
  api.batch_diagnosis_read(uuid) from public, anon, authenticated, service_role;
grant execute on function private.batch_diagnosis_store_page(uuid, uuid),
  private.batch_diagnosis_generate(uuid[], uuid, uuid, uuid), private.batch_diagnosis_read(uuid),
  private.batch_diagnosis_history(uuid, uuid, uuid), api.batch_diagnosis_history(uuid, uuid, uuid),
  api.batch_diagnosis_stores(uuid), api.batch_diagnosis_stores(uuid, uuid),
  api.batch_diagnosis_generate(uuid[], uuid), api.batch_diagnosis_generate(uuid[], uuid, uuid, uuid),
  api.batch_diagnosis_read(uuid) to authenticated;
