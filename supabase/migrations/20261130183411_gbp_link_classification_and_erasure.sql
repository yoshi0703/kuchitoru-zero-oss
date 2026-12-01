-- Match the explicit Google URL grammar used by google-review-link.ts.
-- Opaque shortcuts stay quarantined. They are not evidence for erasure.
create function private.gbp_trim_url_whitespace(p_value text)
returns text language sql immutable strict set search_path = ''
as $$
  select btrim(p_value,
    U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
$$;

create or replace function private.gbp_decode_review_parameter(p_value text)
returns text language plpgsql immutable strict set search_path = ''
as $$
declare
  v_decoded bytea;
begin
  select coalesce(string_agg(case
    when token[1] = '+' then decode('20', 'hex')
    when left(token[1], 1) = '%' and length(token[1]) = 3
      then decode(substr(token[1], 2), 'hex')
    else convert_to(token[1], 'UTF8') end, ''::bytea order by position), ''::bytea)
  into v_decoded
  from regexp_matches(p_value, '(%[0-9a-fA-F]{2}|.)', 'gs') with ordinality as parts(token, position);
  return convert_from(v_decoded, 'UTF8');
exception when character_not_in_repertoire or untranslatable_character then
  return null;
end;
$$;

create function private.gbp_url_parameter(p_query text, p_key text)
returns text language sql immutable strict set search_path = ''
as $$
  select case when strpos(parameter, '=') = 0 then ''
    else private.gbp_decode_review_parameter(substr(parameter, strpos(parameter, '=') + 1)) end
  from unnest(string_to_array(p_query, '&')) with ordinality as parts(parameter, position)
  where private.gbp_decode_review_parameter(split_part(parameter, '=', 1)) = p_key
  order by position limit 1;
$$;

create function private.gbp_decode_url_unreserved(p_value text)
returns text language sql immutable strict set search_path = ''
as $$
  select coalesce(string_agg(case
    when decoded ~ '^[A-Za-z0-9_.~-]$' then decoded
    else token[1] end, '' order by position), '')
  from regexp_matches(p_value, '(%[0-9a-fA-F]{2}|.)', 'gs') with ordinality as parts(token, position)
  cross join lateral (
    select case when left(token[1], 1) = '%' and length(token[1]) = 3 then
      case when get_byte(decode(substr(token[1], 2), 'hex'), 0) between 1 and 127
        then chr(get_byte(decode(substr(token[1], 2), 'hex'), 0)) end
    end as decoded
  ) chars;
$$;

create function private.gbp_normalize_url_path(p_path text)
returns text language plpgsql immutable strict set search_path = ''
as $$
declare
  v_path text := private.gbp_decode_url_unreserved(p_path);
  v_segment text;
  v_segments text[] := '{}'::text[];
begin
  foreach v_segment in array string_to_array(substr(v_path, 2), '/') loop
    if v_segment = '..' then
      v_segments := v_segments[1:cardinality(v_segments) - 1];
    elsif v_segment <> '.' then
      v_segments := array_append(v_segments, v_segment);
    end if;
  end loop;
  if v_path ~ '/[.]{1,2}$' then
    v_segments := array_append(v_segments, '');
  end if;
  return '/' || array_to_string(v_segments, '/');
end;
$$;

create function private.gbp_url_kind(p_url text)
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
  elsif v_host = 'maps.app.goo.gl' and v_path ~ '^/[A-Za-z0-9_-]+/?$' then
    return 'opaque';
  end if;
  return null;
end;
$$;

create or replace function private.gbp_source_url(p_url text)
returns boolean language sql immutable set search_path = ''
as $$
  select private.gbp_url_kind(p_url) is not null;
$$;

create function private.gbp_citation_name(p_name text)
returns boolean language sql immutable set search_path = ''
as $$
  select coalesce(p_name ~* '((^|[^A-Za-z0-9_])gbp([^A-Za-z0-9_]|$)|google[-_[:space:]]*(business([-_[:space:]]+profile|[^A-Za-z0-9_]|$)|my[-_[:space:]]+business([^A-Za-z0-9_]|$)|ビジネスプロフィール)|グーグルビジネスプロフィール)', false);
$$;

create or replace function private.gbp_citation_source(p_name text, p_url text)
returns boolean language sql immutable set search_path = ''
as $$
  select private.gbp_citation_name(p_name) or private.gbp_source_url(p_url);
$$;

create function private.gbp_strip_workspace_urls(p_resource text, p_payload jsonb, p_erase boolean)
returns jsonb language sql immutable set search_path = ''
as $$
  select case when p_resource = 'aio_observations' and jsonb_typeof(p_payload -> 'cited_urls') = 'array' then
    jsonb_set(p_payload, '{cited_urls}', (
      select coalesce(jsonb_agg(value order by position), '[]'::jsonb)
      from jsonb_array_elements(p_payload -> 'cited_urls') with ordinality as urls(value, position)
      where coalesce(private.gbp_url_kind(value #>> '{}') not in
        ('listing', case when p_erase then 'listing' else 'opaque' end), true)
    ))
    when p_resource = 'aio_citations' and private.gbp_url_kind(p_payload #>> '{nap_snapshot,website_url}') in
      ('listing', case when p_erase then 'listing' else 'opaque' end)
      then p_payload #- '{nap_snapshot,website_url}'
    else p_payload end;
$$;

create or replace function private.gbp_strip_workspace_urls(p_resource text, p_payload jsonb)
returns jsonb language sql immutable set search_path = ''
as $$
  select private.gbp_strip_workspace_urls(p_resource, p_payload, false);
$$;

create function private.gbp_strip_post_media(p_payload jsonb, p_media_ids uuid[])
returns jsonb language sql immutable set search_path = ''
as $$
  select case when cardinality(p_media_ids) > 0 and jsonb_typeof(p_payload -> 'media_asset_ids') = 'array' then
    jsonb_set(p_payload, '{media_asset_ids}', (
      select coalesce(jsonb_agg(value order by position), '[]'::jsonb)
      from jsonb_array_elements(p_payload -> 'media_asset_ids') with ordinality as assets(value, position)
      where not case when jsonb_typeof(value) = 'string' and pg_input_is_valid(value #>> '{}', 'uuid')
        then (value #>> '{}')::uuid = any(p_media_ids)
        else false end
    ))
    else p_payload end;
$$;

revoke all on function private.gbp_trim_url_whitespace(text),
  private.gbp_url_parameter(text, text), private.gbp_decode_url_unreserved(text),
  private.gbp_normalize_url_path(text),
  private.gbp_url_kind(text), private.gbp_citation_name(text),
  private.gbp_strip_workspace_urls(text, jsonb, boolean), private.gbp_strip_post_media(jsonb, uuid[])
from public, anon, authenticated;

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

  update private.zero_meo_change_requests
    set payload = private.gbp_strip_post_media(payload, v_media_ids)
    where store_id = p_store_id and resource = 'posts' and status = 'pending'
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
