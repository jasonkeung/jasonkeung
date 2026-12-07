begin;

set local search_path = public, extensions, pg_catalog;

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
set search_path = public, extensions, pg_catalog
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

commit;
