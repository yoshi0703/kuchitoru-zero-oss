-- PostgreSQL expands a row-valued IN check when restoring a schema dump.
-- Spell out the same permitted pairs so restored schemas compare identically.
alter table private.outbox_events
  drop constraint outbox_events_type_origin_check,
  add constraint outbox_events_type_origin_check check (
    case event_type
      when 'feedback.received' then origin = 'public_interview'
      when 'ranking.updated' then origin = 'manual_rank'
      when 'audit.completed' then origin = 'manual_health_audit'
      when 'report.generated' then origin in ('report_export', 'developer_report')
      when 'proposal.created' then origin = 'developer_proposal'
      when 'action.approval_requested' then origin = 'workspace_change_request'
      when 'action.completed' then origin in ('workspace_change_request', 'workspace_publication_record')
      when 'action.failed' then origin in ('workspace_change_request', 'workspace_publication_record')
      else false
    end
  );
