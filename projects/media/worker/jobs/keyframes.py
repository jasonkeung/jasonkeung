import base64
import json
import os
import re
from pathlib import Path

import httpx

from backend.media.providers import openrouter_reasoning_options
from backend.media.storage import BlobStore, derivative_key, keyframe_key

from ..queue import Job, MediaQueue
from .source import RANGE_BYTES, MediaError, ensure_space, input_args, probe, run_media
from .transcribe import OpenAIEmbedder, configured_embedder
from .visual_people import visual_people_enabled

DEFAULT_VISION_BASE_URL = "https://api.openai.com/v1"
DEFAULT_VISION_MODEL = "gpt-4o-mini"
KEYFRAME_INTERVAL_SECONDS = 5.0
KEYFRAME_MAX_FRAMES = 20
KEYFRAME_MAX_WIDTH = 512

VISION_PROMPT = (
    "Describe each labeled video frame in one searchable sentence grounded only in what is visible. "
    "Name specific dishes, readable signs, venue details, held objects, actions, and facial expressions "
    "when visible. Avoid generic captions and do not infer identities, speech, or unseen events. "
    'Return {"frames": [{"frame": 0, "description": "..."}]} with one entry per supplied frame ID.'
)


def _keyframe_timestamps(
    duration: float, interval_seconds: float = KEYFRAME_INTERVAL_SECONDS, max_frames: int = KEYFRAME_MAX_FRAMES
) -> list[float]:
    if duration > interval_seconds * max_frames:
        step = duration / (max_frames + 1)
        return [step * (i + 1) for i in range(max_frames)]
    count = int(duration / interval_seconds)
    if count < 1:
        # At least one frame, placed at min(500ms, duration/2).
        return [min(0.5, duration / 2)]
    timestamps = [interval_seconds * (i + 1) for i in range(count)]
    if timestamps[-1] >= duration:
        timestamps[-1] = max(0.0, duration - 0.001)
    return timestamps


def extract_keyframes(
    video_path: Path,
    output_dir: Path,
    *,
    interval_seconds: float = KEYFRAME_INTERVAL_SECONDS,
    max_frames: int = KEYFRAME_MAX_FRAMES,
) -> list[tuple[int, Path]]:
    info = probe(video_path)
    duration = float(info["format"]["duration"])
    if duration <= 0:
        raise MediaError("video has no duration")
    output_dir.mkdir(parents=True, exist_ok=True)
    frames: list[tuple[int, Path]] = []
    for index, timestamp in enumerate(
        _keyframe_timestamps(duration, interval_seconds, max_frames)
    ):
        destination = output_dir / f"keyframe_{index:03d}.jpg"
        run_media(
            [
                "ffmpeg",
                "-nostdin",
                "-v",
                "error",
                "-max_alloc",
                "134217728",
                "-threads",
                "2",
                "-ss",
                f"{timestamp:.3f}",
                *input_args(video_path),
                "-frames:v",
                "1",
                "-vf",
                f"scale='min({KEYFRAME_MAX_WIDTH},iw)':-2",
                "-q:v",
                "3",
                str(destination),
            ],
            60,
        )
        if destination.exists() and destination.stat().st_size > 0:
            frames.append((int(round(timestamp * 1000)), destination))
    return frames


def _jpeg_data_url(path: Path) -> str:
    data = base64.b64encode(path.read_bytes()).decode("ascii")
    return f"data:image/jpeg;base64,{data}"


class OpenAIVisionDescriber:
    """OpenAI-compatible vision client that describes keyframe batches."""

    def __init__(
        self,
        api_key: str,
        *,
        model: str = DEFAULT_VISION_MODEL,
        base_url: str = DEFAULT_VISION_BASE_URL,
        client: httpx.Client | None = None,
    ):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.client = client or httpx.Client(timeout=120)

    def describe(self, frames: list[tuple[int, Path]]) -> list[dict]:
        descriptions = {}
        missing = list(range(len(frames)))
        for _ in range(2):
            if not missing:
                break
            descriptions.update(self._describe_frames(frames, missing))
            missing = [index for index in missing if index not in descriptions]
        if missing:
            raise MediaError("Vision provider omitted keyframe descriptions")
        return [
            {"timestamp_ms": timestamp, "description": descriptions[index]}
            for index, (timestamp, _) in enumerate(frames)
        ]

    def _describe_frames(self, frames: list[tuple[int, Path]], indices: list[int]) -> dict[int, str]:
        content: list[dict] = [{"type": "text", "text": VISION_PROMPT}]
        for index in indices:
            content.extend([
                {"type": "text", "text": f"Frame {index}"},
                {"type": "image_url", "image_url": {"url": _jpeg_data_url(frames[index][1])}},
            ])
        response = self.client.post(
            f"{self.base_url}/chat/completions",
            headers={"Authorization": f"Bearer {self.api_key}"},
            json={
                "model": self.model,
                "messages": [{"role": "user", "content": content}],
                "response_format": {"type": "json_object"},
                **openrouter_reasoning_options(self.base_url),
            },
        )
        response.raise_for_status()
        try:
            raw = response.json()["choices"][0]["message"]["content"]
            if isinstance(raw, str):
                fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", raw.strip(), re.IGNORECASE | re.DOTALL)
                if fenced:
                    raw = fenced[1]
            result = json.loads(raw)
        except (ValueError, KeyError, TypeError, IndexError) as exc:
            raise MediaError("Vision provider returned invalid JSON") from exc
        if not isinstance(result, dict):
            return {}
        keyed = result.get("frames")
        legacy = result.get("descriptions")
        if isinstance(keyed, list):
            items = [(item.get("frame"), item.get("description")) for item in keyed if isinstance(item, dict)]
        elif isinstance(legacy, list) and len(legacy) == len(frames) == len(indices):
            items = zip(indices, legacy, strict=True)
        else:
            return {}
        descriptions = {}
        duplicates = set()
        for index, description in items:
            if type(index) is not int or index not in indices:
                continue
            if index in descriptions:
                duplicates.add(index)
            if isinstance(description, str) and description.strip():
                descriptions[index] = description.strip()
        return {index: text for index, text in descriptions.items() if index not in duplicates}


def configured_describer() -> OpenAIVisionDescriber | None:
    api_key = (
        os.getenv("MEDIA_VISION_API_KEY")
        or os.getenv("MEDIA_EMBEDDING_API_KEY")
        or os.getenv("OPENAI_API_KEY")
    )
    if not api_key:
        return None
    return OpenAIVisionDescriber(
        api_key,
        model=os.getenv("MEDIA_VISION_MODEL", DEFAULT_VISION_MODEL),
        base_url=os.getenv(
            "MEDIA_VISION_BASE_URL",
            os.getenv("MEDIA_EMBEDDING_BASE_URL", DEFAULT_VISION_BASE_URL),
        ),
    )


def _download_proxy(store: BlobStore, key: str, scratch: Path) -> Path:
    blob = store.head(key)
    if blob is None:
        raise MediaError("proxy derivative missing")
    ensure_space(scratch, blob.size_bytes)
    destination = scratch / "proxy_720p.mp4"
    with destination.open("wb") as output:
        for start in range(0, blob.size_bytes, RANGE_BYTES):
            size = min(RANGE_BYTES, blob.size_bytes - start)
            data = store.get_range(key, start, start + size - 1)
            if len(data) != size:
                raise MediaError("proxy range size mismatch")
            output.write(data)
    return destination


def describe_keyframes(
    queue: MediaQueue,
    store: BlobStore,
    job: Job,
    asset: dict,
    scratch: Path,
    *,
    describer: OpenAIVisionDescriber | None = None,
    embedder: OpenAIEmbedder | None = None,
) -> None:
    proxy_key = derivative_key(job.asset_id, "proxy")
    if store.head(proxy_key) is None:
        # No proxy derivative was produced, nothing to describe.
        return
    proxy_path = _download_proxy(store, proxy_key, scratch)
    frames = extract_keyframes(proxy_path, scratch / "keyframes")
    if not frames:
        queue.replace_moments(job, "visual", [])
        if visual_people_enabled():
            queue.enqueue_asset_job(job, "match_visual_people", requeue=True)
        queue.request_clip_understanding(job)
        return
    if describer is None:
        describer = configured_describer()
        if describer is None:
            raise MediaError("Vision provider not configured")
    descriptions = describer.describe(frames)
    frame_keys = {}
    for timestamp_ms, path in frames:
        key = keyframe_key(job.asset_id, timestamp_ms)
        with path.open("rb") as body:
            store.put_if_absent(key, body, content_type="image/jpeg")
        frame_keys[timestamp_ms] = key
    duration_ms = int(round(float(probe(proxy_path)["format"]["duration"]) * 1000))
    interval_ms = int(round(KEYFRAME_INTERVAL_SECONDS * 1000))
    moments = []
    for item in descriptions:
        description = (item["description"] or "").strip()
        if not description:
            continue
        start_ms = item["timestamp_ms"]
        moments.append(
            {
                "start_ms": start_ms,
                "end_ms": max(start_ms + 1, min(start_ms + interval_ms, duration_ms)),
                "description": description,
                "embedding": None,
                "metadata": {"frame_key": frame_keys[start_ms], "visible": description},
            }
        )
    embedder = embedder or configured_embedder()
    if embedder and moments:
        embeddings = embedder.embed_batch([moment["description"] for moment in moments])
        for moment, embedding in zip(moments, embeddings, strict=True):
            moment["embedding"] = embedding
    queue.replace_moments(job, "visual", moments)
    if visual_people_enabled():
        queue.enqueue_asset_job(job, "match_visual_people", requeue=True)
    queue.request_clip_understanding(job)
