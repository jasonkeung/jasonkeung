alter table public.media_speakers
  add column if not exists aliases text[] not null default '{}',
  add column if not exists relationship text not null default '',
  add column if not exists notes text not null default '',
  add column if not exists preferred_languages text[] not null default '{}',
  add column if not exists updated_at timestamptz not null default now();

create table if not exists public.media_speaker_decisions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  asset_id uuid not null,
  start_ms bigint not null check (start_ms >= 0),
  end_ms bigint not null check (end_ms > start_ms),
  diarization_label text,
  speaker_id uuid references public.media_speakers (id) on delete set null,
  action text not null check (action in ('assign', 'clear')),
  scope text not null default 'cluster' check (scope in ('cluster', 'line')),
  created_at timestamptz not null default now(),
  foreign key (owner_id, asset_id) references public.media_assets (owner_id, id) on delete cascade
);

create index if not exists media_speaker_decisions_asset_idx
  on public.media_speaker_decisions (owner_id, asset_id, created_at, id);

alter table public.media_speaker_decisions enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_attribute
    where attrelid = 'public.media_utterances'::regclass
      and attname = 'speaker_source' and not attisdropped
  ) then
    alter table public.media_utterances
      add column if not exists speaker_source text not null default 'diarization'
        check (speaker_source in ('diarization', 'manual', 'voice', 'context'));

    with existing_assignments as (
      update public.media_utterances set speaker_source = 'manual' where speaker_id is not null
      returning owner_id, asset_id, start_ms, end_ms, diarization_label, speaker_id, created_at
    )
    insert into public.media_speaker_decisions (
      owner_id, asset_id, start_ms, end_ms, diarization_label, speaker_id, created_at, action, scope
    )
    select owner_id, asset_id, start_ms, end_ms, diarization_label, speaker_id, created_at, 'assign', 'line'
    from existing_assignments;
  end if;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on public.media_speaker_decisions to service_role;
  end if;
end
$$;

alter table public.media_utterances
  add column if not exists speaker_confidence real
    check (speaker_confidence is null or (speaker_confidence >= 0 and speaker_confidence <= 1));
