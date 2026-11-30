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

-- The QR and Developer API producer rollout is gated on recipient authorization.
-- The final outbox migration enables only sources that are safe to deliver.
