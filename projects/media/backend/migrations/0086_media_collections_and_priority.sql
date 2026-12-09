alter table public.media_collections
  add column if not exists kind text not null default 'collection' check (kind in ('collection', 'trip')),
  add column if not exists description text not null default '' check (char_length(description) <= 2000),
  add column if not exists suggestion_key text,
  add column if not exists updated_at timestamptz not null default now();

create unique index if not exists media_collections_owner_suggestion_idx
  on public.media_collections (owner_id, suggestion_key) where suggestion_key is not null;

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
