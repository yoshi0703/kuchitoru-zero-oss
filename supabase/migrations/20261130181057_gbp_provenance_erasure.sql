-- Mirror the Google review link normalizer's first-key and form-decoding
-- rules for stored search.google.com review links.
create function private.gbp_decode_review_parameter(p_value text)
returns text language sql immutable strict set search_path = ''
as $$
  select coalesce(string_agg(
    case when token[1] = '+' then ' '
      when left(token[1], 1) = '%' and length(token[1]) = 3 then
        case when get_byte(decode(substr(token[1], 2), 'hex'), 0) between 1 and 127
          then chr(get_byte(decode(substr(token[1], 2), 'hex'), 0))
          else token[1] end
      else token[1] end, '' order by position), '')
  from regexp_matches(p_value, '(%[0-9a-fA-F]{2}|.)', 'gs') with ordinality as parts(token, position);
$$;

create function private.gbp_source_url(p_url text)
returns boolean language sql immutable set search_path = ''
as $$
  with normalized as (
    select regexp_replace(btrim(p_url, E' \t\r\n'), E'[\t\r\n]', '', 'g') as url
  ), review as (
    select regexp_match(url, '^https://search[.]google[.]com(?::0*443)?(/[^?#]*)[?]([^#]*)', 'i') as parts
    from normalized
  )
  select coalesce(url ~* '^https?://((business[.]google[.]com|g[.]page|maps[.]app[.]goo[.]gl|maps[.]google[.][^/?#]+)([/?#]|$)|(www[.])?google[.][^/?#:]+(?::0*(80|443))?/maps([/?#]|$))', false)
    or coalesce((select review.parts[1] in ('/local/writereview', '/local/writereview/')
      and strpos(parameter, '=') > 0
      and char_length(place_id) between 3 and 512 and place_id ~ '^[A-Za-z0-9_:+-]+$'
      from review
      cross join unnest(string_to_array(review.parts[2], '&')) with ordinality as query(parameter, position)
      cross join lateral (select btrim(private.gbp_decode_review_parameter(
        substr(parameter, strpos(parameter, '=') + 1)), E' \t\r\n') as place_id) decoded
      where private.gbp_decode_review_parameter(split_part(parameter, '=', 1)) = 'placeid'
      order by position limit 1), false)
  from normalized;
$$;

create function private.gbp_strip_workspace_urls(p_resource text, p_payload jsonb)
returns jsonb language sql immutable set search_path = ''
as $$
  select case when p_resource = 'aio_observations' and jsonb_typeof(p_payload -> 'cited_urls') = 'array' then
    jsonb_set(p_payload, '{cited_urls}', (
      select coalesce(jsonb_agg(value order by position), '[]'::jsonb)
      from jsonb_array_elements(p_payload -> 'cited_urls') with ordinality as urls(value, position)
      where not private.gbp_source_url(value #>> '{}')
    ))
    when p_resource = 'aio_citations' and private.gbp_source_url(p_payload #>> '{nap_snapshot,website_url}')
      then p_payload #- '{nap_snapshot,website_url}'
    else p_payload end;
$$;

revoke all on function private.gbp_decode_review_parameter(text) from public, anon, authenticated;
revoke all on function private.gbp_source_url(text) from public, anon, authenticated;
revoke all on function private.gbp_strip_workspace_urls(text, jsonb) from public, anon, authenticated;

create or replace function private.gbp_citation_source(p_name text, p_url text) returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(p_name ~* '(^|[^[:alnum:]])(gbp([^[:alnum:]]|$)|google[-_[:space:]]*(business|my[-_[:space:]]+business|maps?|ビジネスプロフィール)|グーグル(ビジネスプロフィール|マップ))', false)
    or private.gbp_source_url(p_url);
$$;

create or replace function api.internal_zero_meo_mutate(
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
    or private.gbp_strip_workspace_urls(p_resource, p_payload) is distinct from p_payload
    or (p_resource = 'aio_citations' and exists (
      select 1 from private.meo_aio_citation_entries citation
      where citation.store_id = p_store_id and citation.id = p_record_id
        and private.gbp_citation_source(citation.source_name, citation.url)
    ))
    or (p_resource = 'change_requests' and p_action = 'create'
      and (private.gbp_workspace_blocked(
        p_payload ->> 'resource', p_payload ->> 'action', p_payload -> 'payload'
      ) or private.gbp_strip_workspace_urls(p_payload ->> 'resource', p_payload -> 'payload')
        is distinct from (p_payload -> 'payload')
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
      or (p_action = 'approve' and
        private.gbp_strip_workspace_urls(v_request.resource, v_request.payload) is distinct from v_request.payload)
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
  if v_request.resource is not null and p_action = 'reject' then
    v_result := jsonb_set(v_result, '{payload}',
      private.gbp_strip_workspace_urls(v_request.resource, v_result -> 'payload'));
  else
    v_result := private.gbp_strip_workspace_urls(coalesce(v_request.resource, p_resource), v_result);
  end if;
  return v_result - 'provider_resource_name' - 'media_asset_ids';
end;
$$;

create or replace function api.internal_zero_meo_list(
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
    select coalesce(jsonb_agg(
      jsonb_set(to_jsonb(item), '{payload}', private.gbp_strip_workspace_urls(item.resource, item.payload))
        order by item.created_at desc, item.id desc
    ), '[]'::jsonb)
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
    select coalesce(jsonb_agg(private.gbp_strip_workspace_urls(p_resource, to_jsonb(item))
      order by item.created_at desc, item.id desc), '[]'::jsonb)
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
  if p_resource = 'aio_observations' then
    select coalesce(jsonb_agg(private.gbp_strip_workspace_urls(p_resource, value) order by position), '[]'::jsonb)
    into v_items
    from jsonb_array_elements(v_page -> 'items') with ordinality as items(value, position);
    return jsonb_set(v_page, '{items}', v_items);
  end if;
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

-- Keep first-party and unattributed work quarantined through the existing
-- paused RPCs. Preserve operational evidence without provider replay content.
create or replace function api.internal_meo_erase_gbp_data(p_actor_id uuid, p_store_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_snapshot_ids uuid[];
  v_media_ids uuid[];
begin
  perform api.internal_meo_delete_connection(p_actor_id, p_store_id, 'google_business');

  delete from private.meo_insight_snapshots
    where store_id = p_store_id and source = 'google_business';
  update private.meo_health_diagnoses
    set result_json = null, status = 'expired', last_error_code = 'HEALTH_DIAGNOSIS_RESULT_EXPIRED'
    where store_id = p_store_id and status = 'succeeded';
  delete from private.meo_review_inbox where store_id = p_store_id and provider = 'google_business';
  delete from private.meo_gbp_profiles where store_id = p_store_id and source = 'google_business';

  with recursive identified_snapshots(id) as (
    select id from private.meo_gbp_profile_snapshots
    where store_id = p_store_id and source = 'google_business'
    union
    select snapshot.id from private.meo_gbp_profile_snapshots snapshot
    join identified_snapshots parent on parent.id = snapshot.base_snapshot_id
    where snapshot.store_id = p_store_id and snapshot.source = 'restore'
  )
  select coalesce(array_agg(id), '{}'::uuid[]) into v_snapshot_ids from identified_snapshots;
  update private.meo_gbp_profile_snapshots set base_snapshot_id = null
    where store_id = p_store_id and base_snapshot_id = any(v_snapshot_ids)
      and not (id = any(v_snapshot_ids));
  delete from private.meo_gbp_profile_snapshots
    where store_id = p_store_id and id = any(v_snapshot_ids);

  with erased_media as (
    delete from private.meo_media_assets
      where store_id = p_store_id and safe_metadata ->> 'source' = 'google_business'
      returning id
  )
  select coalesce(array_agg(id), '{}'::uuid[]) into v_media_ids from erased_media;

  update private.meo_post_drafts post
    set media_asset_ids = array(
      select asset_id
      from unnest(post.media_asset_ids) with ordinality as assets(asset_id, position)
      where not coalesce(asset_id = any(v_media_ids), false)
      order by position
    )
    where post.store_id = p_store_id and post.media_asset_ids && v_media_ids;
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

  with revision_content as (
    select revision.id,
      case when jsonb_typeof(revision.content -> 'media_asset_ids') = 'array'
        then jsonb_set(revision.content, '{media_asset_ids}',
          (revision.content -> 'media_asset_ids') - v_media_ids::text[])
        else revision.content end as content,
      coalesce(revision.content ->> 'provider_resource_name' like 'accounts/%/locations/%/localPosts/%', false)
        or exists (
          select 1 from private.meo_post_publication_events event
          where event.store_id = p_store_id and event.post_id = revision.post_id
            and event.safe_readback ->> 'provider' = 'google_business'
            and event.provider_resource_name = revision.content ->> 'provider_resource_name'
        ) as remove_resource_name
    from private.meo_post_revisions revision
    where revision.store_id = p_store_id
  ), sanitized_revisions as (
    select id, case when remove_resource_name then content - 'provider_resource_name' else content end as content
    from revision_content
  )
  update private.meo_post_revisions revision
    set content = sanitized.content,
        revision_fingerprint = encode(extensions.digest(convert_to(sanitized.content::text, 'UTF8'), 'sha256'), 'hex')
    from sanitized_revisions sanitized
    where revision.store_id = p_store_id and revision.id = sanitized.id
      and revision.content is distinct from sanitized.content;

  update private.meo_post_publication_events
    set provider_resource_name = null, safe_readback = safe_readback - array['provider_url', 'readback']
    where store_id = p_store_id
      and (safe_readback ->> 'provider' = 'google_business' or provider_resource_name like 'accounts/%/locations/%/localPosts/%')
      and (provider_resource_name is not null or safe_readback ?| array['provider_url', 'readback']);
  update private.meo_external_actions set result_json = null
    where store_id = p_store_id and result_json is not null;

  update private.meo_aio_observations observation
    set cited_urls = array(select value from unnest(observation.cited_urls) with ordinality as urls(value, position)
      where not private.gbp_source_url(value) order by position)
    where observation.store_id = p_store_id and exists (
      select 1 from unnest(observation.cited_urls) as url(value) where private.gbp_source_url(value)
    );
  update private.meo_aio_citation_entries
    set nap_snapshot = nap_snapshot - 'website_url'
    where store_id = p_store_id and private.gbp_source_url(nap_snapshot ->> 'website_url');
  update private.zero_meo_change_requests
    set payload = private.gbp_strip_workspace_urls(resource, payload)
    where store_id = p_store_id and resource in ('aio_observations', 'aio_citations')
      and private.gbp_strip_workspace_urls(resource, payload) is distinct from payload;

  delete from private.zero_meo_change_requests where store_id = p_store_id and (
    (resource = 'reviews' and payload ->> 'provider' = 'google_business')
    or (resource in ('profile', 'media') and coalesce(
      payload ->> 'source', payload -> 'safe_metadata' ->> 'source') = 'google_business')
    or (resource = 'insights' and payload ->> 'source' = 'google_business')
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
