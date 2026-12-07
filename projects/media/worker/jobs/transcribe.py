import base64
import json
import math
import os
import re
from collections.abc import Iterator
from itertools import groupby
from pathlib import Path

import httpx

from backend.media.captions import join_tokens
from backend.media.languages import normalize_language as _normalize_language
from backend.media.languages import to_traditional_chinese
from backend.media.storage import BlobStore, derivative_key

from ..queue import Job, MediaQueue
from .source import RANGE_BYTES, MediaError, ensure_space, input_args, probe, run_media

DEFAULT_STT_BASE_URL = "https://api.deepgram.com/v1"
DEFAULT_STT_MODEL = "nova-3"
DEFAULT_OPENAI_STT_BASE_URL = "https://api.openai.com/v1"
DEFAULT_OPENAI_STT_MODEL = "whisper-1"
DEFAULT_OPENROUTER_STT_BASE_URL = "https://openrouter.ai/api/v1"
DEFAULT_OPENROUTER_STT_MODEL = "google/gemini-3.1-flash-lite"
DEFAULT_OPENROUTER_TRANSCRIBE_MODEL = "microsoft/mai-transcribe-2.5"
DEFAULT_GEMINI_STT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
DEFAULT_GEMINI_STT_MODEL = "gemini-3.1-flash-lite"
DEFAULT_EMBEDDING_BASE_URL = "https://api.openai.com/v1"
DEFAULT_EMBEDDING_MODEL = "text-embedding-3-small"
MAX_AUDIO_BYTES = 25 * 1024 * 1024
GEMINI_STT_CHUNK_SECONDS = 600
GEMINI_STT_PROMPT = (
    "Transcribe all speech in this audio clip into a JSON object with exact schema: "
    '{"language": "<BCP-47>", "utterances": [{"start_ms": <int>, "end_ms": <int>, '
    '"speaker": "SPEAKER_00", "is_background": false, "language": "<BCP-47>", "text": "..."}]}. '
    "Always transcribe spoken Cantonese and every Chinese dialect in Traditional Chinese "
    "(繁體中文). Never use Simplified Chinese. Use a BCP-47 language tag for every utterance: "
    "zh-Hant for Cantonese or other Chinese speech, en for English, and vi for Vietnamese. "
    "Preserve natural code-switching verbatim and tag mixed Cantonese and English as zh-Hant. "
    "Use millisecond offsets from the start of this audio clip, keep utterances natural and concise "
    "(1-2 sentences each), label distinct speakers as SPEAKER_00, SPEAKER_01, etc., and set "
    "is_background to true only for faint background TV, radio, or crowd chatter. "
    'If there is no speech, return {"language": "en", "utterances": []}.'
)


def _milliseconds(seconds: object) -> int | None:
    if isinstance(seconds, (float, int)) and math.isfinite(seconds):
        return max(0, round(seconds * 1000))
    return None


def _utterance(
    item: dict,
    text: str | None,
    language: str | None,
    words: list[dict],
    *,
    label: str | None = None,
    confidence: float | None = None,
) -> dict | None:
    text = to_traditional_chinese((text or "").strip())
    if not text:
        return None
    start = _milliseconds(item.get("start")) or 0
    end = max(start + 1, _milliseconds(item.get("end")) or 0)
    clean_words = []
    for word in words:
        token = (word.get("punctuated_word") or word.get("word") or "").strip()
        word_start = _milliseconds(word.get("start"))
        word_end = _milliseconds(word.get("end"))
        if token and word_start is not None and word_end is not None:
            word_start = max(start, word_start)
            word_end = min(end, word_end)
            if word_end > word_start:
                clean_words.append({
                    "w": to_traditional_chinese(token), "start_ms": word_start, "end_ms": word_end
                })
    return {
        "start_ms": start,
        "end_ms": end,
        "diarization_label": label,
        "confidence": confidence if isinstance(confidence, (int, float)) and 0 <= confidence <= 1 else None,
        "is_background": False,
        "language": _normalize_language(language),
        "text": text,
        "words": sorted(clean_words, key=lambda word: (word["start_ms"], word["end_ms"])),
    }


class DeepgramTranscriber:
    """Hosted STT client that posts a presigned audio URL to Deepgram."""

    def __init__(
        self,
        api_key: str,
        base_url: str = DEFAULT_STT_BASE_URL,
        model: str = DEFAULT_STT_MODEL,
    ):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.model = model

    def transcribe(self, audio_url: str) -> list[dict]:
        response = httpx.post(
            f"{self.base_url}/listen",
            params={
                "model": self.model,
                "diarize": "true",
                "utterances": "true",
                "smart_format": "true",
                "detect_language": "true",
            },
            headers={"Authorization": f"Token {self.api_key}"},
            json={"url": audio_url},
            timeout=300,
        )
        response.raise_for_status()
        return self._parse(response.json())

    @staticmethod
    def _parse(payload: dict) -> list[dict]:
        results = payload.get("results") or {}
        language = next(
            (
                channel["detected_language"]
                for channel in results.get("channels") or []
                if (channel.get("detected_language") or "").strip()
            ),
            None,
        )
        utterances = []
        for item in results.get("utterances") or []:
            speaker = item.get("speaker")
            utterance = _utterance(
                item,
                item.get("transcript"),
                item.get("language") or language,
                item.get("words") or [],
                label=f"SPEAKER_{speaker if isinstance(speaker, int) else 0:02d}",
                confidence=item.get("confidence"),
            )
            if utterance is not None:
                utterances.append(utterance)
        return utterances


def _speaker_label(value: object) -> str | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, int):
        return f"SPEAKER_{value:02d}"
    if isinstance(value, str):
        cleaned = value.strip()
        if not cleaned:
            return None
        if cleaned.isdigit():
            return f"SPEAKER_{int(cleaned):02d}"
        return cleaned[:40]
    return None


def _word_speaker(word: dict) -> str | None:
    speaker = word.get("speaker")
    return _speaker_label(speaker if speaker is not None else word.get("speaker_label"))


def _speaker_turns(words: list[dict]) -> list[tuple[int, str]]:
    labeled = (
        (index, word_label)
        for index, word in enumerate(words)
        if (word_label := _word_speaker(word)) is not None
    )
    turns = []
    for label, group in groupby(labeled, key=lambda item: item[1]):
        run = list(group)
        first, last = run[0][0], run[-1][0]
        start = _milliseconds(words[first].get("start")) or 0
        end = _milliseconds(words[last].get("end")) or start
        if (len(run) >= 2 or end - start >= 500) and (not turns or turns[-1][1] != label):
            turns.append((first, label))
    return turns


class OpenAITranscriber:
    """OpenAI-compatible STT client (/audio/transcriptions) with optional diarization."""

    def __init__(
        self,
        api_key: str,
        *,
        model: str = DEFAULT_OPENAI_STT_MODEL,
        base_url: str = DEFAULT_OPENAI_STT_BASE_URL,
        diarize: bool = False,
        client: httpx.Client | None = None,
    ):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.diarize = diarize
        self.client = client or httpx.Client(timeout=300)

    def transcribe(self, store: BlobStore, audio_key: str, *, prompt: str = "") -> list[dict]:
        blob = store.head(audio_key)
        if blob is None:
            raise MediaError("audio derivative missing")
        if blob.size_bytes > MAX_AUDIO_BYTES:
            raise MediaError("audio exceeds STT limit")
        data = bytearray()
        for start in range(0, blob.size_bytes, RANGE_BYTES):
            size = min(RANGE_BYTES, blob.size_bytes - start)
            chunk = store.get_range(audio_key, start, start + size - 1)
            if len(chunk) != size:
                raise MediaError("audio range size mismatch")
            data.extend(chunk)
        form_data: dict[str, object] = {
            "model": self.model,
            "response_format": "verbose_json",
            "timestamp_granularities[]": ["segment", "word"],
        }
        if self.diarize:
            form_data["diarize"] = "true"
        if prompt:
            form_data["prompt"] = prompt
        for attempt in range(2):
            response = self.client.post(
                f"{self.base_url}/audio/transcriptions",
                headers={"Authorization": f"Bearer {self.api_key}"},
                data=form_data,
                files={"file": ("audio.m4a", bytes(data), "audio/mp4")},
            )
            if attempt or not prompt or response.status_code not in (400, 422):
                break
            form_data = {key: value for key, value in form_data.items() if key != "prompt"}
        response.raise_for_status()
        return self._parse(response.json())

    @staticmethod
    def _parse(payload: dict) -> list[dict]:
        language = payload.get("language")
        words = payload.get("words") or []
        utterances = []
        for segment in payload.get("segments") or []:
            start = _milliseconds(segment.get("start")) or 0
            end = _milliseconds(segment.get("end")) or 0
            timed_words = (
                (word_start, word)
                for word in segment.get("words") or words
                if (word_start := _milliseconds(word.get("start"))) is not None and start <= word_start < end
            )
            segment_words = [word for _, word in sorted(timed_words, key=lambda item: item[0])]
            language_for_segment = segment.get("language") or language
            turns = _speaker_turns(segment_words)
            if len(turns) > 1:
                boundaries = [0, *(index for index, _ in turns[1:]), len(segment_words)]
                for left, right, (_, label) in zip(boundaries[:-1], boundaries[1:], turns, strict=True):
                    run = segment_words[left:right]
                    turn_start = _milliseconds(run[0]["start"]) or 0
                    next_start = _milliseconds(segment_words[right]["start"]) if right < len(segment_words) else end
                    turn_end = min(
                        next_start,
                        max((_milliseconds(word.get("end")) or turn_start + 1) for word in run),
                    )
                    utterance = _utterance(
                        {"start": turn_start / 1000, "end": turn_end / 1000},
                        join_tokens([(word.get("punctuated_word") or word.get("word") or "") for word in run]),
                        language_for_segment,
                        run,
                        label=label,
                    )
                    if utterance is not None:
                        utterances.append(utterance)
                continue
            label = _word_speaker(segment)
            if label is None:
                label = turns[0][1] if turns else next(
                    (label for word in segment_words if (label := _word_speaker(word)) is not None), None
                )
            utterance = _utterance(
                segment,
                segment.get("text"),
                language_for_segment,
                segment_words,
                label=label,
            )
            if utterance is not None:
                utterances.append(utterance)
        return utterances


def _parse_time_ms(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)) and math.isfinite(value):
        return max(0, round(value))
    if isinstance(value, str):
        raw = value.strip()
        if not raw:
            return None
        parts = raw.split(":")
        try:
            if len(parts) == 1:
                number = float(raw)
                return max(0, round(number)) if math.isfinite(number) else None
            if len(parts) == 2:
                minutes, seconds = int(parts[0]), float(parts[1])
                return max(0, round((minutes * 60 + seconds) * 1000))
            if len(parts) == 3:
                hours, minutes, seconds = int(parts[0]), int(parts[1]), float(parts[2])
                return max(0, round((hours * 3600 + minutes * 60 + seconds) * 1000))
        except ValueError:
            return None
    return None


def _strip_json_fences(text: str) -> str:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    return cleaned.strip()


GEMINI_STT_OPENROUTER_SCHEMA = {
    "type": "json_schema",
    "json_schema": {
        "name": "transcript_result",
        "strict": True,
        "schema": {
            "type": "object",
            "properties": {
                "language": {"type": "string"},
                "utterances": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "start_ms": {"type": "integer"},
                            "end_ms": {"type": "integer"},
                            "speaker": {"type": "string"},
                            "is_background": {"type": "boolean"},
                            "language": {"type": "string"},
                            "text": {"type": "string"},
                        },
                        "required": ["start_ms", "end_ms", "speaker", "is_background", "language", "text"],
                        "additionalProperties": False,
                    },
                },
            },
            "required": ["language", "utterances"],
            "additionalProperties": False,
        },
    },
}
GEMINI_STT_GOOGLE_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "language": {"type": "STRING"},
        "utterances": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "start_ms": {"type": "INTEGER"},
                    "end_ms": {"type": "INTEGER"},
                    "speaker": {"type": "STRING"},
                    "is_background": {"type": "BOOLEAN"},
                    "language": {"type": "STRING"},
                    "text": {"type": "STRING"},
                },
                "required": ["start_ms", "end_ms", "speaker", "is_background", "language", "text"],
            },
        },
    },
    "required": ["language", "utterances"],
}


def _decode_stt_json(text: str) -> dict:
    cleaned = _strip_json_fences(text)
    if not cleaned:
        raise ValueError("STT model returned empty content")
    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError:
        first_brace = cleaned.find("{")
        last_brace = cleaned.rfind("}")
        if first_brace == -1 or last_brace <= first_brace:
            raise
        parsed = json.loads(cleaned[first_brace : last_brace + 1])
    if isinstance(parsed, list):
        return {"language": "en", "utterances": parsed}
    if not isinstance(parsed, dict):
        raise ValueError("STT model returned non-object JSON")
    return parsed


def _is_host(url: str, domain: str) -> bool:
    try:
        host = httpx.URL(url).host or ""
    except httpx.InvalidURL:
        return False
    return host == domain or host.endswith(f".{domain}")


class GeminiTranscriber:
    """Multimodal Gemini STT via OpenRouter (input_audio) or Google AI Studio (inline_data)."""

    def __init__(
        self,
        api_key: str,
        *,
        base_url: str = DEFAULT_OPENROUTER_STT_BASE_URL,
        model: str | None = None,
        client: httpx.Client | None = None,
        chunk_seconds: int = GEMINI_STT_CHUNK_SECONDS,
    ):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.google = _is_host(self.base_url, "googleapis.com")
        self.model = model or (
            DEFAULT_GEMINI_STT_MODEL if self.google else DEFAULT_OPENROUTER_STT_MODEL
        )
        self.client = client or httpx.Client(timeout=300)
        self.chunk_seconds = chunk_seconds

    def _download_audio(self, store: BlobStore, audio_key: str, scratch: Path) -> Path:
        blob = store.head(audio_key)
        if blob is None:
            raise MediaError("audio derivative missing")
        ensure_space(scratch, blob.size_bytes * 2)
        destination = scratch / "audio.m4a"
        with destination.open("wb") as output:
            for start in range(0, blob.size_bytes, RANGE_BYTES):
                size = min(RANGE_BYTES, blob.size_bytes - start)
                chunk = store.get_range(audio_key, start, start + size - 1)
                if len(chunk) != size:
                    raise MediaError("audio range size mismatch")
                output.write(chunk)
        return destination

    def _audio_chunks(self, audio_path: Path, scratch: Path) -> list[tuple[int, int | None, bytes]]:
        try:
            duration = float(probe(audio_path)["format"]["duration"])
        except (MediaError, KeyError, TypeError, ValueError):
            duration = 0.0
        if duration <= 0 or duration <= self.chunk_seconds:
            duration_ms = round(duration * 1000) if duration > 0 else None
            return [(0, duration_ms, audio_path.read_bytes())]
        chunks: list[tuple[int, int | None, bytes]] = []
        offset = 0.0
        index = 0
        while offset < duration:
            seg_duration = min(float(self.chunk_seconds), duration - offset)
            segment_path = scratch / f"audio_chunk_{index:03d}.m4a"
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
                    *input_args(audio_path),
                    "-ss",
                    f"{offset:.3f}",
                    "-t",
                    f"{seg_duration:.3f}",
                    "-c",
                    "copy",
                    "-movflags",
                    "+faststart",
                    str(segment_path),
                ],
                120,
            )
            if segment_path.exists() and segment_path.stat().st_size > 0:
                chunks.append(
                    (round(offset * 1000), round(seg_duration * 1000), segment_path.read_bytes())
                )
            offset += self.chunk_seconds
            index += 1
        return chunks

    def _transcribe_bytes(self, audio_bytes: bytes) -> dict:
        encoded = base64.b64encode(audio_bytes).decode("ascii")
        if self.google:
            response = self.client.post(
                f"{self.base_url}/models/{self.model}:generateContent",
                headers={"x-goog-api-key": self.api_key},
                json={
                    "contents": [
                        {
                            "parts": [
                                {"text": GEMINI_STT_PROMPT},
                                {"inline_data": {"mime_type": "audio/mp4", "data": encoded}},
                            ]
                        }
                    ],
                    "generationConfig": {
                        "responseMimeType": "application/json",
                        "responseSchema": GEMINI_STT_GOOGLE_SCHEMA,
                    },
                },
            )
            response.raise_for_status()
            payload = response.json()
            try:
                parts = payload["candidates"][0]["content"]["parts"]
                text = "".join(part.get("text", "") for part in parts if isinstance(part, dict))
            except (KeyError, IndexError, TypeError) as exc:
                raise ValueError("Gemini STT returned malformed response") from exc
        else:
            response = self.client.post(
                f"{self.base_url}/chat/completions",
                headers={"Authorization": f"Bearer {self.api_key}"},
                json={
                    "model": self.model,
                    "reasoning": {"effort": "none"},
                    "response_format": GEMINI_STT_OPENROUTER_SCHEMA,
                    "messages": [
                        {
                            "role": "user",
                            "content": [
                                {"type": "text", "text": GEMINI_STT_PROMPT},
                                {
                                    "type": "input_audio",
                                    "input_audio": {"data": encoded, "format": "m4a"},
                                },
                            ],
                        }
                    ],
                },
            )
            response.raise_for_status()
            payload = response.json()
            try:
                text = payload["choices"][0]["message"]["content"]
            except (KeyError, IndexError, TypeError) as exc:
                raise ValueError("OpenRouter STT returned malformed response") from exc
            if not isinstance(text, str):
                raise ValueError("OpenRouter STT returned empty content")
        return _decode_stt_json(text)

    def transcribe(self, store: BlobStore, audio_key: str, scratch: Path) -> list[dict]:
        audio_path = self._download_audio(store, audio_key, scratch)
        utterances: list[dict] = []
        for offset_ms, duration_ms, audio_bytes in self._audio_chunks(audio_path, scratch):
            payload = self._transcribe_bytes(audio_bytes)
            utterances.extend(
                self._parse(payload, offset_ms=offset_ms, max_duration_ms=duration_ms)
            )
        return sorted(utterances, key=lambda item: (item["start_ms"], item["end_ms"]))

    @staticmethod
    def _parse(
        payload: dict,
        *,
        offset_ms: int = 0,
        max_duration_ms: int | None = None,
    ) -> list[dict]:
        default_language = str(payload.get("language") or "")
        utterances: list[dict] = []
        last_end = offset_ms
        for item in payload.get("utterances") or []:
            if not isinstance(item, dict):
                continue
            text = to_traditional_chinese(str(item.get("text") or "").strip())
            if not text:
                continue
            raw_start = _parse_time_ms(item.get("start_ms"))
            raw_end = _parse_time_ms(item.get("end_ms"))
            if raw_start is None:
                raw_start = max(0, last_end - offset_ms)
            if max_duration_ms is not None:
                raw_start = min(raw_start, max(0, max_duration_ms - 1))
                if raw_end is not None:
                    raw_end = min(raw_end, max_duration_ms)
            start_ms = offset_ms + raw_start
            end_ms = max(start_ms + 1, offset_ms + (raw_end if raw_end is not None else raw_start + 1000))
            last_end = max(last_end, end_ms)
            raw_speaker = str(item.get("speaker") or "").strip()
            label = raw_speaker[:40] if raw_speaker else "SPEAKER_00"
            language = str(item.get("language") or default_language)
            utterances.append(
                {
                    "start_ms": start_ms,
                    "end_ms": end_ms,
                    "diarization_label": label,
                    "confidence": None,
                    "is_background": bool(item.get("is_background", False)),
                    "language": _normalize_language(language),
                    "text": text,
                    "words": [],
                }
            )
        return utterances


class OpenAIEmbedder:
    """Pluggable 1536-dim embedding client."""

    def __init__(
        self,
        api_key: str,
        base_url: str = DEFAULT_EMBEDDING_BASE_URL,
        model: str = DEFAULT_EMBEDDING_MODEL,
    ):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.model = model

    def embed(self, text: str) -> list[float]:
        return self.embed_batch([text])[0]

    def embed_batch(self, texts: list[str], batch_size: int = 64) -> list[list[float]]:
        if batch_size < 1:
            raise ValueError("batch_size must be positive")
        embeddings = []
        for offset in range(0, len(texts), batch_size):
            batch = texts[offset : offset + batch_size]
            response = httpx.post(
                f"{self.base_url}/embeddings",
                headers={"Authorization": f"Bearer {self.api_key}"},
                json={"model": self.model, "input": batch},
                timeout=60,
            )
            response.raise_for_status()
            items = sorted(response.json()["data"], key=lambda item: item["index"])
            if [item["index"] for item in items] != list(range(len(batch))):
                raise ValueError("Embedding provider returned unexpected batch indices")
            embeddings.extend(item["embedding"] for item in items)
        return embeddings


def configured_embedder() -> OpenAIEmbedder | None:
    api_key = os.getenv("MEDIA_EMBEDDING_API_KEY")
    if not api_key:
        return None
    return OpenAIEmbedder(
        api_key,
        base_url=os.getenv("MEDIA_EMBEDDING_BASE_URL", DEFAULT_EMBEDDING_BASE_URL),
        model=os.getenv("MEDIA_EMBEDDING_MODEL", DEFAULT_EMBEDDING_MODEL),
    )


def _moment(utterances: list[dict]) -> dict:
    speakers = sorted({speaker for u in utterances if (speaker := u.get("speaker") or u.get("diarization_label"))})
    speaker_ids = sorted({str(u["speaker_id"]) for u in utterances if u.get("speaker_id")})
    return {
        "start_ms": utterances[0]["start_ms"],
        "end_ms": max(u["end_ms"] for u in utterances),
        "description": " ".join(u["text"] for u in utterances),
        "metadata": {"speakers": speakers, "speaker_ids": speaker_ids, "utterance_count": len(utterances)},
    }


def _utterance_windows(utterance: dict, max_window_ms: int, overlap_ms: int) -> Iterator[dict]:
    start, end = utterance["start_ms"], utterance["end_ms"]
    if end - start <= max_window_ms:
        yield utterance
        return

    words = [
        (word["start_ms"], token)
        for word in utterance.get("words") or []
        if isinstance(word.get("start_ms"), int) and (token := word.get("w") or word.get("text"))
    ]
    text = utterance["text"]
    tokens = list(re.finditer(r"\S+", text)) if not words else []
    cursor = start
    while cursor < end:
        stop = min(end, cursor + max_window_ms)
        if words:
            window_text = " ".join(token for timestamp, token in words if cursor <= timestamp < stop)
        else:
            left = len(text) * (cursor - start) // (end - start)
            right = len(text) * (stop - start) // (end - start)
            if len(tokens) > 1:
                window_text = " ".join(token.group() for token in tokens if left <= token.start() < right)
            else:
                window_text = text[left:right].strip()
        if window_text:
            yield {**utterance, "start_ms": cursor, "end_ms": stop, "text": window_text}
        if stop == end:
            break
        cursor = stop - overlap_ms


def chunk_utterances_for_moments(
    utterances: list[dict],
    target_window_ms: int = 25_000,
    max_gap_ms: int = 5_000,
    max_window_ms: int = 30_000,
    overlap_ms: int = 5_000,
) -> list[dict]:
    if not 0 <= overlap_ms < max_window_ms or not 0 < target_window_ms <= max_window_ms:
        raise ValueError("Invalid transcript window sizes")
    pieces = sorted(
        (
            piece
            for utterance in utterances
            if (value := utterance["text"].strip())
            for piece in _utterance_windows({**utterance, "text": value}, max_window_ms, overlap_ms)
        ),
        key=lambda piece: piece["start_ms"],
    )
    moments = []
    chunk = []
    chunk_end = 0
    for piece in pieces:
        if chunk:
            gap = piece["start_ms"] - chunk_end
            span = max(chunk_end, piece["end_ms"]) - chunk[0]["start_ms"]
            if gap > max_gap_ms or span > max_window_ms or (span > target_window_ms and gap >= 0):
                moments.append(_moment(chunk))
                chunk = (
                    [
                        prior
                        for prior in chunk
                        if gap <= max_gap_ms
                        and prior["end_ms"] > chunk_end - overlap_ms
                        and max(prior["end_ms"], piece["end_ms"]) - prior["start_ms"] <= max_window_ms
                    ]
                    if overlap_ms
                    else []
                )
        chunk.append(piece)
        chunk_end = max(item["end_ms"] for item in chunk)
    if chunk:
        moments.append(_moment(chunk))
    return moments


def _openrouter_fallback_key() -> str | None:
    if key := os.getenv("OPENROUTER_API_KEY"):
        return key
    for key_var, url_var in (
        ("MEDIA_EMBEDDING_API_KEY", "MEDIA_EMBEDDING_BASE_URL"),
        ("MEDIA_VISION_API_KEY", "MEDIA_VISION_BASE_URL"),
    ):
        key = os.getenv(key_var)
        if key and _is_host(os.getenv(url_var, ""), "openrouter.ai"):
            return key
    return None


def _select_transcriber() -> DeepgramTranscriber | OpenAITranscriber | GeminiTranscriber:
    provider = os.getenv("MEDIA_STT_PROVIDER", "").strip().lower()
    if provider == "openrouter":
        api_key = os.getenv("MEDIA_STT_API_KEY") or _openrouter_fallback_key()
        if not api_key:
            raise MediaError("STT provider not configured")
        return GeminiTranscriber(
            api_key,
            base_url=os.getenv("MEDIA_STT_BASE_URL") or DEFAULT_OPENROUTER_STT_BASE_URL,
            model=os.getenv("MEDIA_STT_MODEL") or DEFAULT_OPENROUTER_STT_MODEL,
        )
    if provider == "gemini":
        api_key = os.getenv("MEDIA_STT_API_KEY") or os.getenv("GEMINI_API_KEY")
        if not api_key:
            raise MediaError("STT provider not configured")
        return GeminiTranscriber(
            api_key,
            base_url=os.getenv("MEDIA_STT_BASE_URL") or DEFAULT_GEMINI_STT_BASE_URL,
            model=os.getenv("MEDIA_STT_MODEL") or DEFAULT_GEMINI_STT_MODEL,
        )
    if provider in {"openrouter-stt", "mai"}:
        api_key = os.getenv("MEDIA_STT_API_KEY") or _openrouter_fallback_key()
        if not api_key:
            raise MediaError("STT provider not configured")
        return OpenAITranscriber(
            api_key,
            base_url=os.getenv("MEDIA_STT_BASE_URL") or DEFAULT_OPENROUTER_STT_BASE_URL,
            model=os.getenv("MEDIA_STT_MODEL") or DEFAULT_OPENROUTER_TRANSCRIBE_MODEL,
            diarize=os.getenv("MEDIA_STT_DIARIZE", "1") != "0",
        )
    if provider == "openai":
        api_key = os.getenv("MEDIA_STT_API_KEY") or os.getenv("OPENAI_API_KEY")
        if not api_key:
            raise MediaError("STT provider not configured")
        return OpenAITranscriber(
            api_key,
            base_url=os.getenv("MEDIA_STT_BASE_URL", DEFAULT_OPENAI_STT_BASE_URL),
            model=os.getenv("MEDIA_STT_MODEL", DEFAULT_OPENAI_STT_MODEL),
            diarize=os.getenv("MEDIA_STT_DIARIZE", "0") == "1",
        )
    if provider == "deepgram":
        api_key = os.getenv("MEDIA_STT_API_KEY") or os.getenv("DEEPGRAM_API_KEY")
        if not api_key:
            raise MediaError("STT provider not configured")
        return DeepgramTranscriber(
            api_key,
            base_url=os.getenv("MEDIA_STT_BASE_URL", DEFAULT_STT_BASE_URL),
            model=os.getenv("MEDIA_STT_MODEL", DEFAULT_STT_MODEL),
        )
    # Auto: Deepgram -> explicit MEDIA_STT_API_KEY -> Gemini -> OpenRouter -> OpenAI.
    if os.getenv("DEEPGRAM_API_KEY"):
        return DeepgramTranscriber(
            os.environ["DEEPGRAM_API_KEY"],
            base_url=os.getenv("MEDIA_STT_BASE_URL", DEFAULT_STT_BASE_URL),
            model=os.getenv("MEDIA_STT_MODEL", DEFAULT_STT_MODEL),
        )
    if os.getenv("MEDIA_STT_API_KEY"):
        stt_base = os.getenv("MEDIA_STT_BASE_URL", "")
        if _is_host(stt_base, "openrouter.ai") or _is_host(stt_base, "googleapis.com"):
            return GeminiTranscriber(
                os.environ["MEDIA_STT_API_KEY"],
                base_url=stt_base,
                model=os.getenv("MEDIA_STT_MODEL") or None,
            )
        return DeepgramTranscriber(
            os.environ["MEDIA_STT_API_KEY"],
            base_url=stt_base or DEFAULT_STT_BASE_URL,
            model=os.getenv("MEDIA_STT_MODEL", DEFAULT_STT_MODEL),
        )
    if os.getenv("GEMINI_API_KEY"):
        return GeminiTranscriber(
            os.environ["GEMINI_API_KEY"],
            base_url=os.getenv("MEDIA_STT_BASE_URL") or DEFAULT_GEMINI_STT_BASE_URL,
            model=os.getenv("MEDIA_STT_MODEL") or DEFAULT_GEMINI_STT_MODEL,
        )
    if openrouter_key := _openrouter_fallback_key():
        return GeminiTranscriber(
            openrouter_key,
            base_url=os.getenv("MEDIA_STT_BASE_URL") or DEFAULT_OPENROUTER_STT_BASE_URL,
            model=os.getenv("MEDIA_STT_MODEL") or DEFAULT_OPENROUTER_STT_MODEL,
        )
    if os.getenv("OPENAI_API_KEY"):
        return OpenAITranscriber(
            os.environ["OPENAI_API_KEY"],
            base_url=os.getenv("MEDIA_STT_BASE_URL", DEFAULT_OPENAI_STT_BASE_URL),
            model=os.getenv("MEDIA_STT_MODEL", DEFAULT_OPENAI_STT_MODEL),
        )
    raise MediaError("STT provider not configured")


def transcribe(
    queue: MediaQueue,
    store: BlobStore,
    job: Job,
    asset: dict,
    scratch: Path,
    *,
    transcriber: DeepgramTranscriber | OpenAITranscriber | GeminiTranscriber | None = None,
) -> None:
    audio_key = derivative_key(job.asset_id, "audio")
    if store.head(audio_key) is None:
        # Silent video: no audio derivative was produced, nothing to transcribe.
        return
    if transcriber is None:
        transcriber = _select_transcriber()
    if isinstance(transcriber, GeminiTranscriber):
        utterances = transcriber.transcribe(store, audio_key, scratch)
    elif isinstance(transcriber, OpenAITranscriber):
        names = []
        size = len("Names: ")
        for hint in queue.owner_speaker_hints(job.owner_id):
            added = len(hint) + (2 if names else 0)
            if size + added <= 400:
                names.append(hint)
                size += added
        utterances = transcriber.transcribe(store, audio_key, prompt="Names: " + ", ".join(names) if names else "")
    else:
        audio_url = store.presign_get(audio_key, expires_in=900)
        utterances = transcriber.transcribe(audio_url)
    queue.replace_utterances(job, utterances, refresh_index=True)
    if utterances and os.getenv("MEDIA_ENABLE_VOICEPRINTS", "1") != "0":
        queue.enqueue_asset_job(job, "extract_voiceprints", requeue=True)
    if utterances and os.getenv("MEDIA_PRETRANSLATE_CAPTIONS", "1") != "0":
        queue.enqueue_asset_job(job, "generate_captions", requeue=True)
    queue.request_clip_understanding(job)


def index_transcript(
    queue: MediaQueue,
    store: BlobStore,
    job: Job,
    asset: dict,
    scratch: Path,
    *,
    embedder: OpenAIEmbedder | None = None,
) -> None:
    moments = chunk_utterances_for_moments(queue.speech_utterances(job))
    embedder = embedder or configured_embedder()
    embeddings = (
        embedder.embed_batch([moment["description"] for moment in moments])
        if embedder and moments
        else [None] * len(moments)
    )
    for moment, embedding in zip(moments, embeddings, strict=True):
        moment["embedding"] = embedding
    queue.replace_moments(job, "transcript", moments)
    queue.request_clip_understanding(job)
