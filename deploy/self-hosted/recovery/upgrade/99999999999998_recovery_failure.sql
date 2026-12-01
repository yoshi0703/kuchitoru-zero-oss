alter table api.stores add column recovery_failed_marker text;
update api.interview_messages set content = 'Failed migration write'
where store_id = 'd0000000-0000-4000-8000-000000000011';

do $$
begin
  raise exception 'recovery rehearsal: injected upgrade failure';
end
$$;
