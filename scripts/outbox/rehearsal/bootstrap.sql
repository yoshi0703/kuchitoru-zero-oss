-- Minimal Supabase roles and Auth relations for the disposable PostgreSQL 17 fixture.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (
  id uuid primary key,
  email text,
  email_confirmed_at timestamptz,
  is_anonymous boolean not null default false,
  banned_until timestamptz,
  raw_app_meta_data jsonb,
  raw_user_meta_data jsonb
);
create table auth.sessions (
  id uuid primary key,
  user_id uuid not null references auth.users(id),
  not_after timestamptz
);
create function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function auth.jwt() returns jsonb language sql stable
  as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
create schema extensions;
create extension pgcrypto with schema extensions;

\getenv writer_password OUTBOX_REHEARSAL_WRITER_PASSWORD
create role outbox_receiver login password :'writer_password';
create table public.outbox_example_events (
  event_id uuid primary key,
  event_type text not null,
  received_at timestamptz not null default now()
);
grant select, insert on public.outbox_example_events to outbox_receiver;
