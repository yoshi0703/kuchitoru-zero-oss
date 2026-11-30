-- Remove hooks from checkouts that had already applied the earlier candidate.
drop trigger if exists outbox_feedback_received on api.interview_sessions;
drop trigger if exists outbox_ranking_updated on private.meo_rank_observations;
drop trigger if exists outbox_audit_completed on private.meo_manual_health_diagnoses;
drop trigger if exists outbox_report_generated on private.meo_export_requests;
drop trigger if exists outbox_workspace_action on private.zero_meo_change_requests;
drop trigger if exists outbox_workspace_action_transition on private.zero_meo_change_requests;
drop trigger if exists outbox_publication_record on private.meo_post_publication_events;
drop trigger if exists outbox_consented_feedback_received on private.developer_api_survey_consent;
drop trigger if exists outbox_developer_artifact_created on private.developer_api_artifacts;
drop trigger if exists outbox_developer_proposal_created on private.developer_api_proposals;
drop trigger if exists outbox_developer_report_generated on private.developer_api_operations;
drop function if exists private.outbox_capture_event();
drop function if exists private.outbox_capture_developer_event();

-- The previous worker cannot claim work after this migration.
create or replace function api.internal_outbox_claim() returns jsonb
language sql stable set search_path = '' as $$ select null::jsonb $$;
revoke execute on function api.internal_outbox_claim() from service_role;
drop function api.internal_outbox_register_destination(uuid, text);

alter table private.outbox_destinations
  add column recipient_token_id uuid references private.developer_api_tokens(id) on delete set null;
alter table private.outbox_events
  add column source_token_id uuid references private.developer_api_tokens(id) on delete set null,
  add column source_operation text check (
    source_operation in ('create_report', 'record_report', 'create_proposal', 'record_proposal')
  );
create index outbox_destination_recipient_idx on private.outbox_destinations (recipient_token_id)
  where recipient_token_id is not null;
create index outbox_event_source_token_idx on private.outbox_events (source_token_id)
  where source_token_id is not null;

alter table private.outbox_attempts
  drop constraint outbox_attempts_outcome_check,
  add constraint outbox_attempts_outcome_check check (
    outcome in ('http', 'network_error', 'destination_denied', 'lease_expired', 'authorization_denied')
  );

-- Old rows carry neither verified source nor recipient authority. Keep their
-- history but retire every outstanding delivery and disable old destinations.
update private.outbox_attempts attempt
set outcome = 'authorization_denied', finished_at = clock_timestamp()
from private.outbox_deliveries delivery
where attempt.delivery_id = delivery.id and attempt.finished_at is null
  and delivery.state in ('pending', 'in_progress');
update private.outbox_deliveries
set state = 'cancelled', lease_token = null, lease_until = null
where state in ('pending', 'in_progress');
update private.outbox_destinations set disabled_at = clock_timestamp()
where disabled_at is null;

create function private.outbox_keep_destination_binding() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if (old.store_id, old.url) is distinct from (new.store_id, new.url)
    or (new.recipient_token_id is not null and new.recipient_token_id is distinct from old.recipient_token_id)
    or (old.disabled_at is not null and new.disabled_at is distinct from old.disabled_at)
  then raise exception using errcode = '22023', message = 'OUTBOX_DESTINATION_BINDING_IS_IMMUTABLE'; end if;
  return new;
end;
$$;
revoke all on function private.outbox_keep_destination_binding() from public, anon, authenticated, service_role;
create trigger outbox_keep_destination_binding
  before update of store_id, url, recipient_token_id, disabled_at on private.outbox_destinations
  for each row execute function private.outbox_keep_destination_binding();

create function private.outbox_token_has_scope(p_token_id uuid, p_store_id uuid, p_scope text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from private.developer_api_tokens token
    join auth.users member on member.id = token.member_id
    where token.id = p_token_id and token.revoked_at is null and token.expires_at > statement_timestamp()
      and member.is_anonymous is false and member.email_confirmed_at is not null
      and (member.banned_until is null or member.banned_until <= statement_timestamp())
      and p_store_id = any(token.location_ids) and p_scope = any(token.scopes)
      and exists (
        select 1 from jsonb_array_elements(api.internal_zero_meo_accessible_stores(token.member_id)) store
        where store ->> 'id' = p_store_id::text and store ->> 'access_role' in ('owner', 'admin')
      )
  );
$$;

create function private.outbox_artifact_has_local_evidence(
  p_artifact private.developer_api_artifacts
) returns boolean language sql stable set search_path = '' as $$
  -- owned_profile survey state is derived by C from the store row. A URL,
  -- operator assertion, legacy record, or Developer API QR consent cannot
  -- authorize webhook delivery.
  select not exists (
    select 1 from unnest(p_artifact.evidence_ids) item(id)
    where not exists (
      select 1 from private.developer_api_evidence evidence
      where evidence.id = item.id and evidence.location_id = p_artifact.location_id
        and evidence.kind = 'owned_profile' and evidence.retired_at is null
        and evidence.source_url is null and evidence.source_origin is null
        and evidence.facts ->> 'metric' = 'survey_published'
        and evidence.facts ->> 'state' in ('present', 'missing')
        and exists (
          select 1 from private.developer_api_evidence_operations operation
          where operation.location_id = evidence.location_id and operation.member_id = evidence.recorded_by
            and operation.result #>> '{data,id}' = evidence.id::text
        )
    )
  );
$$;

create function private.outbox_source_is_allowed(p_event private.outbox_events)
returns boolean language sql stable set search_path = '' as $$
  select case
    when p_event.source_operation = 'create_report'
      and (p_event.event_type, p_event.origin) = ('report.generated', 'developer_report') then exists (
        select 1 from private.developer_api_location_reports report
        where report.id = p_event.resource_id and report.location_id = p_event.store_id
      )
    when p_event.source_operation = 'create_proposal'
      and (p_event.event_type, p_event.origin) = ('proposal.created', 'developer_proposal') then exists (
        select 1 from private.developer_api_proposals proposal
        where proposal.id = p_event.resource_id and proposal.location_id = p_event.store_id
          and proposal.kind = 'verify_location_status'
      )
    when (p_event.source_operation, p_event.event_type, p_event.origin) in (
      ('record_report', 'report.generated', 'developer_report'),
      ('record_proposal', 'proposal.created', 'developer_proposal')
    ) then exists (
      select 1 from private.developer_api_artifacts artifact
      where artifact.id = p_event.resource_id and artifact.location_id = p_event.store_id
        and p_event.source_operation = 'record_' || artifact.operation
        and private.outbox_artifact_has_local_evidence(artifact)
    )
    else false
  end;
$$;

create function private.outbox_delivery_is_authorized(p_event_id uuid, p_destination_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.outbox_events event
    join private.outbox_destinations destination on destination.store_id = event.store_id
    cross join lateral (
      select case event.event_type
        when 'report.generated' then 'reports:write'
        when 'proposal.created' then 'proposals:write'
      end as required
    ) scope
    where event.id = p_event_id and destination.id = p_destination_id and destination.disabled_at is null
      and private.outbox_source_is_allowed(event)
      and private.outbox_token_has_scope(event.source_token_id, event.store_id, scope.required)
      and private.outbox_token_has_scope(destination.recipient_token_id, event.store_id, scope.required)
  );
$$;

create function api.internal_outbox_register_destination(
  p_store_id uuid, p_url text, p_recipient_token_id uuid
) returns uuid language plpgsql set search_path = '' as $$
declare
  v_destination_id uuid;
begin
  if not (private.outbox_token_has_scope(p_recipient_token_id, p_store_id, 'reports:write')
    or private.outbox_token_has_scope(p_recipient_token_id, p_store_id, 'proposals:write'))
  then raise exception using errcode = '42501', message = 'OUTBOX_RECIPIENT_NOT_AUTHORIZED'; end if;

  insert into private.outbox_destinations as destination (store_id, url, recipient_token_id)
    values (p_store_id, p_url, p_recipient_token_id)
  on conflict (store_id, url) where disabled_at is null do update set url = excluded.url
    where destination.recipient_token_id = excluded.recipient_token_id
  returning id into v_destination_id;

  if v_destination_id is null then
    raise exception using errcode = '22023', message = 'OUTBOX_DESTINATION_ALREADY_BOUND';
  end if;
  return v_destination_id;
end;
$$;

create function private.outbox_capture_developer_operation() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_event private.outbox_events;
  v_event_id uuid;
  v_scope text;
begin
  v_event.source_token_id := new.token_id;
  v_event.source_operation := new.operation;
  if new.operation in ('record_report', 'record_proposal') then
    v_event.resource_id := (new.response ->> 'id')::uuid;
    select artifact.location_id into v_event.store_id
    from private.developer_api_artifacts artifact where artifact.id = v_event.resource_id;
  elsif new.operation = 'create_report' then
    v_event.resource_id := (new.response #>> '{data,id}')::uuid;
    select report.location_id into v_event.store_id
    from private.developer_api_location_reports report where report.id = v_event.resource_id;
  else
    v_event.resource_id := (new.response #>> '{data,id}')::uuid;
    select proposal.location_id into v_event.store_id
    from private.developer_api_proposals proposal where proposal.id = v_event.resource_id;
  end if;

  if new.operation in ('record_report', 'create_report') then
    v_event.event_type := 'report.generated';
    v_event.origin := 'developer_report';
    v_scope := 'reports:write';
  else
    v_event.event_type := 'proposal.created';
    v_event.origin := 'developer_proposal';
    v_scope := 'proposals:write';
  end if;

  if not private.outbox_source_is_allowed(v_event)
    or not private.outbox_token_has_scope(new.token_id, v_event.store_id, v_scope)
  then return new; end if;

  insert into private.outbox_events (store_id, event_type, origin, resource_id, source_token_id, source_operation)
    values (v_event.store_id, v_event.event_type, v_event.origin, v_event.resource_id, new.token_id, new.operation)
    returning id into v_event_id;
  insert into private.outbox_deliveries (event_id, destination_id)
    select v_event_id, destination.id from private.outbox_destinations destination
    where destination.store_id = v_event.store_id and destination.disabled_at is null
      and private.outbox_token_has_scope(destination.recipient_token_id, v_event.store_id, v_scope);
  return new;
end;
$$;

create or replace function private.outbox_finish_attempt(
  p_delivery private.outbox_deliveries, p_outcome text, p_http_status integer
) returns void
language plpgsql set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_state text := 'failed';
begin
  if p_outcome = 'authorization_denied' then
    v_state := 'cancelled';
  elsif p_outcome = 'http' and p_http_status between 200 and 299 then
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

create function api.internal_outbox_claim_v2() returns jsonb
language plpgsql set search_path = ''
as $$
declare
  v_delivery private.outbox_deliveries;
  v_destination private.outbox_destinations;
  v_event private.outbox_events;
  v_now timestamptz := clock_timestamp();
begin
  select d.* into v_delivery from private.outbox_deliveries d
    where (d.state = 'pending' and d.next_attempt_at <= v_now)
      or (d.state = 'in_progress' and d.lease_until <= v_now)
    order by case when d.state = 'pending' then d.next_attempt_at else d.lease_until end, d.id
    limit 1 for update skip locked;
  if not found then return null; end if;

  if not private.outbox_delivery_is_authorized(v_delivery.event_id, v_delivery.destination_id) then
    if v_delivery.state = 'in_progress' then
      perform private.outbox_finish_attempt(v_delivery, 'authorization_denied', null);
    else
      update private.outbox_deliveries set state = 'cancelled' where id = v_delivery.id;
    end if;
    return jsonb_build_object('skipped', true);
  end if;

  if v_delivery.state = 'in_progress' then
    perform private.outbox_finish_attempt(v_delivery, 'lease_expired', null);
    return jsonb_build_object('skipped', true);
  end if;

  select * into strict v_destination from private.outbox_destinations
    where id = v_delivery.destination_id;
  if v_destination.disabled_at is not null then
    update private.outbox_deliveries set state = 'cancelled' where id = v_delivery.id;
    return jsonb_build_object('skipped', true);
  end if;

  update private.outbox_deliveries
    set state = 'in_progress', attempt_count = attempt_count + 1,
      lease_token = gen_random_uuid(), lease_until = v_now + interval '60 seconds'
    where id = v_delivery.id returning * into v_delivery;
  insert into private.outbox_attempts (delivery_id, attempt_number, started_at)
    values (v_delivery.id, v_delivery.attempt_count, v_now);

  select * into strict v_event from private.outbox_events where id = v_delivery.event_id;
  return jsonb_build_object(
    'deliveryId', v_delivery.id, 'attempt', v_delivery.attempt_count,
    'leaseToken', v_delivery.lease_token,
    'leaseUntil', floor(extract(epoch from v_delivery.lease_until) * 1000)::bigint,
    'destinationId', v_destination.id,
    'url', v_destination.url,
    'event', jsonb_build_object(
      'version', 1, 'id', v_event.id, 'type', v_event.event_type, 'origin', v_event.origin,
      'storeId', v_event.store_id, 'resourceId', v_event.resource_id,
      'occurredAt', to_char(v_event.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    )
  );
end;
$$;

create function api.internal_outbox_authorize_delivery(p_delivery_id uuid, p_lease_token uuid, p_expected_url text)
returns boolean language plpgsql set search_path = '' as $$
declare
  v_delivery private.outbox_deliveries;
begin
  select * into v_delivery from private.outbox_deliveries
    where id = p_delivery_id and state = 'in_progress' and lease_token = p_lease_token
    for update;
  if not found or v_delivery.lease_until <= clock_timestamp() then return false; end if;

  if not private.outbox_delivery_is_authorized(v_delivery.event_id, v_delivery.destination_id)
    or not exists (
      select 1 from private.outbox_destinations destination
      where destination.id = v_delivery.destination_id and destination.url = p_expected_url
    ) then
    perform private.outbox_finish_attempt(v_delivery, 'authorization_denied', null);
    return false;
  end if;
  return true;
end;
$$;

revoke all on function
  private.outbox_token_has_scope(uuid, uuid, text),
  private.outbox_artifact_has_local_evidence(private.developer_api_artifacts),
  private.outbox_source_is_allowed(private.outbox_events),
  private.outbox_delivery_is_authorized(uuid, uuid),
  private.outbox_capture_developer_operation(),
  api.internal_outbox_register_destination(uuid, text, uuid),
  api.internal_outbox_claim_v2(),
  api.internal_outbox_authorize_delivery(uuid, uuid, text)
  from public, anon, authenticated, service_role;

grant execute on function
  private.outbox_token_has_scope(uuid, uuid, text),
  private.outbox_delivery_is_authorized(uuid, uuid),
  api.internal_outbox_register_destination(uuid, text, uuid),
  api.internal_outbox_claim_v2(),
  api.internal_outbox_authorize_delivery(uuid, uuid, text) to service_role;

-- New report/proposal operations insert a ledger row. Replay and historical
-- materialization only read or update it and cannot queue new deliveries.
create trigger outbox_developer_operation_created
  after insert on private.developer_api_operations
  for each row when (new.operation in ('create_report', 'record_report', 'create_proposal', 'record_proposal'))
  execute function private.outbox_capture_developer_operation();
