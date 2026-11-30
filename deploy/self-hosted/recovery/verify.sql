begin read only;

do $$
begin
  if (
    select array_agg(
      array[users.email, stores.name, sessions.locale, messages.content, limits.retention_days::text]
      order by users.email
    )
    from auth.users
    join api.stores on stores.owner_id = users.id
    join api.interview_sessions sessions on sessions.store_id = stores.id
    join api.interview_messages messages on messages.session_id = sessions.id
      and messages.store_id = stores.id
    join private.store_runtime_limits limits on limits.store_id = stores.id
  ) is distinct from array[
    ['rehearsal-a@example.test', 'Rehearsal Cafe A', 'ja', 'おいしいコーヒー', '45'],
    ['rehearsal-b@example.test', 'Rehearsal Cafe B', 'en', 'Good tea', '90']
  ] then
    raise exception 'Recovery fixture rows or relationships differ';
  end if;

  if has_schema_privilege('authenticated', 'private', 'USAGE')
     or has_schema_privilege('anon', 'api', 'USAGE')
     or not has_schema_privilege('service_role', 'private', 'USAGE') then
    raise exception 'Recovery schema access grants differ';
  end if;
end
$$;

-- Use the actual Community policies as an ordinary role. Each owner must see
-- exactly their own fixture, and the same subject with an anonymous claim sees none.
set local role authenticated;
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-000000000001"}';

do $$
begin
  if (select array_agg(name) from api.stores) is distinct from array['Rehearsal Cafe A']
     or (select array_agg(locale) from api.interview_sessions) is distinct from array['ja']
     or (select array_agg(content) from api.interview_messages) is distinct from array['おいしいコーヒー'] then
    raise exception 'Owner A cannot see exactly their own rows';
  end if;
end
$$;

set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-000000000002"}';

do $$
begin
  if (select array_agg(name) from api.stores) is distinct from array['Rehearsal Cafe B']
     or (select array_agg(locale) from api.interview_sessions) is distinct from array['en']
     or (select array_agg(content) from api.interview_messages) is distinct from array['Good tea'] then
    raise exception 'Owner B cannot see exactly their own rows';
  end if;
end
$$;

set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-000000000001","is_anonymous":true}';

do $$
begin
  if exists (select from api.stores)
     or exists (select from api.interview_sessions)
     or exists (select from api.interview_messages) then
    raise exception 'Anonymous sign-in can see owner rows';
  end if;
end
$$;

rollback;
