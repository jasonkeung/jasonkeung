import os
from collections import defaultdict
from functools import lru_cache
from itertools import combinations
from pathlib import Path

import numpy as np

from backend.media.storage import derivative_key
from backend.media.voiceprint_catalog import voice_label
from backend.media.voiceprints import EMBEDDING_DIMENSION, cosine_similarity, l2_normalize

from .source import RANGE_BYTES, MediaError, ensure_space, input_args, run_media

SAMPLE_RATE = 16_000


class VoiceprintExtractor:
    def __init__(self, path: str):
        self.path = path

    def __call__(self, pcm: np.ndarray) -> list[float]:
        model = _load_model(self.path)
        stream = model.create_stream()
        stream.accept_waveform(SAMPLE_RATE, pcm)
        stream.input_finished()
        if not model.is_ready(stream):
            raise MediaError("Voiceprint window has insufficient audio")
        return list(model.compute(stream))


@lru_cache(maxsize=1)
def _load_model(path: str):
    if not Path(path).is_file():
        raise MediaError("Voiceprint model file is missing")
    try:
        import sherpa_onnx
    except ImportError as exc:
        raise MediaError("Voiceprints require sherpa-onnx") from exc
    config = sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=path, num_threads=2, provider="cpu")
    return sherpa_onnx.SpeakerEmbeddingExtractor(config)


def select_windows(utterances: list[dict]) -> dict[str, list[tuple[int, int]]]:
    by_label = defaultdict(list)
    for utterance in utterances:
        start, end = utterance["start_ms"], utterance["end_ms"]
        if utterance["is_background"] or end - start < 2000:
            continue
        label = voice_label(utterance)
        end = min(end, start + 6000)
        if any(
            voice_label(other) != label and other["start_ms"] < end and other["end_ms"] > start
            for other in utterances
        ):
            continue
        by_label[label].append((start, end))

    selected = {}
    for label, candidates in by_label.items():
        windows = []
        for start, end in sorted(candidates, key=lambda window: (window[0] - window[1], window[0])):
            if all(end <= other_start or start >= other_end for other_start, other_end in windows):
                windows.append((start, end))
            if len(windows) == 3:
                break
        selected[label] = windows
    return selected


def _decode_audio(store, key, scratch, end_ms):
    blob = store.head(key)
    if blob is None:
        return None
    bytes_per_ms = SAMPLE_RATE * 4 // 1000
    ensure_space(scratch, blob.size_bytes + end_ms * bytes_per_ms)
    source = scratch / "audio.m4a"
    with source.open("wb") as file:
        for start in range(0, blob.size_bytes, RANGE_BYTES):
            end = min(start + RANGE_BYTES, blob.size_bytes)
            data = store.get_range(key, start, end - 1)
            if len(data) != end - start:
                raise MediaError("Audio range size mismatch")
            file.write(data)
    pcm = scratch / "audio.f32"
    run_media([
        "ffmpeg", "-v", "error", *input_args(source), "-t", f"{end_ms / 1000:.3f}",
        "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "f32le", str(pcm),
    ], 900)
    return np.memmap(pcm, dtype="<f4", mode="r") if pcm.stat().st_size else None


def extract_voiceprints(queue, store, job, asset, scratch, *, extractor=None):
    if os.getenv("MEDIA_ENABLE_VOICEPRINTS", "1") == "0":
        return
    if extractor is None:
        path = os.getenv("MEDIA_VOICEPRINT_MODEL_PATH")
        if not path:
            return
        extractor = VoiceprintExtractor(path)

    utterances = queue.voice_utterances(job)
    windows = select_windows(utterances)
    if not windows:
        return
    pcm = _decode_audio(
        store, derivative_key(job.asset_id, "audio"), scratch,
        max(end for group in windows.values() for _, end in group),
    )
    if pcm is None:
        return

    samples = []
    for label, group in windows.items():
        embeddings = []
        for start, end in group:
            clip = pcm[start * (SAMPLE_RATE // 1000):end * (SAMPLE_RATE // 1000)]
            if len(clip) < 2 * SAMPLE_RATE:
                continue
            embedding = l2_normalize(extractor(clip))
            if len(embedding) != EMBEDDING_DIMENSION or not any(embedding):
                raise MediaError("Voiceprint model returned an invalid embedding")
            embeddings.append((start, end, embedding))
        mixed = any(cosine_similarity(a[2], b[2]) < 0.35 for a, b in combinations(embeddings, 2))
        for start, end, embedding in embeddings:
            samples.append({
                "diarization_label": label, "start_ms": start, "end_ms": end,
                "embedding": embedding, "quality": 0.25 if mixed else 1.0,
            })
    queue.save_voice_samples(job, utterances, samples)


def match_voiceprints(queue, store, job, asset, scratch):
    if os.getenv("MEDIA_ENABLE_VOICEPRINTS", "1") != "0":
        queue.match_voice_samples(job.owner_id)
