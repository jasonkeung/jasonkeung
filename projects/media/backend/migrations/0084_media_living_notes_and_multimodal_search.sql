create table if not exists public.media_asset_notes (
  owner_id uuid not null,
  asset_id uuid not null,
  title text not null default '',
  auto_summary text not null default '',
  context_json jsonb not null default '{}',
  user_note text not null default '',
  context_hash text not null default '',
  day_note_hash text not null default '',
  updated_at timestamptz not null default now(),
  primary key (owner_id, asset_id),
  foreign key (owner_id, asset_id) references public.media_assets (owner_id, id) on delete cascade
);

create table if not exists public.media_day_notes (
  owner_id uuid not null,
  day_date date not null,
  locations text[] not null default '{}',
  people_ids uuid[] not null default '{}',
  auto_summary text not null default '',
  user_note text not null default '',
  embedding vector(1536),
  source_hash text not null default '',
  updated_at timestamptz not null default now(),
  primary key (owner_id, day_date)
);

alter table public.media_asset_notes enable row level security;
alter table public.media_day_notes enable row level security;

create index if not exists media_assets_owner_note_time_idx
  on public.media_assets (owner_id, coalesce(captured_at, created_at), id);

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on public.media_asset_notes, public.media_day_notes to service_role;
  end if;

  if not exists (
    select 1 from pg_attribute
    where attrelid = 'public.media_moments'::regclass
      and attname = 'search_document' and not attisdropped
  ) then
    alter table public.media_moments add column search_document text;
    drop index if exists public.media_moments_search_idx;
    alter table public.media_moments drop column if exists search_text;
    alter table public.media_moments add column search_text tsvector
      generated always as (to_tsvector('simple'::regconfig, coalesce(search_document, description))) stored;
    create index media_moments_search_idx on public.media_moments using gin (search_text);
  end if;
end
$$;
