-- Run with psql after each migration commits in an isolated installation.
-- Set audit_present to false until the first owner-attestation migration.
\set ON_ERROR_STOP on
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role'] loop
    if has_any_column_privilege(role_name, 'private.meo_gbp_profiles', 'select')
      or has_any_column_privilege(role_name, 'private.meo_aio_jsonld_snapshots', 'select')
    then
      raise exception 'Legacy quarantine permits direct reads for %', role_name;
    end if;
  end loop;
end;
$$;
\if :audit_present
do $$
declare
  reader regprocedure := to_regprocedure('api.internal_meo_local_audit_inputs(uuid,uuid)');
  definition text;
begin
  if reader is null then raise exception 'Missing attested audit reader'; end if;
  definition := pg_get_functiondef(reader);
  if definition ~ 'meo_gbp_profiles|meo_aio_jsonld_snapshots'
    or definition !~ 'owner_attestation'
    or has_function_privilege('anon', reader, 'execute')
    or has_function_privilege('authenticated', reader, 'execute')
    or not has_function_privilege('service_role', reader, 'execute')
  then
    raise exception 'Unexpected audit reader privileges or provenance';
  end if;
end;
$$;
\else
do $$
begin
  if to_regprocedure('api.internal_meo_local_audit_inputs(uuid,uuid)') is not null then
    raise exception 'An audit reader exists before the owner-attestation migration';
  end if;
end;
$$;
\endif
