create table private.outbox_destinations (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references api.stores(id) on delete cascade,
  url text not null check (
    length(url) <= 2048 and url ~ '^https://[a-z0-9.-]+/[^[:space:]?#]*$'
  ),
  registered_at timestamptz not null default clock_timestamp(),
  disabled_at timestamptz
);

create unique index outbox_active_destination_idx
  on private.outbox_destinations (store_id, url) where disabled_at is null;

create table private.outbox_events (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references api.stores(id) on delete cascade,
  event_type text not null,
  origin text not null,
  resource_id uuid not null,
  occurred_at timestamptz not null default statement_timestamp(),
  unique (store_id, event_type, origin, resource_id),
  check (
    (event_type, origin) in (
      ('feedback.received', 'public_interview'),
      ('ranking.updated', 'manual_rank'),
      ('audit.completed', 'manual_health_audit'),
      ('report.generated', 'report_export'),
      ('action.approval_requested', 'workspace_change_request'),
      ('action.completed', 'workspace_change_request'),
      ('action.failed', 'workspace_change_request'),
      ('action.completed', 'workspace_publication_record'),
      ('action.failed', 'workspace_publication_record')
    )
  )
);

create table private.outbox_deliveries (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references private.outbox_events(id) on delete cascade,
  destination_id uuid not null references private.outbox_destinations(id) on delete cascade,
  state text not null default 'pending'
    check (state in ('pending', 'in_progress', 'delivered', 'failed', 'cancelled')),
  next_attempt_at timestamptz not null default clock_timestamp(),
  attempt_count integer not null default 0 check (attempt_count between 0 and 7),
  lease_token uuid,
  lease_until timestamptz,
  unique (event_id, destination_id),
  check (
    (state = 'in_progress' and lease_token is not null and lease_until is not null)
    or (state <> 'in_progress' and lease_token is null and lease_until is null)
  )
);

create index outbox_pending_delivery_idx
  on private.outbox_deliveries (next_attempt_at, id) where state = 'pending';
create index outbox_expiring_delivery_idx
  on private.outbox_deliveries (lease_until, id) where state = 'in_progress';
create index outbox_delivery_destination_idx on private.outbox_deliveries (destination_id);

create table private.outbox_attempts (
  delivery_id uuid not null references private.outbox_deliveries(id) on delete cascade,
  attempt_number integer not null check (attempt_number between 1 and 7),
  started_at timestamptz not null,
  finished_at timestamptz,
  outcome text check (outcome in ('http', 'network_error', 'destination_denied', 'lease_expired')),
  http_status integer check (http_status between 100 and 599),
  primary key (delivery_id, attempt_number),
  check ((outcome is null) = (finished_at is null)),
  check ((outcome is not distinct from 'http') = (http_status is not null))
);

alter table private.outbox_destinations enable row level security;
alter table private.outbox_events enable row level security;
alter table private.outbox_deliveries enable row level security;
alter table private.outbox_attempts enable row level security;

revoke all on private.outbox_destinations, private.outbox_events,
  private.outbox_deliveries, private.outbox_attempts from public, anon, authenticated, service_role;
grant select, insert, update on private.outbox_destinations,
  private.outbox_deliveries, private.outbox_attempts to service_role;
grant select, insert on private.outbox_events to service_role;

-- Producers are installed only after source and recipient authorization exists.

-- The trusted worker calls this after validating DNS and completing a pinned TLS handshake.
create function api.internal_outbox_register_destination(p_store_id uuid, p_url text) returns uuid
language sql set search_path = ''
as $$
  insert into private.outbox_destinations (store_id, url) values (p_store_id, p_url)
  on conflict (store_id, url) where disabled_at is null do update set url = excluded.url
  returning id;
$$;

create function api.internal_outbox_disable_destination(p_destination_id uuid) returns boolean
language sql set search_path = ''
as $$
  with disabled as (
    update private.outbox_destinations set disabled_at = clock_timestamp()
      where id = p_destination_id and disabled_at is null returning id
  )
  select exists (select 1 from disabled);
$$;

-- Both worker settlement and lease recovery use the same state transition.
create function private.outbox_finish_attempt(
  p_delivery private.outbox_deliveries, p_outcome text, p_http_status integer
) returns void
language plpgsql set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_state text := 'failed';
begin
  if p_outcome = 'http' and p_http_status between 200 and 299 then
    v_state := 'delivered';
  elsif p_delivery.attempt_count < 7 and (
    p_outcome in ('network_error', 'lease_expired')
    or (p_outcome = 'http' and (
      p_http_status in (408, 425, 429) or p_http_status between 500 and 599
    ))
  ) then
    -- A concurrent disable is also checked before any future claim.
    perform 1 from private.outbox_destinations
      where id = p_delivery.destination_id and disabled_at is null;
    v_state := case when found then 'pending' else 'cancelled' end;
  end if;

  update private.outbox_attempts
    set outcome = p_outcome, http_status = p_http_status, finished_at = v_now
    where delivery_id = p_delivery.id and attempt_number = p_delivery.attempt_count
      and finished_at is null;
  if not found then raise exception 'Outbox attempt missing or already finished'; end if;

  update private.outbox_deliveries
    set state = v_state, lease_token = null, lease_until = null,
      next_attempt_at = case when v_state = 'pending' then
        v_now + make_interval(secs => least(900, 30 * (1 << (attempt_count - 1))))
        else next_attempt_at end
    where id = p_delivery.id;
end;
$$;

-- Keep the original worker disabled until the authorization-aware RPC is installed.
create function api.internal_outbox_claim() returns jsonb
language sql stable set search_path = '' as $$ select null::jsonb $$;

create function api.internal_outbox_settle(
  p_delivery_id uuid, p_lease_token uuid, p_outcome text, p_http_status integer
) returns boolean
language plpgsql set search_path = ''
as $$
declare
  v_delivery private.outbox_deliveries;
begin
  if p_outcome is null or p_outcome not in ('http', 'network_error', 'destination_denied')
    or ((p_outcome = 'http') <> (p_http_status is not null))
    or (p_http_status is not null and p_http_status not between 100 and 599)
  then
    raise exception using errcode = '22023', message = 'Invalid outbox attempt result';
  end if;

  select * into v_delivery from private.outbox_deliveries
    where id = p_delivery_id and state = 'in_progress' and lease_token = p_lease_token
    for update;
  if not found or v_delivery.lease_until <= clock_timestamp() then return false; end if;

  perform private.outbox_finish_attempt(v_delivery, p_outcome, p_http_status);
  return true;
end;
$$;

revoke all on function api.internal_outbox_register_destination(uuid, text),
  api.internal_outbox_disable_destination(uuid),
  api.internal_outbox_claim(),
  api.internal_outbox_settle(uuid, uuid, text, integer),
  private.outbox_finish_attempt(private.outbox_deliveries, text, integer)
  from public, anon, authenticated;

grant execute on function api.internal_outbox_register_destination(uuid, text),
  api.internal_outbox_disable_destination(uuid),
  api.internal_outbox_claim(),
  api.internal_outbox_settle(uuid, uuid, text, integer),
  private.outbox_finish_attempt(private.outbox_deliveries, text, integer)
  to service_role;
