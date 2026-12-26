-- Standalone PostgreSQL schema for Jason Keung (Games + Media).
-- Requires PostgreSQL 15+ with the pgvector extension (e.g. pgvector/pgvector:pg17).
-- Applies the combined state of migrations 0021-0030 and 0080-0088 without
-- Supabase-specific auth.users foreign keys, auth.uid() defaults, or RLS roles.

begin;

create extension if not exists vector;

-- =============================================================================
-- Games: Wordle
-- =============================================================================

create table if not exists public.wordle_player_stats (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  played integer not null default 0,
  wins integer not null default 0,
  current_streak integer not null default 0,
  max_streak integer not null default 0,
  distribution jsonb not null default '[0,0,0,0,0,0]'::jsonb,
  last_recorded_game_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id)
);

create index if not exists wordle_player_stats_user_id_idx
  on public.wordle_player_stats (user_id);

create table if not exists public.wordle_player_games (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  game_id text not null,
  answer text not null,
  guesses jsonb not null default '[]'::jsonb,
  evaluations jsonb not null default '[]'::jsonb,
  won boolean not null default false,
  guess_count integer not null default 0,
  played_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (user_id, game_id)
);

create index if not exists wordle_player_games_user_played_at_idx
  on public.wordle_player_games (user_id, played_at desc);

-- =============================================================================
-- Games: Word Hunt
-- =============================================================================

create table if not exists public.wordhunt_player_stats (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  games_played integer not null default 0,
  best_score integer not null default 0,
  best_word text not null default '',
  best_word_score integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id)
);

create index if not exists wordhunt_player_stats_user_id_idx
  on public.wordhunt_player_stats (user_id);

create table if not exists public.wordhunt_player_games (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  game_id text not null,
  letters jsonb not null default '[]'::jsonb,
  grid_size integer not null default 5,
  score integer not null default 0,
  found_words jsonb not null default '[]'::jsonb,
  played_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (user_id, game_id)
);

create index if not exists wordhunt_player_games_user_played_at_idx
  on public.wordhunt_player_games (user_id, played_at desc);

-- =============================================================================
-- Games: Connections
-- =============================================================================

create table if not exists public.connections_games (
  id uuid primary key default gen_random_uuid(),
  code text not null,
  creator_id uuid,
  title text,
  categories jsonb not null,
  visibility text not null default 'public' check (visibility in ('public', 'private')),
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (code)
);

create index if not exists connections_games_creator_id_idx
  on public.connections_games (creator_id);

create index if not exists connections_games_gallery_idx
  on public.connections_games (created_at desc)
  where visibility = 'public' and deleted_at is null;

create table if not exists public.connections_player_stats (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  played integer not null default 0,
  wins integer not null default 0,
  current_streak integer not null default 0,
  max_streak integer not null default 0,
  mistake_distribution jsonb not null default '[0,0,0,0,0]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id)
);

create index if not exists connections_player_stats_user_id_idx
  on public.connections_player_stats (user_id);

create table if not exists public.connections_player_plays (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  game_id uuid references public.connections_games(id) on delete set null,
  code text not null,
  title text,
  won boolean not null default false,
  mistakes integer not null default 0,
  played_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (user_id, code)
);

create index if not exists connections_player_plays_user_played_at_idx
  on public.connections_player_plays (user_id, played_at desc);

-- =============================================================================
-- Media catalog, search, edits, and job queue
-- =============================================================================

create table if not exists public.media_devices (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  name text not null check (char_length(btrim(name)) between 1 and 100),
  auto_clear_verified boolean not null default false,
  created_at timestamptz not null default now(),
  unique (owner_id, id)
);

create table if not exists public.media_assets (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  device_id uuid,
  storage_key text not null check (storage_key <> ''),
  sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
  filename text not null check (filename <> ''),
  media_type text not null check (media_type in ('video', 'image', 'audio')),
  content_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  etag text not null check (etag <> ''),
  status text not null check (status in ('adopted', 'verified')),
  captured_at timestamptz,
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now(),
  check (status <> 'verified' or sha256 is not null),
  unique (owner_id, id),
  unique (owner_id, storage_key),
  unique (owner_id, sha256),
  foreign key (owner_id, device_id) references public.media_devices (owner_id, id)
);

create index if not exists media_assets_library_idx
  on public.media_assets (owner_id, captured_at desc nulls last, created_at desc, id desc);
create index if not exists media_assets_device_idx
  on public.media_assets (owner_id, device_id);

create table if not exists public.media_derivatives (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  asset_id uuid not null,
  kind text not null check (kind in ('thumbnail', 'proxy', 'audio')),
  status text not null default 'pending' check (status in ('pending', 'processing', 'ready', 'failed')),
  storage_key text,
  created_at timestamptz not null default now(),
  check (status <> 'ready' or storage_key is not null),
  check (storage_key = 'derivatives/' || asset_id || '/' || case kind
    when 'thumbnail' then 'thumb.jpg' when 'proxy' then 'proxy_720p.mp4' when 'audio' then 'audio.m4a'
  end),
  unique (owner_id, asset_id, kind),
  foreign key (owner_id, asset_id) references public.media_assets (owner_id, id) on delete cascade
);

create table if not exists public.media_collections (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  name text not null check (char_length(btrim(name)) between 1 and 200),
  created_at timestamptz not null default now(),
  unique (owner_id, id)
);

alter table public.media_collections
  add column if not exists kind text not null default 'collection' check (kind in ('collection', 'trip')),
  add column if not exists description text not null default '' check (char_length(description) <= 2000),
  add column if not exists suggestion_key text,
  add column if not exists updated_at timestamptz not null default now();

create unique index if not exists media_collections_owner_suggestion_idx
  on public.media_collections (owner_id, suggestion_key) where suggestion_key is not null;

create table if not exists public.media_collection_items (
  owner_id uuid not null,
  collection_id uuid not null,
  asset_id uuid not null,
  position integer not null default 0 check (position >= 0),
  created_at timestamptz not null default now(),
  primary key (owner_id, collection_id, asset_id),
  foreign key (owner_id, collection_id) references public.media_collections (owner_id, id) on delete cascade,
  foreign key (owner_id, asset_id) references public.media_assets (owner_id, id) on delete cascade
);

create table if not exists public.media_annotations (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  asset_id uuid not null,
  body text not null check (btrim(body) <> ''),
  offset_ms bigint check (offset_ms >= 0),
  created_at timestamptz not null default now(),
  foreign key (owner_id, asset_id) references public.media_assets (owner_id, id) on delete cascade
);

create table if not exists public.media_speakers (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  name text not null check (char_length(btrim(name)) between 1 and 100),
  is_recurring boolean not null default true,
  voice_embedding vector(256),
  created_at timestamptz not null default now(),
  unique (owner_id, id)
);

create table if not exists public.media_utterances (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  asset_id uuid not null,
  start_ms bigint not null check (start_ms >= 0),
  end_ms bigint not null check (end_ms > start_ms),
  speaker_id uuid,
  diarization_label text,
  confidence real check (confidence is null or (confidence >= 0 and confidence <= 1)),
  is_background boolean not null default false,
  language text not null default 'en' check (char_length(btrim(language)) between 2 and 20),
  text text not null check (btrim(text) <> ''),
  words jsonb not null default '[]',
  created_at timestamptz not null default now(),
  foreign key (owner_id, asset_id) references public.media_assets (owner_id, id) on delete cascade,
  foreign key (speaker_id) references public.media_speakers (id) on delete set null
);

create index if not exists media_utterances_asset_idx
  on public.media_utterances (owner_id, asset_id, start_ms);

create table if not exists public.media_moments (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  asset_id uuid not null,
  start_ms bigint not null check (start_ms >= 0),
  end_ms bigint not null check (end_ms > start_ms),
  source_kind text not null default 'transcript'
    check (source_kind in ('transcript', 'visual', 'annotation')),
  description text not null default '',
  metadata jsonb not null default '{}',
  search_document text,
  search_text tsvector generated always as (to_tsvector('simple'::regconfig, coalesce(search_document, description))) stored,
  embedding vector(1536),
  created_at timestamptz not null default now(),
  foreign key (owner_id, asset_id) references public.media_assets (owner_id, id) on delete cascade
);

create index if not exists media_moments_embedding_idx
  on public.media_moments using hnsw (embedding vector_cosine_ops);
create index if not exists media_moments_search_idx
  on public.media_moments using gin (search_text);
create index if not exists media_moments_asset_kind_idx
  on public.media_moments (owner_id, asset_id, source_kind, start_ms);

create table if not exists public.media_edits (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  asset_id uuid,
  title text not null default '' check (char_length(title) <= 200),
  status text not null default 'queued' check (status in ('draft', 'queued', 'rendering', 'ready', 'failed')),
  instructions jsonb not null,
  output_storage_key text,
  duration_ms bigint check (duration_ms is null or duration_ms >= 0),
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, id),
  check (status <> 'ready' or output_storage_key is not null),
  foreign key (owner_id, asset_id) references public.media_assets (owner_id, id) on delete cascade
);

create index if not exists media_edits_owner_created_idx
  on public.media_edits (owner_id, created_at desc, id desc);

create table if not exists public.media_caption_tracks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  asset_id uuid,
  edit_id uuid,
  language text not null check (char_length(btrim(language)) between 2 and 20),
  format text not null default 'vtt' check (format in ('vtt', 'srt')),
  include_background boolean not null default false,
  content text not null,
  created_at timestamptz not null default now(),
  check ((asset_id is not null) <> (edit_id is not null)),
  foreign key (owner_id, asset_id) references public.media_assets (owner_id, id) on delete cascade,
  foreign key (owner_id, edit_id) references public.media_edits (owner_id, id) on delete cascade
);

create unique index if not exists media_caption_tracks_asset_unique
  on public.media_caption_tracks (owner_id, asset_id, language, format, include_background)
  where asset_id is not null;
create unique index if not exists media_caption_tracks_edit_unique
  on public.media_caption_tracks (owner_id, edit_id, language, format, include_background)
  where edit_id is not null;

create table if not exists public.media_jobs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  asset_id uuid,
  edit_id uuid,
  job_type text not null check (job_type <> ''),
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'failed')),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 3 check (max_attempts > 0),
  worker_id text,
  error text,
  payload jsonb not null default '{}',
  available_at timestamptz not null default now(),
  claimed_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  check ((asset_id is not null) <> (edit_id is not null)),
  foreign key (owner_id, asset_id) references public.media_assets (owner_id, id) on delete cascade,
  foreign key (owner_id, edit_id) references public.media_edits (owner_id, id) on delete cascade
);

create index if not exists media_jobs_queue_idx
  on public.media_jobs (available_at, created_at, id) where status = 'queued';
create unique index if not exists media_jobs_asset_unique
  on public.media_jobs (owner_id, asset_id, job_type)
  where asset_id is not null;
create unique index if not exists media_jobs_edit_unique
  on public.media_jobs (owner_id, edit_id, job_type)
  where edit_id is not null;

create table if not exists public.media_api_tokens (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  name text not null check (char_length(btrim(name)) between 1 and 100),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  scopes text[] not null check (
    cardinality(scopes) > 0
    and array_position(scopes, null) is null
    and scopes <@ array['ingest:write', 'catalog:read', 'annotations:write', 'edits:write', 'media:presign']
  ),
  created_at timestamptz not null default now()
);

-- =============================================================================
-- Functions
-- =============================================================================

create or replace function public.register_media_asset(
  p_owner_id uuid, p_storage_key text, p_sha256 text, p_filename text,
  p_media_type text, p_content_type text, p_size_bytes bigint, p_etag text,
  p_status text, p_captured_at timestamptz, p_device_id uuid
) returns public.media_assets
language plpgsql
set search_path = ''
as $$
declare
  asset public.media_assets;
begin
  insert into public.media_assets (
    owner_id, storage_key, sha256, filename, media_type, content_type,
    size_bytes, etag, status, captured_at, device_id
  ) values (
    p_owner_id, p_storage_key, p_sha256, p_filename, p_media_type, p_content_type,
    p_size_bytes, p_etag, p_status, p_captured_at, p_device_id
  ) on conflict do nothing
  returning * into asset;

  if not found then
    select a.* into asset
    from public.media_assets a
    where a.owner_id = p_owner_id
      and (a.storage_key = p_storage_key or a.sha256 = p_sha256)
    order by (a.storage_key = p_storage_key) desc
    limit 1;
    if not found or (p_status = 'verified' and (
      asset.sha256 is distinct from p_sha256
      or asset.status <> 'verified'
      or asset.size_bytes <> p_size_bytes
      or asset.etag <> p_etag
    )) then
      raise exception using errcode = '23505', message = 'Media asset conflicts with existing catalog entry';
    end if;
  end if;

  insert into public.media_jobs (owner_id, asset_id, job_type)
  values (asset.owner_id, asset.id, 'extract_metadata'), (asset.owner_id, asset.id, 'generate_proxy')
  on conflict (owner_id, asset_id, job_type) where asset_id is not null do nothing;
  return asset;
end;
$$;

create or replace function public.claim_next_media_job(p_worker_id text, p_job_types text[])
returns setof public.media_jobs
language sql
set search_path = ''
as $$
  with candidate as (
    select id
    from public.media_jobs
    where status = 'queued'
      and available_at <= now()
      and attempts < max_attempts
      and job_type = any(p_job_types)
      and nullif(btrim(p_worker_id), '') is not null
    order by
      available_at - case
        when job_type in ('render_edit', 'match_voiceprints', 'refresh_day_note')
          then interval '2 minutes'
        else interval '0'
      end,
      available_at, created_at, id
    limit 1
    for update skip locked
  )
  update public.media_jobs as job
  set status = 'running', worker_id = p_worker_id, claimed_at = now(), attempts = attempts + 1
  from candidate
  where job.id = candidate.id
  returning job.*;
$$;

create or replace function public.search_media_moments(
  p_owner_id uuid,
  p_query_text text default null,
  p_query_embedding vector(1536) default null,
  p_source_kind text default null,
  p_asset_id uuid default null,
  p_limit integer default 20
)
returns table (
  id uuid,
  asset_id uuid,
  start_ms bigint,
  end_ms bigint,
  source_kind text,
  description text,
  metadata jsonb,
  score double precision
)
language sql
set search_path = public, pg_catalog
as $$
  with vector_candidates as (
    select m.id, m.embedding <=> p_query_embedding as distance
    from public.media_moments m
    where p_query_embedding is not null and m.embedding is not null
      and m.owner_id = p_owner_id
      and (p_source_kind is null or m.source_kind = p_source_kind)
      and (p_asset_id is null or m.asset_id = p_asset_id)
    order by m.embedding <=> p_query_embedding
    limit least(greatest(coalesce(p_limit, 20), 1), 100)
  ),
  vector_hits as (
    select id, 1.0 - distance as cosine_sim, row_number() over (order by distance, id) as rn
    from vector_candidates
  ),
  lexical_candidates as (
    select m.id, m.start_ms, ts_rank_cd(m.search_text, websearch_to_tsquery('simple'::regconfig, p_query_text)) as relevance
    from public.media_moments m
    where m.owner_id = p_owner_id
      and (p_source_kind is null or m.source_kind = p_source_kind)
      and (p_asset_id is null or m.asset_id = p_asset_id)
      and m.search_text @@ websearch_to_tsquery('simple'::regconfig, p_query_text)
    order by relevance desc, m.start_ms, m.id
    limit least(greatest(coalesce(p_limit, 20), 1), 100)
  ),
  lexical_hits as (
    select id, row_number() over (order by relevance desc, start_ms, id) as rn
    from lexical_candidates
  )
  select m.id, m.asset_id, m.start_ms, m.end_ms, m.source_kind, m.description, m.metadata,
    (coalesce(1.0 / (60.0 + v.rn), 0.0) + coalesce(1.0 / (60.0 + l.rn), 0.0))::double precision as score
  from vector_hits v full join lexical_hits l on v.id = l.id
  join public.media_moments m on m.id = coalesce(v.id, l.id)
  where v.cosine_sim >= 0.20 or l.id is not null
  order by score desc, m.start_ms, m.id
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;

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

-- 0089_analytics_events.sql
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

commit;
