create table if not exists public.media_voice_samples (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  asset_id uuid not null,
  diarization_label text not null,
  start_ms bigint not null check (start_ms >= 0),
  end_ms bigint not null check (end_ms > start_ms),
  model_version text not null default 'campplus_zh_en_v1',
  embedding vector(192) not null,
  quality real not null default 1.0 check (quality >= 0 and quality <= 1),
  speaker_id uuid references public.media_speakers (id) on delete set null,
  is_confirmed boolean not null default false,
  ignored boolean not null default false,
  batch_operation_id uuid,
  created_at timestamptz not null default now(),
  foreign key (owner_id, asset_id) references public.media_assets (owner_id, id) on delete cascade
);

create unique index if not exists media_voice_samples_unique
  on public.media_voice_samples (owner_id, asset_id, diarization_label, start_ms, end_ms, model_version);
create index if not exists media_voice_samples_owner_speaker_idx
  on public.media_voice_samples (owner_id, model_version, speaker_id);

create table if not exists public.media_voice_rejections (
  owner_id uuid not null,
  sample_a uuid not null references public.media_voice_samples (id) on delete cascade,
  sample_b uuid not null references public.media_voice_samples (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (owner_id, sample_a, sample_b),
  check (sample_a < sample_b)
);

alter table public.media_utterances add column if not exists voice_operation_id uuid;
alter table public.media_voice_samples enable row level security;
alter table public.media_voice_rejections enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on public.media_voice_samples, public.media_voice_rejections to service_role;
  end if;
end
$$;
