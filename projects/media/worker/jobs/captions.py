import os
from contextlib import ExitStack
from pathlib import Path

from backend.media.captions import (
    cached_track_has_language_leak,
    cached_track_stale,
    cues_from_utterances,
    format_vtt,
    needs_translation,
    split_long_cues,
)
from backend.media.languages import normalize_language
from backend.media.providers import TranslationProvider, translate_caption_cues
from backend.media.storage import BlobStore

from ..queue import Job, MediaQueue


def pretranslation_languages() -> tuple[str, ...]:
    languages = os.getenv("MEDIA_PRETRANSLATE_LANGUAGES", "en,zh-Hant,vi")
    return tuple(dict.fromkeys(normalize_language(tag) for tag in languages.split(",") if tag.strip()))


def generate_captions(
    queue: MediaQueue, store: BlobStore, job: Job, asset: dict, scratch: Path
) -> None:
    languages = pretranslation_languages()
    if job.asset_id is None or not languages:
        return
    owner_id, asset_id = job.owner_id, job.asset_id
    utterances = queue.asset_utterances_with_speakers(owner_id, asset_id)
    if not utterances:
        return
    source_cues = cues_from_utterances(utterances)
    cached_tracks = queue.cached_caption_tracks(owner_id, asset_id)

    provider = None
    with ExitStack() as stack:
        for language in languages:
            cached = cached_tracks.get(language)
            if cached is not None and not cached_track_stale(cached, language):
                continue
            cues = source_cues
            language_stale = cached is not None and cached_track_has_language_leak(cached, language)
            if language_stale or needs_translation(utterances, cues, language):
                if provider is None:
                    provider = TranslationProvider.from_env()
                    if provider.configured:
                        stack.enter_context(provider.client)
                if not provider.configured:
                    continue
                cues = translate_caption_cues(provider, utterances, cues, language, force_all=language_stale)
            content = format_vtt(split_long_cues(cues))
            if not queue.upsert_caption_track(
                owner_id, asset_id, language, content, expected_utterances=utterances,
            ):
                return
    queue.request_clip_understanding(job)
