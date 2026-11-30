-- Keep the policy ceiling independent of feature rollouts and store settings.
create or replace function api.internal_meo_claim_external_action(
  p_actor_id uuid, p_store_id uuid, p_action text, p_key_hash text, p_request_hash text
) returns jsonb
language plpgsql set search_path = ''
as $$
begin
  raise exception using errcode = 'P0001', message = 'GBP_POLICY_DISABLED';
end;
$$;

create or replace function api.internal_meo_get_external_write_settings(
  p_actor_id uuid, p_store_id uuid
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_access jsonb;
begin
  v_access := api.internal_zero_meo_workspace_authorize(p_actor_id, p_store_id);
  return jsonb_build_object('enabled', false, 'can_execute', false,
    'can_manage', v_access ->> 'role' in ('owner', 'admin'));
end;
$$;

create or replace function api.internal_meo_set_external_writes(
  p_actor_id uuid, p_store_id uuid, p_enabled boolean
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_access jsonb;
begin
  v_access := api.internal_zero_meo_workspace_authorize(p_actor_id, p_store_id);
  if v_access ->> 'role' not in ('owner', 'admin') then
    raise exception using errcode = 'P0001', message = 'EXTERNAL_WRITE_ADMIN_REQUIRED';
  end if;
  if p_enabled is distinct from false then
    raise exception using errcode = 'P0001', message = 'GBP_POLICY_DISABLED';
  end if;
  update private.zero_meo_store_workspaces
    set external_writes_enabled = false, updated_by = p_actor_id
    where store_id = p_store_id and external_writes_enabled;
  return api.internal_meo_get_external_write_settings(p_actor_id, p_store_id);
end;
$$;

create or replace function private.meo_oauth_provider_feature_available(
  p_provider text, p_evaluated_at timestamptz
) returns boolean
language sql stable set search_path = ''
as $$
  select p_provider = 'instagram' and exists (
    select 1 from private.zero_feature_rollouts rollout
    where rollout.feature_key = 'instagram_to_gbp'
      and private.zero_feature_effective_state(
        rollout.configured_state, rollout.release_at, rollout.kill_switch, p_evaluated_at
      ) = 'available'
  );
$$;

-- These service-role RPCs are exclusively for paused features.
revoke execute on function
  api.internal_meo_get_latest_health_result(uuid, uuid),
  api.internal_meo_insight_history(uuid, uuid),
  api.internal_meo_save_insights(uuid, uuid, date, date, text, jsonb),
  api.internal_meo_save_manual_health_diagnosis(uuid, uuid, text, text, jsonb),
  api.internal_meo_claim_health_diagnosis(uuid, uuid, text, text, integer, integer, integer, integer, integer),
  api.internal_meo_claim_health_diagnosis_v1(uuid, uuid, text, text, integer, integer, integer, integer, integer),
  api.internal_meo_settle_health_diagnosis(uuid, text, text, jsonb),
  api.internal_meo_settle_health_diagnosis_v1(uuid, text, text, jsonb),
  api.internal_meo_select_google_location(uuid, uuid, text, text),
  api.internal_meo_reserve_ai_draft(uuid, uuid, text, text, integer, integer, text),
  api.internal_meo_settle_ai_draft(uuid, text, text, text, text, text, jsonb),
  api.internal_meo_worker_complete_insights(uuid, uuid, date, date, jsonb, text)
from public, anon, authenticated, service_role;

create or replace function api.internal_meo_worker_enqueue_due(
  p_evaluated_at timestamptz default statement_timestamp()
) returns jsonb
language sql set search_path = ''
as $$
  select jsonb_build_object(
    'scheduled_date', (p_evaluated_at at time zone 'Asia/Tokyo')::date,
    'gbp_insights_sync', 0
  );
$$;

-- The rank queue uses a separate claim RPC.
create or replace function api.internal_meo_worker_claim_due(
  p_limit integer default 10, p_worker_id text default 'integration-worker',
  p_lease_seconds integer default 120
) returns jsonb
language sql set search_path = ''
as $$ select '[]'::jsonb; $$;

CREATE OR REPLACE FUNCTION api.internal_meo_worker_prepare_job(p_job_id uuid, p_claim_token uuid) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  v_job private.integration_jobs%rowtype;
  v_store api.stores%rowtype;
  v_effective_state text;
  v_execution_mode text;
  v_dataforseo private.meo_provider_connections%rowtype;
  v_rank_credential_source text;
begin
  select * into v_job
  from private.integration_jobs job
  where job.id = p_job_id
    and job.job_type = 'rank_measurement'
    and job.status = 'processing'
    and job.claim_token = p_claim_token
    and job.lease_expires_at > statement_timestamp()
  for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'WORKER_CLAIM_INVALID_OR_EXPIRED';
  end if;

  select * into v_store from api.stores store
  where store.id = v_job.store_id and store.archived_at is null;
  if not found then
    return jsonb_build_object('runnable', false, 'reason', 'STORE_NOT_FOUND');
  end if;
  if not private.owner_exists(v_store.owner_id) then
    return jsonb_build_object('runnable', false, 'reason', 'OWNER_NOT_FOUND');
  end if;

  select private.zero_feature_effective_state(
      rollout.configured_state, rollout.release_at, rollout.kill_switch,
      statement_timestamp()
    ), rollout.execution_mode
  into v_effective_state, v_execution_mode
  from private.zero_feature_rollouts rollout
  where rollout.feature_key = 'meo_rank';
  if v_effective_state is distinct from 'available' then
    return jsonb_build_object('runnable', false, 'reason', 'FEATURE_NOT_AVAILABLE');
  end if;

  select measurement.credential_source into v_rank_credential_source
  from private.meo_rank_measurements measurement
  where measurement.job_id = v_job.id;
  if not found then
    return jsonb_build_object('runnable', false, 'reason', 'RANK_MEASUREMENT_NOT_FOUND');
  end if;
  if v_execution_mode is distinct from v_rank_credential_source then
    return jsonb_build_object('runnable', false, 'reason', 'FEATURE_EXECUTION_MODE_MISMATCH');
  end if;
  select * into v_dataforseo
  from private.meo_provider_connections connection
  where connection.store_id = v_job.store_id
    and connection.provider = 'dataforseo'
    and connection.status = 'active'
    and connection.expires_at is null;
  if not found then
    return jsonb_build_object('runnable', false, 'reason', 'DATAFORSEO_CONNECTION_REQUIRED');
  end if;

  return jsonb_build_object(
    'runnable', true,
    'actor_id', v_store.owner_id,
    'store_id', v_job.store_id,
    'job_id', v_job.id,
    'job_type', v_job.job_type,
    'payload', v_job.payload,
    'google_connection', null,
    'dataforseo_connection', jsonb_build_object(
        'provider', v_dataforseo.provider,
        'credential_ciphertext', v_dataforseo.credential_ciphertext,
        'credential_iv', v_dataforseo.credential_iv,
        'key_version', v_dataforseo.key_version,
        'expires_at', v_dataforseo.expires_at
      )
  );
end;
$$;

update private.integration_jobs
set status = 'cancelled', processing_stage = null, claim_token = null,
    lease_expires_at = null, worker_id = null, last_error_code = 'GBP_POLICY_DISABLED'
where job_type = 'gbp_insights_sync'
  and status in ('queued', 'processing', 'provider_submitted', 'retry_scheduled', 'cancel_requested');

-- Explicit GBP citations are identifiable even if the generic resource is a
-- directory entry or the operator entered the source by hand.
create function private.gbp_citation_source(p_name text, p_url text) returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(p_name ~* '(^|[^[:alnum:]])(gbp([^[:alnum:]]|$)|google[-_[:space:]]*(business|my[-_[:space:]]+business|maps?|ビジネスプロフィール)|グーグル(ビジネスプロフィール|マップ))', false)
    or coalesce(p_url ~* '^https?://((business[.]google[.]com|g[.]page|maps[.]app[.]goo[.]gl|maps[.]google[.][^/?#]+)([/?#]|$)|(www[.])?google[.][^/?#]+/maps([/?#]|$))', false);
$$;
revoke all on function private.gbp_citation_source(text, text) from public, anon, authenticated;

-- Both dedicated and generic workspace routes share these RPCs. Provider-tagged
-- rows and older manual/CSV copies live in the same resources.
create function private.gbp_workspace_blocked(
  p_resource text, p_action text, p_payload jsonb
) returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(
    p_resource in ('profile', 'snapshots', 'reviews', 'media', 'insights', 'jsonld')
    or (p_resource = 'aio_citations' and private.gbp_citation_source(p_payload ->> 'source_name', p_payload ->> 'url'))
    or (p_resource = 'posts' and (
      p_action = 'record_publish_confirmation'
      or p_payload -> 'media_asset_ids' <> '[]'::jsonb
    )), false
  );
$$;
revoke all on function private.gbp_workspace_blocked(text, text, jsonb) from public, anon, authenticated;

alter function api.internal_zero_meo_mutate(uuid, uuid, text, text, uuid, jsonb) set schema private;
revoke all on function private.internal_zero_meo_mutate(uuid, uuid, text, text, uuid, jsonb)
  from public, anon, authenticated, service_role;

create function api.internal_zero_meo_mutate(
  p_actor_id uuid, p_store_id uuid, p_resource text, p_action text,
  p_record_id uuid default null, p_payload jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_access jsonb;
  v_request private.zero_meo_change_requests%rowtype;
  v_result jsonb;
begin
  v_access := api.internal_zero_meo_workspace_authorize(p_actor_id, p_store_id);
  if private.gbp_workspace_blocked(p_resource, p_action, p_payload)
    or (p_resource = 'aio_citations' and exists (
      select 1 from private.meo_aio_citation_entries citation
      where citation.store_id = p_store_id and citation.id = p_record_id
        and private.gbp_citation_source(citation.source_name, citation.url)
    ))
    or (p_resource = 'change_requests' and p_action = 'create'
      and private.gbp_workspace_blocked(
        p_payload ->> 'resource', p_payload ->> 'action', p_payload -> 'payload'
      ))
  then
    raise exception using errcode = 'P0001', message = 'GBP_POLICY_DISABLED';
  end if;
  if p_resource = 'change_requests' and p_action in ('approve', 'reject')
    and v_access ->> 'role' in ('owner', 'admin')
  then
    select * into v_request from private.zero_meo_change_requests
    where id = p_record_id and store_id = p_store_id
      and organization_id = (v_access ->> 'organization_id')::uuid
      and status = 'pending' and requested_by <> p_actor_id
    for update;
    if found and (
      private.gbp_workspace_blocked(v_request.resource, v_request.action, v_request.payload)
      or (v_request.resource = 'aio_citations' and exists (
        select 1 from private.meo_aio_citation_entries citation
        where citation.store_id = p_store_id and citation.id = v_request.record_id
          and private.gbp_citation_source(citation.source_name, citation.url)
      ))
    ) then
      raise exception using errcode = 'P0001', message = 'GBP_POLICY_DISABLED';
    end if;
  end if;

  v_result := private.internal_zero_meo_mutate(
    p_actor_id, p_store_id, p_resource, p_action, p_record_id, p_payload
  );
  return v_result - 'provider_resource_name' - 'media_asset_ids';
end;
$$;
revoke all on function api.internal_zero_meo_mutate(uuid, uuid, text, text, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function api.internal_zero_meo_mutate(uuid, uuid, text, text, uuid, jsonb)
  to service_role;

alter function api.internal_zero_meo_list(uuid, uuid, text, text, integer, jsonb) set schema private;
revoke all on function private.internal_zero_meo_list(uuid, uuid, text, text, integer, jsonb)
  from public, anon, authenticated, service_role;

create function api.internal_zero_meo_list(
  p_actor_id uuid, p_store_id uuid, p_resource text,
  p_cursor text default null, p_limit integer default 50, p_filters jsonb default '{}'::jsonb
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_access jsonb;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_before timestamptz := coalesce(nullif(p_cursor, '')::timestamptz, 'infinity'::timestamptz);
  v_items jsonb;
  v_page jsonb;
begin
  v_access := api.internal_zero_meo_workspace_authorize(p_actor_id, p_store_id);
  if private.gbp_workspace_blocked(p_resource, null, null) then
    raise exception using errcode = 'P0001', message = 'GBP_POLICY_DISABLED';
  end if;

  if p_resource = 'change_requests' then
    select coalesce(jsonb_agg(to_jsonb(item) order by item.created_at desc, item.id desc), '[]'::jsonb)
    into v_items
    from (
      select * from private.zero_meo_change_requests request
      where request.store_id = p_store_id
        and request.organization_id = (v_access ->> 'organization_id')::uuid
        and request.created_at < v_before
        and not private.gbp_workspace_blocked(request.resource, request.action, request.payload)
        and not (request.resource = 'aio_citations' and exists (
          select 1 from private.meo_aio_citation_entries citation
          where citation.store_id = p_store_id and citation.id = request.record_id
            and private.gbp_citation_source(citation.source_name, citation.url)
        ))
      order by request.created_at desc, request.id desc
      limit v_limit
    ) item;
    return jsonb_build_object(
      'items', v_items,
      'next_cursor', case when jsonb_array_length(v_items) = v_limit then v_items -> -1 ->> 'created_at' end
    );
  end if;

  if p_resource = 'aio_citations' then
    select coalesce(jsonb_agg(to_jsonb(item) order by item.created_at desc, item.id desc), '[]'::jsonb)
    into v_items
    from (
      select * from private.meo_aio_citation_entries citation
      where citation.store_id = p_store_id and citation.created_at < v_before
        and not private.gbp_citation_source(citation.source_name, citation.url)
      order by citation.created_at desc, citation.id desc
      limit v_limit
    ) item;
    return jsonb_build_object(
      'items', v_items,
      'next_cursor', case when jsonb_array_length(v_items) = v_limit then v_items -> -1 ->> 'created_at' end
    );
  end if;

  v_page := private.internal_zero_meo_list(
    p_actor_id, p_store_id, p_resource, p_cursor, p_limit, p_filters
  );
  if p_resource = 'posts' then
    select coalesce(jsonb_agg(value - 'provider_resource_name' - 'media_asset_ids' order by position), '[]'::jsonb)
    into v_items
    from jsonb_array_elements(v_page -> 'items') with ordinality as items(value, position);
    return jsonb_set(v_page, '{items}', v_items);
  end if;
  return v_page;
exception
  when invalid_datetime_format or datetime_field_overflow then
    raise exception using errcode = '22023', message = 'INVALID_CURSOR';
end;
$$;
revoke all on function api.internal_zero_meo_list(uuid, uuid, text, text, integer, jsonb)
  from public, anon, authenticated;
grant execute on function api.internal_zero_meo_list(uuid, uuid, text, text, integer, jsonb)
  to service_role;

-- Disconnect remains local and idempotent. The Community baseline references
-- an automation function absent from this edition.
create or replace function api.internal_meo_delete_connection(
  p_actor_id uuid, p_store_id uuid, p_provider text
) returns void
language plpgsql set search_path = ''
as $$
begin
  perform private.require_store_owner(p_actor_id, p_store_id);
  if p_provider not in ('google_business', 'instagram', 'dataforseo') then
    raise exception using errcode = '22023', message = 'INVALID_EXTERNAL_PROVIDER';
  end if;
  delete from private.meo_provider_connections
    where store_id = p_store_id and provider = p_provider;
  delete from private.meo_oauth_states
    where store_id = p_store_id and provider = p_provider;
end;
$$;

-- Erasure is owner-initiated. Use provenance where available and keep mixed
-- free-text records quarantined where there is no reliable source classification.
create function api.internal_meo_erase_gbp_data(p_actor_id uuid, p_store_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform api.internal_meo_delete_connection(p_actor_id, p_store_id, 'google_business');

  delete from private.meo_insight_snapshots where store_id = p_store_id;
  delete from private.meo_health_diagnoses where store_id = p_store_id;
  delete from private.meo_manual_health_diagnoses where store_id = p_store_id;
  delete from private.meo_ai_draft_reservations where store_id = p_store_id;
  delete from private.meo_review_inbox where store_id = p_store_id and provider = 'google_business';
  delete from private.meo_gbp_profiles where store_id = p_store_id and source = 'google_business';
  with recursive identified_snapshots(id) as (
    select id from private.meo_gbp_profile_snapshots
    where store_id = p_store_id and source = 'google_business'
    union
    select snapshot.id from private.meo_gbp_profile_snapshots snapshot
    join identified_snapshots parent on parent.id = snapshot.base_snapshot_id
    where snapshot.store_id = p_store_id
  )
  delete from private.meo_gbp_profile_snapshots
    where store_id = p_store_id and id in (select id from identified_snapshots);
  delete from private.meo_media_assets where store_id = p_store_id and safe_metadata ->> 'source' = 'google_business';
  update private.meo_post_drafts post set provider_resource_name = null
    where post.store_id = p_store_id and (
      post.provider_resource_name like 'accounts/%/locations/%/localPosts/%'
      or exists (
        select 1 from private.meo_post_publication_events event
        where event.store_id = p_store_id and event.post_id = post.id
          and event.safe_readback ->> 'provider' = 'google_business'
          and event.provider_resource_name = post.provider_resource_name
      )
    );
  update private.meo_post_revisions revision
    set content = content - 'provider_resource_name',
        revision_fingerprint = encode(extensions.digest(
          convert_to((content - 'provider_resource_name')::text, 'UTF8'), 'sha256'
        ), 'hex')
    where revision.store_id = p_store_id and (
      revision.content ->> 'provider_resource_name' like 'accounts/%/locations/%/localPosts/%'
      or exists (
        select 1 from private.meo_post_publication_events event
        where event.store_id = p_store_id and event.post_id = revision.post_id
          and event.safe_readback ->> 'provider' = 'google_business'
          and event.provider_resource_name = revision.content ->> 'provider_resource_name'
      )
    );
  delete from private.meo_post_publication_events where store_id = p_store_id
    and (safe_readback ->> 'provider' = 'google_business' or provider_resource_name like 'accounts/%/locations/%/localPosts/%');
  delete from private.meo_external_actions where store_id = p_store_id;
  delete from private.integration_receipts where store_id = p_store_id and provider = 'google_business';
  delete from private.integration_jobs where store_id = p_store_id and job_type = 'gbp_insights_sync';
  delete from private.zero_meo_change_requests where store_id = p_store_id and (
    (resource = 'reviews' and payload ->> 'provider' = 'google_business')
    or (resource in ('profile', 'media') and coalesce(
      payload ->> 'source', payload -> 'safe_metadata' ->> 'source') = 'google_business')
    or resource = 'insights'
    or (resource = 'aio_citations' and (
      private.gbp_citation_source(payload ->> 'source_name', payload ->> 'url')
      or exists (
        select 1 from private.meo_aio_citation_entries citation
        where citation.store_id = p_store_id and citation.id = zero_meo_change_requests.record_id
          and private.gbp_citation_source(citation.source_name, citation.url)
      )
    ))
    or (resource = 'posts' and action = 'record_publish_confirmation'
      and payload -> 'safe_readback' ->> 'provider' = 'google_business')
  );
  delete from private.meo_aio_citation_entries
    where store_id = p_store_id and private.gbp_citation_source(source_name, url);
end;
$$;
revoke all on function api.internal_meo_erase_gbp_data(uuid, uuid) from public, anon, authenticated;
grant execute on function api.internal_meo_erase_gbp_data(uuid, uuid) to service_role;

-- Redact connection metadata while retaining the local disconnect affordance.
CREATE OR REPLACE FUNCTION api.internal_meo_get_connection(p_actor_id uuid, p_store_id uuid, p_provider text) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
declare
  v_connection private.meo_provider_connections%rowtype;
  v_access jsonb;
begin
  v_access := api.internal_zero_meo_workspace_authorize(p_actor_id, p_store_id);
  if v_access ->> 'role' not in ('owner', 'admin', 'editor') then
    raise exception using errcode = 'P0001', message = 'STORE_OPERATOR_REQUIRED';
  end if;
  if p_provider not in ('google_business', 'instagram', 'dataforseo') then
    raise exception using errcode = '22023', message = 'INVALID_EXTERNAL_PROVIDER';
  end if;
  if p_provider = 'google_business' then
    raise exception using errcode = 'P0001', message = 'GBP_POLICY_DISABLED';
  end if;
  select * into v_connection
  from private.meo_provider_connections connection
  where connection.store_id = p_store_id and connection.provider = p_provider;
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'provider', v_connection.provider,
    'status', v_connection.status,
    'credential_ciphertext', v_connection.credential_ciphertext,
    'credential_iv', v_connection.credential_iv,
    'key_version', v_connection.key_version,
    'expires_at', v_connection.expires_at,
    'external_account_id', v_connection.external_account_id,
    'location_name', v_connection.location_name,
    'display_name', v_connection.display_name
  );
end;
$$;

CREATE OR REPLACE FUNCTION api.internal_meo_upsert_connection(p_actor_id uuid, p_store_id uuid, p_provider text, p_credential_ciphertext text, p_credential_iv text, p_key_version smallint, p_expires_at timestamp with time zone, p_external_account_id text DEFAULT NULL::text, p_location_name text DEFAULT NULL::text, p_display_name text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $_$
declare
  v_connection private.meo_provider_connections%rowtype;
begin
  perform private.require_store_owner(p_actor_id, p_store_id);
  perform private.require_owner(p_actor_id);
  if p_provider = 'google_business' then
    raise exception using errcode = 'P0001', message = 'GBP_POLICY_DISABLED';
  end if;
  if p_provider not in ('google_business', 'instagram', 'dataforseo')
    or p_credential_ciphertext is null
    or char_length(p_credential_ciphertext) not between 24 and 32768
    or p_credential_iv is null
    or char_length(p_credential_iv) not between 16 and 64
    or p_key_version is null or p_key_version <= 0
    or (
      p_provider in ('google_business', 'instagram')
      and (p_expires_at is null or p_expires_at <= statement_timestamp() - interval '5 minutes')
    )
    or (p_provider = 'dataforseo' and p_expires_at is not null)
    or (p_external_account_id is not null and char_length(p_external_account_id) not between 1 and 500)
    or (p_display_name is not null and char_length(p_display_name) not between 1 and 500)
    or (
      p_location_name is not null
      and p_location_name !~ '^accounts/[A-Za-z0-9_-]+/locations/[A-Za-z0-9_-]+$'
    )
    or (p_provider = 'instagram' and (p_location_name is not null or p_display_name is not null))
    or (p_provider = 'dataforseo' and p_location_name is not null)
  then
    raise exception using errcode = '22023', message = 'INVALID_EXTERNAL_CONNECTION';
  end if;

  insert into private.meo_provider_connections as connection (
    store_id, provider, credential_ciphertext, credential_iv, key_version,
    status, expires_at, external_account_id, location_name, display_name,
    last_error_code
  ) values (
    p_store_id, p_provider, p_credential_ciphertext, p_credential_iv,
    p_key_version, 'active', p_expires_at, p_external_account_id,
    p_location_name, p_display_name, null
  )
  on conflict (store_id, provider) do update set
    credential_ciphertext = excluded.credential_ciphertext,
    credential_iv = excluded.credential_iv,
    key_version = excluded.key_version,
    status = 'active',
    expires_at = excluded.expires_at,
    external_account_id = excluded.external_account_id,
    location_name = excluded.location_name,
    display_name = excluded.display_name,
    last_error_code = null
  returning connection.* into v_connection;

  return private.meo_public_connection_json(v_connection);
end;
$_$;

CREATE OR REPLACE FUNCTION api.internal_meo_get_connections(p_actor_id uuid, p_store_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
declare
  v_result jsonb;
begin
  perform private.require_store_owner(p_actor_id, p_store_id);
  select coalesce(
    jsonb_agg(case when connection.provider = 'google_business'
      then jsonb_build_object('provider', connection.provider, 'status', connection.status)
      else private.meo_public_connection_json(connection) end order by connection.provider),
    '[]'::jsonb
  ) into v_result
  from private.meo_provider_connections connection
  where connection.store_id = p_store_id;
  return v_result;
end;
$$;

CREATE OR REPLACE FUNCTION api.internal_zero_meo_workspace_snapshot(p_actor_id uuid, p_store_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_auth jsonb;
  v_organization_id uuid;
  v_result jsonb;
begin
  v_auth := api.internal_zero_meo_workspace_authorize(p_actor_id, p_store_id);
  v_organization_id := (v_auth ->> 'organization_id')::uuid;
  select jsonb_build_object(
    'authorization', v_auth,
    'organization', jsonb_build_object(
      'id', organization.id, 'name', organization.name,
      'approval_policy', organization.approval_policy, 'status', organization.status
    ),
    'store', jsonb_build_object(
      'id', store.id, 'name', store.name, 'owner_store_slot', store.owner_store_slot,
      'status', store.status, 'google_place_id', store.google_place_id,
      'updated_at', store.updated_at
    ),
    'profile', '{}'::jsonb,
    'counts', jsonb_build_object(
      'unread_reviews', 0,
      'needs_reply_reviews', 0,
      'draft_posts', (select count(*) from private.meo_post_drafts post where post.store_id = p_store_id and post.status in ('draft', 'ready')),
      'citation_issues', (select count(*) from private.meo_aio_citation_entries citation where citation.store_id = p_store_id and citation.consistency_status in ('mismatch', 'missing')
        and not private.gbp_citation_source(citation.source_name, citation.url)),
      'pending_changes', (select count(*) from private.zero_meo_change_requests request where request.store_id = p_store_id and request.status = 'pending'
        and not private.gbp_workspace_blocked(request.resource, request.action, request.payload)
        and not (request.resource = 'aio_citations' and exists (
          select 1 from private.meo_aio_citation_entries citation
          where citation.store_id = p_store_id and citation.id = request.record_id
            and private.gbp_citation_source(citation.source_name, citation.url)
        )))
    )
  ) into v_result
  from private.zero_meo_organizations organization
  join api.stores store on store.id = p_store_id
  where organization.id = v_organization_id;
  return v_result;
end;
$$;
