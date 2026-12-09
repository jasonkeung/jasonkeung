create table if not exists public.media_person_portraits (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  speaker_id uuid not null,
  storage_key text not null check (storage_key <> ''),
  status text not null default 'pending' check (status in ('pending', 'ready', 'unusable')),
  model_version text,
  embedding vector(128),
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (owner_id, speaker_id) references public.media_speakers (owner_id, id) on delete cascade
);

create table if not exists public.media_visual_people (
  owner_id uuid not null,
  asset_id uuid not null,
  frame_ms bigint not null check (frame_ms >= 0),
  speaker_id uuid not null,
  state text not null check (state in ('suggested', 'confirmed', 'rejected')),
  score real check (score is null or (score >= -1 and score <= 1)),
  model_version text not null default 'sface_yunet_v1',
  updated_at timestamptz not null default now(),
  primary key (owner_id, asset_id, frame_ms, speaker_id),
  foreign key (owner_id, asset_id) references public.media_assets (owner_id, id) on delete cascade,
  foreign key (owner_id, speaker_id) references public.media_speakers (owner_id, id) on delete cascade
);

create index if not exists media_visual_people_review_idx
  on public.media_visual_people (owner_id, state, speaker_id, asset_id);
create index if not exists media_person_portraits_owner_speaker_idx
  on public.media_person_portraits (owner_id, speaker_id, status);

alter table public.media_day_notes add column if not exists visible_people_ids uuid[] not null default '{}';

alter table public.media_person_portraits enable row level security;
alter table public.media_visual_people enable row level security;
revoke all on public.media_person_portraits, public.media_visual_people from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.media_person_portraits, public.media_visual_people from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on public.media_person_portraits, public.media_visual_people from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on public.media_person_portraits, public.media_visual_people to service_role;
  end if;
end $$;
