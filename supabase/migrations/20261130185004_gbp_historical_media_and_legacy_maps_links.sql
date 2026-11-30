-- Both Maps shortcut formats are opaque. Match the TypeScript URL policy.
create or replace function private.gbp_url_kind(p_url text)
returns text language plpgsql immutable strict set search_path = ''
as $$
declare
  v_url text;
  v_head text;
  v_parts text[];
  v_host text;
  v_path text;
  v_query text;
  v_place_id text;
begin
  v_url := regexp_replace(private.gbp_trim_url_whitespace(p_url), E'[\t\r\n]', '', 'g');
  v_head := substring(v_url from '^[^?#]*');
  v_parts := regexp_match(
    replace(v_head, chr(92), '/') || substr(v_url, length(v_head) + 1),
    '^(https?)://([a-z0-9.%]+)(?::([0-9]*))?(/[^?#\\]*)?(?:[?]([^#]*))?(?:#.*)?$', 'is'
  );
  if v_parts is null or (coalesce(v_parts[3], '') <> '' and
    ltrim(v_parts[3], '0') <> case lower(v_parts[1]) when 'https' then '443' else '80' end
  ) then
    return null;
  end if;
  v_host := lower(private.gbp_decode_url_unreserved(v_parts[2]));
  if v_host !~ '^[a-z0-9.]+$' then
    return null;
  end if;
  v_path := private.gbp_normalize_url_path(coalesce(v_parts[4], '/'));
  v_query := coalesce(v_parts[5], '');

  if v_host = 'search.google.com' and lower(v_parts[1]) = 'https'
    and v_path in ('/local/writereview', '/local/writereview/') then
    v_place_id := private.gbp_trim_url_whitespace(private.gbp_url_parameter(v_query, 'placeid'));
    if char_length(v_place_id) between 3 and 512 and v_place_id ~ '^[A-Za-z0-9_:+-]+$' then
      return 'listing';
    end if;
  elsif v_host ~ '^(www[.]|maps[.])?google[.](com|co[.]jp)$' then
    if v_path ~ '^/maps/place/[^/]+(/|$)' then
      return 'listing';
    end if;
    if v_path ~ '^/maps(/(search|place))?/?$' or (v_host like 'maps.%' and v_path = '/') then
      v_place_id := private.gbp_url_parameter(v_query, 'q');
      if left(v_place_id, 9) = 'place_id:' and char_length(v_place_id) between 12 and 521
        and substr(v_place_id, 10) ~ '^[A-Za-z0-9_:+-]+$' then
        return 'listing';
      end if;
      v_place_id := private.gbp_url_parameter(v_query, 'query_place_id');
      if (char_length(v_place_id) between 3 and 512 and v_place_id ~ '^[A-Za-z0-9_:+-]+$')
        or private.gbp_url_parameter(v_query, 'cid') ~ '^[0-9]{1,20}$' then
        return 'listing';
      end if;
    end if;
  elsif (v_host = 'g.page' and (
    v_path ~ '^/r/[A-Za-z0-9_-]{3,}(/review)?/?$' or v_path ~ '^/[A-Za-z0-9_-]{3,}(/review)?/?$'
  )) or (v_host = 'business.google.com' and v_path ~ '^/locations/[0-9]+/?$') then
    return 'listing';
  elsif (v_host = 'maps.app.goo.gl' and v_path ~ '^/[A-Za-z0-9_-]+/?$')
    or (v_host = 'goo.gl' and v_path ~ '^/maps/[A-Za-z0-9_-]+/?$') then
    return 'opaque';
  end if;
  return null;
end;
$$;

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
  -- Resolve update requests against the known-source review before removing it.
  delete from private.zero_meo_change_requests request
    using private.meo_review_inbox review
    where request.store_id = p_store_id and request.resource = 'reviews'
      and review.store_id = p_store_id and review.provider = 'google_business'
      and review.id = request.record_id;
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
      private.gbp_strip_post_media(revision.content, v_media_ids) as content,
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

  -- Scrub identified attachments across all statuses, keeping approval history.
  update private.zero_meo_change_requests
    set payload = private.gbp_strip_post_media(payload, v_media_ids)
    where store_id = p_store_id and resource = 'posts'
      and private.gbp_strip_post_media(payload, v_media_ids) is distinct from payload;

  update private.meo_post_publication_events
    set provider_resource_name = null, safe_readback = safe_readback - array['provider_url', 'readback']
    where store_id = p_store_id
      and (safe_readback ->> 'provider' = 'google_business' or provider_resource_name like 'accounts/%/locations/%/localPosts/%')
      and (provider_resource_name is not null or safe_readback ?| array['provider_url', 'readback']);
  update private.meo_external_actions set result_json = null
    where store_id = p_store_id and result_json is not null;

  update private.meo_aio_observations observation
    set cited_urls = array(select value from unnest(observation.cited_urls) with ordinality as urls(value, position)
      where private.gbp_url_kind(value) is distinct from 'listing' order by position)
    where observation.store_id = p_store_id and exists (
      select 1 from unnest(observation.cited_urls) as url(value) where private.gbp_url_kind(value) = 'listing'
    );
  update private.meo_aio_citation_entries
    set nap_snapshot = nap_snapshot - 'website_url'
    where store_id = p_store_id and private.gbp_url_kind(nap_snapshot ->> 'website_url') = 'listing';
  update private.zero_meo_change_requests
    set payload = private.gbp_strip_workspace_urls(resource, payload, true)
    where store_id = p_store_id and resource in ('aio_observations', 'aio_citations')
      and private.gbp_strip_workspace_urls(resource, payload, true) is distinct from payload;

  delete from private.zero_meo_change_requests where store_id = p_store_id and (
    (resource = 'reviews' and payload ->> 'provider' = 'google_business')
    or (resource in ('profile', 'media') and coalesce(
      payload ->> 'source', payload -> 'safe_metadata' ->> 'source') = 'google_business')
    or (resource = 'insights' and payload ->> 'source' = 'google_business')
    or (resource = 'aio_citations' and (
      private.gbp_citation_name(payload ->> 'source_name') or private.gbp_url_kind(payload ->> 'url') = 'listing'
      or exists (
        select 1 from private.meo_aio_citation_entries citation
        where citation.store_id = p_store_id and citation.id = zero_meo_change_requests.record_id
          and (private.gbp_citation_name(citation.source_name) or private.gbp_url_kind(citation.url) = 'listing')
      )
    ))
    or (resource = 'posts' and action = 'record_publish_confirmation'
      and payload -> 'safe_readback' ->> 'provider' = 'google_business')
  );
  delete from private.meo_aio_citation_entries
    where store_id = p_store_id and (private.gbp_citation_name(source_name) or private.gbp_url_kind(url) = 'listing');
end;
$$;
