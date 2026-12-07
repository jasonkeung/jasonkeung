begin;

insert into auth.users (id) values
  ('00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000002');

set local role service_role;

do $$
declare
  owner_id constant uuid := '00000000-0000-0000-0000-000000000001';
  other_id constant uuid := '00000000-0000-0000-0000-000000000002';
  asset public.media_assets;
  asset2 public.media_assets;
  speaker public.media_speakers;
  utterance public.media_utterances;
  moment public.media_moments;
  edit public.media_edits;
  vec_a vector := (array[1.0::real] || array_fill(0.0::real, array[1535]))::vector;
  vec_b vector := (array_fill(0.0::real, array[1535]) || array[1.0::real])::vector;
  found_id uuid;
  found_desc text;
  found_score double precision;
begin
  insert into public.media_assets (owner_id, storage_key, filename, media_type, content_type, size_bytes, etag, status)
  values (owner_id, 'originals/01.mp4', '01.mp4', 'video', 'video/mp4', 10, 'etag-1', 'adopted')
  returning * into asset;
  insert into public.media_assets (owner_id, storage_key, filename, media_type, content_type, size_bytes, etag, status)
  values (owner_id, 'originals/02.mp4', '02.mp4', 'video', 'video/mp4', 10, 'etag-2', 'adopted')
  returning * into asset2;

  -- media_speakers
  insert into public.media_speakers (owner_id, name) values (owner_id, 'Narrator') returning * into speaker;
  assert speaker.is_recurring = true;

  begin
    insert into public.media_speakers (owner_id, name) values (owner_id, '   ');
    raise exception 'accepted a blank speaker name';
  exception when check_violation then
    null;
  end;

  -- media_utterances
  insert into public.media_utterances (
    owner_id, asset_id, start_ms, end_ms, speaker_id, diarization_label,
    confidence, is_background, language, text, words
  ) values (
    owner_id, asset.id, 0, 1500, speaker.id, 'SPEAKER_00', 0.9, false, 'en',
    'hello world', '[{"word":"hello"},{"word":"world"}]'
  ) returning * into utterance;
  assert utterance.language = 'en'
    and utterance.words = '[{"word":"hello"},{"word":"world"}]'::jsonb;

  begin
    insert into public.media_utterances (owner_id, asset_id, start_ms, end_ms, confidence, text)
    values (owner_id, asset.id, 0, 10, 1.5, 'x');
    raise exception 'accepted an out-of-range confidence';
  exception when check_violation then
    null;
  end;

  begin
    insert into public.media_utterances (owner_id, asset_id, start_ms, end_ms, text)
    values (owner_id, asset.id, 10, 10, 'x');
    raise exception 'accepted a non-increasing utterance window';
  exception when check_violation then
    null;
  end;

  begin
    insert into public.media_utterances (owner_id, asset_id, start_ms, end_ms, text)
    values (owner_id, asset.id, 0, 10, '   ');
    raise exception 'accepted a blank utterance text';
  exception when check_violation then
    null;
  end;

  begin
    insert into public.media_utterances (owner_id, asset_id, start_ms, end_ms, language, text)
    values (owner_id, asset.id, 0, 10, 'e', 'x');
    raise exception 'accepted a too-short language tag';
  exception when check_violation then
    null;
  end;

  begin
    insert into public.media_utterances (owner_id, asset_id, start_ms, end_ms, text)
    values (other_id, asset.id, 0, 10, 'x');
    raise exception 'accepted a cross-owner asset reference';
  exception when foreign_key_violation then
    null;
  end;

  -- deleting a speaker clears the utterance speaker_id, not the utterance
  delete from public.media_speakers where id = speaker.id;
  select * into utterance from public.media_utterances where id = utterance.id;
  assert utterance.speaker_id is null;

  insert into public.media_speakers (owner_id, name) values (owner_id, 'Second Voice');

  -- media_moments: simple text search and new columns
  insert into public.media_moments (owner_id, asset_id, start_ms, end_ms, description)
  values (owner_id, asset.id, 0, 1000, 'the quick brown fox') returning * into moment;
  assert moment.source_kind = 'transcript' and moment.metadata = '{}'::jsonb;
  assert moment.search_text @@ to_tsquery('simple'::regconfig, 'the');

  begin
    insert into public.media_moments (owner_id, asset_id, start_ms, end_ms, description, source_kind)
    values (owner_id, asset.id, 0, 1000, 'x', 'bogus');
    raise exception 'accepted an invalid moment source_kind';
  exception when check_violation then
    null;
  end;

  -- multi-clip media_edits
  insert into public.media_edits (owner_id, instructions) values (owner_id, '[]') returning * into edit;
  assert edit.asset_id is null and edit.title = '' and edit.status = 'queued' and edit.updated_at is not null;

  insert into public.media_edits (owner_id, asset_id, instructions)
  values (owner_id, asset.id, '[]');

  begin
    insert into public.media_edits (owner_id, instructions, status) values (owner_id, '[]', 'bogus');
    raise exception 'accepted an invalid edit status';
  exception when check_violation then
    null;
  end;

  begin
    insert into public.media_edits (owner_id, instructions, status, output_storage_key)
    values (owner_id, '[]', 'ready', null);
    raise exception 'accepted a ready edit without an output';
  exception when check_violation then
    null;
  end;

  begin
    insert into public.media_edits (owner_id, instructions, title)
    values (owner_id, '[]', repeat('x', 201));
    raise exception 'accepted an over-long edit title';
  exception when check_violation then
    null;
  end;

  -- media_caption_tracks
  insert into public.media_caption_tracks (owner_id, asset_id, language, content)
  values (owner_id, asset.id, 'en', 'WEBVTT');
  insert into public.media_caption_tracks (owner_id, edit_id, language, content)
  values (owner_id, edit.id, 'en', 'WEBVTT');

  begin
    insert into public.media_caption_tracks (owner_id, asset_id, language, content)
    values (owner_id, asset.id, 'en', 'WEBVTT');
    raise exception 'accepted a duplicate asset caption';
  exception when unique_violation then
    null;
  end;

  begin
    insert into public.media_caption_tracks (owner_id, language, content)
    values (owner_id, 'en', 'WEBVTT');
    raise exception 'accepted a caption without a target';
  exception when check_violation then
    null;
  end;

  begin
    insert into public.media_caption_tracks (owner_id, asset_id, edit_id, language, content)
    values (owner_id, asset.id, edit.id, 'en', 'WEBVTT');
    raise exception 'accepted a caption with two targets';
  exception when check_violation then
    null;
  end;

  begin
    insert into public.media_caption_tracks (owner_id, asset_id, language, format, content)
    values (owner_id, asset.id, 'en', 'sbv', 'WEBVTT');
    raise exception 'accepted an invalid caption format';
  exception when check_violation then
    null;
  end;

  -- media_jobs: asset and edit targets with partial uniqueness
  insert into public.media_jobs (owner_id, asset_id, job_type)
  values (owner_id, asset.id, 'transcribe');
  assert (select payload from public.media_jobs where asset_id = asset.id and job_type = 'transcribe') = '{}'::jsonb;

  begin
    insert into public.media_jobs (owner_id, asset_id, job_type)
    values (owner_id, asset.id, 'transcribe');
    raise exception 'accepted a duplicate asset job';
  exception when unique_violation then
    null;
  end;

  insert into public.media_jobs (owner_id, edit_id, job_type)
  values (owner_id, edit.id, 'render');

  begin
    insert into public.media_jobs (owner_id, edit_id, job_type)
    values (owner_id, edit.id, 'render');
    raise exception 'accepted a duplicate edit job';
  exception when unique_violation then
    null;
  end;

  begin
    insert into public.media_jobs (owner_id, job_type) values (owner_id, 'orphan');
    raise exception 'accepted a job without a target';
  exception when check_violation then
    null;
  end;

  begin
    insert into public.media_jobs (owner_id, asset_id, edit_id, job_type)
    values (owner_id, asset.id, edit.id, 'both');
    raise exception 'accepted a job with two targets';
  exception when check_violation then
    null;
  end;

  begin
    insert into public.media_jobs (owner_id, edit_id, job_type)
    values (other_id, edit.id, 'render');
    raise exception 'accepted a cross-owner edit job';
  exception when foreign_key_violation then
    null;
  end;

  -- search_media_moments
  insert into public.media_moments (owner_id, asset_id, start_ms, end_ms, description, source_kind, embedding)
  values (owner_id, asset2.id, 500, 1500, 'lazy dog', 'visual', vec_a);
  insert into public.media_moments (owner_id, asset_id, start_ms, end_ms, description, source_kind, embedding)
  values (owner_id, asset2.id, 700, 1700, 'another moment', 'annotation', vec_b);

  select m.id into found_id
  from public.search_media_moments(owner_id, p_query_text := 'quick') m
  limit 1;
  assert found_id = moment.id;

  select m.description, m.score into found_desc, found_score
  from public.search_media_moments(owner_id, p_query_embedding := vec_a) m
  order by m.score desc
  limit 1;
  assert found_desc = 'lazy dog' and abs(found_score - 1.0 / 61.0) < 0.000001;

  select m.description, m.score into found_desc, found_score
  from public.search_media_moments(owner_id, p_query_text := 'lazy', p_query_embedding := vec_a) m
  limit 1;
  assert found_desc = 'lazy dog' and abs(found_score - 2.0 / 61.0) < 0.000001;
  assert (select count(*) from public.search_media_moments(owner_id, p_query_embedding := vec_a)) = 1;
  assert (select count(*) from public.search_media_moments(
    owner_id, p_query_text := 'another', p_query_embedding := vec_a, p_source_kind := 'annotation'
  )) = 1;

  assert (select count(*) from public.search_media_moments(owner_id, p_query_embedding := vec_a, p_source_kind := 'visual')) = 1;
  assert (select count(*) from public.search_media_moments(owner_id, p_query_text := 'lazy', p_asset_id := asset2.id)) = 1;
  assert (select count(*) from public.search_media_moments(owner_id, p_query_text := 'lazy', p_asset_id := asset.id)) = 0;
  assert (select count(*) from public.search_media_moments(owner_id)) = 0;
  assert (select count(*) from public.search_media_moments(owner_id, p_query_embedding := vec_a, p_limit := 1)) = 1;
  assert (select count(*) from public.search_media_moments(owner_id, p_query_embedding := vec_a, p_limit := 0)) = 1;
end;
$$;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-000000000001';

do $$
begin
  assert (select count(*) from public.media_speakers) = 1;
  assert (select count(*) from public.media_utterances) = 1;
  assert (select count(*) from public.media_caption_tracks) = 2;
  assert not has_table_privilege(current_user, 'public.media_speakers', 'INSERT');
  assert not has_table_privilege(current_user, 'public.media_utterances', 'INSERT');
  assert not has_table_privilege(current_user, 'public.media_caption_tracks', 'DELETE');
  assert not has_function_privilege(
    current_user, 'public.search_media_moments(uuid,text,vector,text,uuid,integer)', 'EXECUTE'
  );
end;
$$;

set local request.jwt.claim.sub = '00000000-0000-0000-0000-000000000002';

do $$
begin
  assert not exists (select from public.media_speakers);
  assert not exists (select from public.media_utterances);
  assert not exists (select from public.media_caption_tracks);
end;
$$;

rollback;
