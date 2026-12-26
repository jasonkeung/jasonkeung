create table if not exists public.analytics_events (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  app text not null,
  event_type text not null check (event_type in ('pageview', 'search')),
  label text,
  path text not null,
  user_id uuid,
  email text,
  session_id text,
  ip_address text,
  metadata jsonb
);

create index if not exists analytics_events_app_type_created_at_idx
  on public.analytics_events (app, event_type, created_at);

create index if not exists analytics_events_created_at_idx
  on public.analytics_events (created_at desc);

create index if not exists analytics_events_user_id_idx
  on public.analytics_events (user_id)
  where user_id is not null;

create index if not exists analytics_events_session_id_idx
  on public.analytics_events (session_id)
  where session_id is not null;

alter table public.analytics_events enable row level security;
revoke all on public.analytics_events from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.analytics_events from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on public.analytics_events from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on public.analytics_events to service_role;
  end if;
end $$;
