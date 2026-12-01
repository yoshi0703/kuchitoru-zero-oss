-- Minimal stand-ins for the cluster roles and Auth objects used by the Community migration.
create role anon;
create role authenticated;
create role service_role bypassrls;

create schema auth;
create table auth.users (
  id uuid primary key,
  email text not null unique,
  email_confirmed_at timestamptz,
  banned_until timestamptz,
  is_anonymous boolean not null default false
);

create table auth.sessions (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  not_after timestamptz
);

create function auth.jwt() returns jsonb
language sql stable
as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
$$;

create function auth.uid() returns uuid
language sql stable
as $$
  select (auth.jwt() ->> 'sub')::uuid
$$;

grant usage on schema auth to authenticated;
create schema extensions;
create extension pgcrypto with schema extensions;
