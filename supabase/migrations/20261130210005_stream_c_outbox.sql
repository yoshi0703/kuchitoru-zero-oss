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
create or replace function api.internal_outbox_claim() returns jsonb
language sql stable set search_path = '' as $$ select null::jsonb $$;

-- The Developer API stores new report snapshots in its idempotency ledger.
-- Give each new report an opaque resource UUID without changing its API response.
alter table private.developer_api_operations
  add column report_id uuid check (report_id is null or operation = 'create_report');

create unique index developer_api_operations_report_id_idx
  on private.developer_api_operations (report_id) where report_id is not null;

alter table private.outbox_events
  drop constraint outbox_events_check,
  add constraint outbox_events_type_origin_check check (
    (event_type, origin) in (
      ('feedback.received', 'public_interview'),
      ('ranking.updated', 'manual_rank'),
      ('audit.completed', 'manual_health_audit'),
      ('report.generated', 'report_export'),
      ('report.generated', 'developer_report'),
      ('proposal.created', 'developer_proposal'),
      ('action.approval_requested', 'workspace_change_request'),
      ('action.completed', 'workspace_change_request'),
      ('action.failed', 'workspace_change_request'),
      ('action.completed', 'workspace_publication_record'),
      ('action.failed', 'workspace_publication_record')
    )
  );

-- The producer is installed with the recipient and source authorization checks.
