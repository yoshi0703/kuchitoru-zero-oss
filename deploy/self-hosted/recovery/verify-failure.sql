begin read only;

do $$
begin
  if (select recovery_upgrade_marker from api.stores
      where id = 'd0000000-0000-4000-8000-000000000011') is distinct from 'committed'
     or not exists (
       select from supabase_migrations.schema_migrations
       where version = '99999999999997' and name = 'recovery_committed'
     ) then
    raise exception 'The earlier successful migration or its recorded version is missing';
  end if;

  if exists (
       select from pg_attribute
       where attrelid = 'api.stores'::regclass and not attisdropped
         and attname in ('recovery_failed_marker', 'recovery_unreachable_marker')
     )
     or exists (
       select from supabase_migrations.schema_migrations
       where version in ('99999999999998', '99999999999999')
     ) then
    raise exception 'The failed or subsequent migration left schema or history changes';
  end if;
end
$$;

rollback;
