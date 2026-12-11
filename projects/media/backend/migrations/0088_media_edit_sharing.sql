create table if not exists public.media_edit_sharing (
  owner_id uuid not null,
  edit_id uuid not null,
  mode text not null check (mode in ('private', 'link', 'public')),
  emails text[] not null default '{}',
  token text,
  primary key (owner_id, edit_id),
  foreign key (owner_id, edit_id) references public.media_edits (owner_id, id) on delete cascade,
  check (cardinality(emails) <= 100 and (mode = 'private' or cardinality(emails) = 0)),
  check ((mode = 'link') = (token is not null)),
  check (token ~ '^[A-Za-z0-9_-]{43}$')
);

alter table public.media_edit_sharing enable row level security;
revoke all on public.media_edit_sharing from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.media_edit_sharing from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on public.media_edit_sharing from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on public.media_edit_sharing to service_role;
  end if;
end $$;
