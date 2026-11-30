alter table api.stores add column recovery_upgrade_marker text;
update api.stores set recovery_upgrade_marker = 'committed'
where id = 'd0000000-0000-4000-8000-000000000011';
