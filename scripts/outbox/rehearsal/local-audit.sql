-- The receiver is already registered for this store and bound to audit:read.
-- Use the owner-authorized input and completion paths with generated evidence.
do $$
declare
  v_owner uuid := 'e1000000-0000-4000-8000-000000000001';
  v_store uuid := 'e1000000-0000-4000-8000-000000000002';
  v_recipient uuid := 'e1000000-0000-4000-8000-000000000003';
  v_session uuid := 'e1000000-0000-4000-8000-000000000005';
  v_revision uuid;
  v_settings_version timestamptz;
  v_statuses jsonb := '{"name":"match","address":"unknown","phone":"unknown","website":"unknown","faq":"unknown",
    "live_website_jsonld":"unknown","search_indexing":"unknown","external_citations":"unknown","ai_visibility":"unknown"}';
begin
  select updated_at into strict v_settings_version from api.stores where id = v_store;
  perform api.internal_meo_local_audit_save(v_owner, v_store, null,
    '{"name":"Synthetic outbox rehearsal"}', null, true, true, v_settings_version, repeat('3',64), repeat('4',64));
  select revision into strict v_revision from private.meo_local_audit_first_party where store_id = v_store;
  if exists (select 1 from private.outbox_events where event_type = 'audit.completed') then
    raise exception 'Saving inputs implicitly queued an audit notice';
  end if;

  perform api.internal_meo_local_audit_complete(v_owner, v_store, v_session, v_revision,
    v_settings_version, v_statuses, null, false, repeat('3',64), repeat('5',64));
  if exists (select 1 from private.outbox_events where event_type = 'audit.completed') then
    raise exception 'A completed audit without a selected receiver implicitly queued a notice';
  end if;
  perform api.internal_meo_local_audit_save(v_owner, v_store, v_revision,
    '{"name":"Synthetic outbox rehearsal"}', null, true, true, v_settings_version, repeat('5',64), repeat('6',64));
  select revision into strict v_revision from private.meo_local_audit_first_party where store_id = v_store;
  perform api.internal_meo_local_audit_complete(v_owner, v_store, v_session, v_revision,
    v_settings_version, v_statuses, v_recipient, true, repeat('6',64), repeat('7',64));
  perform api.internal_meo_local_audit_complete(v_owner, v_store, v_session, v_revision,
    v_settings_version, v_statuses, v_recipient, true, repeat('6',64), repeat('7',64));
  if (select count(*) from private.outbox_deliveries delivery
      join private.outbox_events event on event.id = delivery.event_id
      join private.meo_local_audit_runs run on run.id = event.resource_id and run.store_id = event.store_id
      where event.event_type = 'audit.completed' and event.origin = 'local_first_party_audit'
        and delivery.destination_id = v_recipient and run.evidence_revision = v_revision) <> 1 then
    raise exception 'A completed audit did not queue exactly one notice to the selected receiver';
  end if;
end;
$$;
