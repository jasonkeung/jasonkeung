"""HTTP providers for media embeddings, Decisions reranking, and caption translation."""

import json
import math
import os
import re
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import httpx

from .captions import cue_needs_translation, utterances_match_language
from .languages import HAN_RE, VIETNAMESE_RE, to_traditional_chinese

DEFAULT_EMBEDDING_BASE_URL = "https://api.openai.com/v1"
DEFAULT_EMBEDDING_MODEL = "text-embedding-3-small"
DEFAULT_TRANSLATION_BASE_URL = "https://api.openai.com/v1"
DEFAULT_TRANSLATION_MODEL = "gpt-4o-mini"

_TRANSLATION_INSTRUCTIONS = {
    "en": (
        "Translate all non-English speech, including Cantonese, Mandarin, other Chinese dialects, "
        "Vietnamese, and mixed-language or code-switched cues, into natural English only. "
        "Never leave Chinese characters or Vietnamese text in the translation."
    ),
    "zh-Hant": (
        "Translate all speech, including English, Vietnamese, and Simplified Chinese, into "
        "natural Traditional Chinese (繁體中文) only, using Hong Kong or Cantonese-compatible phrasing. "
        "Never output Simplified Chinese characters or leave English sentences untranslated."
    ),
    "vi": (
        "Translate all speech, including English, Cantonese, Mandarin, and other Chinese dialects, "
        "into natural Vietnamese (Tiếng Việt) only. Never leave Chinese characters or untranslated English sentences."
    ),
}


class ProviderNotConfiguredError(RuntimeError):
    """A provider was asked to do work without the required API key."""


class EmbeddingProvider:
    """OpenAI-compatible text embeddings."""

    def __init__(
        self,
        *,
        api_key: str | None,
        base_url: str = DEFAULT_EMBEDDING_BASE_URL,
        model: str = DEFAULT_EMBEDDING_MODEL,
        client: httpx.Client | None = None,
    ):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.model = model
        self._client = client

    @property
    def client(self) -> httpx.Client:
        if self._client is None:
            self._client = httpx.Client()
        return self._client

    @property
    def configured(self) -> bool:
        return bool(self.api_key)

    def embed(self, text: str) -> list[float] | None:
        if not self.configured:
            return None
        response = self.client.post(
            f"{self.base_url}/embeddings",
            headers={"Authorization": f"Bearer {self.api_key}"},
            json={"input": text, "model": self.model},
            timeout=15.0,
        )
        response.raise_for_status()
        try:
            embedding = response.json()["data"][0]["embedding"]
        except (KeyError, IndexError, TypeError) as exc:
            raise ValueError("Embedding provider returned malformed data") from exc
        if (
            not isinstance(embedding, list)
            or len(embedding) != 1536
            or not all(type(value) in (int, float) and math.isfinite(value) for value in embedding)
            or not any(embedding)
        ):
            raise ValueError("Embedding provider returned an invalid search vector")
        return embedding

    @classmethod
    def from_env(cls, client: httpx.Client | None = None) -> "EmbeddingProvider":
        return cls(
            api_key=os.getenv("MEDIA_EMBEDDING_API_KEY"),
            base_url=os.getenv("MEDIA_EMBEDDING_BASE_URL", DEFAULT_EMBEDDING_BASE_URL),
            model=os.getenv("MEDIA_EMBEDDING_MODEL", DEFAULT_EMBEDDING_MODEL),
            client=client,
        )


OPENROUTER_DECISIONS_URL = "https://openrouter.ai/api/alpha/decisions"
GOOGLE_DECISIONS_URL = "https://generativelanguage.googleapis.com/v1beta/decisions"


def _moment_time(milliseconds: int) -> str:
    minutes, seconds = divmod(milliseconds // 1000, 60)
    return f"{minutes:02d}:{seconds:02d}"


class DecisionReranker:
    def __init__(
        self,
        *,
        api_key: str,
        base_url: str = OPENROUTER_DECISIONS_URL,
        model: str | None = None,
        min_score: float = 0.35,
        client: httpx.Client | None = None,
    ):
        self.api_key = api_key
        self.url = base_url.rstrip("/")
        if not self.url.endswith("/decisions"):
            self.url += "/decisions"
        host = httpx.URL(self.url).host
        self.google = host == "googleapis.com" or host.endswith(".googleapis.com")
        self.model = model or ("gemini-decision-1" if self.google else "google/gemini-decision-1")
        if not 0 <= min_score <= 1:
            raise ValueError("MEDIA_RERANK_MIN_SCORE must be between 0 and 1")
        self.min_score = min_score
        self.client = client

    @classmethod
    def from_env(cls, client: httpx.Client | None = None) -> "DecisionReranker | None":
        if os.getenv("MEDIA_RERANK_ENABLED") == "0":
            return None
        api_key = os.getenv("MEDIA_RERANK_API_KEY")
        url = OPENROUTER_DECISIONS_URL
        model = None
        if api_key:
            url = os.getenv("MEDIA_RERANK_BASE_URL") or url
            model = os.getenv("MEDIA_RERANK_MODEL")
        else:
            embedding_key = os.getenv("MEDIA_EMBEDDING_API_KEY")
            if embedding_key:
                host = httpx.URL(os.getenv("MEDIA_EMBEDDING_BASE_URL", "")).host
                if host == "openrouter.ai" or host.endswith(".openrouter.ai"):
                    api_key = embedding_key
            api_key = api_key or os.getenv("OPENROUTER_API_KEY")
            if not api_key:
                api_key = os.getenv("GEMINI_API_KEY")
                url = GOOGLE_DECISIONS_URL
        if not api_key:
            return None
        return cls(
            api_key=api_key,
            base_url=url,
            model=model,
            min_score=float(os.getenv("MEDIA_RERANK_MIN_SCORE") or "0.35"),
            client=client,
        )

    def rerank(self, query: str, candidates: list[dict]) -> list[dict]:
        if not candidates:
            return []
        questions = {}
        encoded_candidates = []
        for index, row in enumerate(candidates):
            key = f"m{index}"
            metadata = row.get("metadata") or {}
            heard = metadata.get("heard_context")
            encoded_candidates.append(
                {
                    "id": key,
                    "source_kind": row["source_kind"],
                    "filename": " ".join((row.get("filename") or "").split())[:200],
                    "start": _moment_time(row["start_ms"]),
                    "end": _moment_time(row["end_ms"]),
                    "text": " ".join(row["description"].split())[:600],
                    "visible": (metadata.get("visible") or "")[:600],
                    "context": (metadata.get("context") or "")[:600],
                    "heard_context": {
                        "start_ms": heard.get("start_ms"),
                        "text": (heard.get("text") or "")[:600],
                        "english_text": (heard.get("english_text") or "")[:600],
                    } if isinstance(heard, dict) else None,
                    "clip_summary": (row.get("clip_summary") or "")[:600],
                    "location_label": row.get("location_label"),
                    "captured_at": str(row["captured_at"]) if row.get("captured_at") else None,
                }
            )
            questions[key] = {
                "type": "noul",
                "instructions": (
                    f"Does the candidate with id '{key}' meaningfully match the user's search query? "
                    "Prefer evidence in the moment itself over broader clip context, especially for specific shots."
                ),
            }
        state = json.dumps({"query": query[:500], "candidates": encoded_candidates}, ensure_ascii=False)
        headers = {"x-goog-api-key": self.api_key} if self.google else {"Authorization": f"Bearer {self.api_key}"}
        post = self.client.post if self.client is not None else httpx.post
        response = post(
            self.url,
            headers=headers,
            json={"model": self.model, "input" if self.google else "state": state, "questions": questions},
            timeout=10,
        )
        response.raise_for_status()
        try:
            answers = response.json()["answers"]
            scores = [answers[key]["noul"] for key in questions]
        except (KeyError, TypeError) as exc:
            raise ValueError("Decisions provider returned malformed answers") from exc
        ranked = []
        for candidate, score in zip(candidates, scores, strict=True):
            if type(score) not in (int, float) or not 0 <= score <= 1:
                raise ValueError("Decisions provider returned an invalid probability")
            if score >= self.min_score or (candidate.get("exact_lexical") and score >= 0.20):
                ranked.append((score, candidate["score"], candidate))
        ranked.sort(key=lambda hit: (hit[0], hit[1]), reverse=True)
        return [{**candidate, "score": score} for score, _, candidate in ranked]


def openrouter_reasoning_options(base_url: str) -> dict[str, Any]:
    host = httpx.URL(base_url).host or ""
    if host == "openrouter.ai" or host.endswith(".openrouter.ai"):
        effort = os.getenv("MEDIA_OPENROUTER_REASONING_EFFORT", "none").strip()
        if effort:
            return {"reasoning": {"effort": effort}}
    return {}


class TranslationProvider:
    """OpenAI-compatible caption translation in bounded batches."""

    def __init__(
        self,
        *,
        api_key: str | None,
        base_url: str = DEFAULT_TRANSLATION_BASE_URL,
        model: str = DEFAULT_TRANSLATION_MODEL,
        client: httpx.Client | None = None,
        batch_size: int = 16,
        max_workers: int = 8,
    ):
        if batch_size < 1:
            raise ValueError("batch_size must be at least 1")
        if max_workers < 1:
            raise ValueError("max_workers must be at least 1")
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.batch_size = batch_size
        self.max_workers = max_workers
        self._client = client

    @property
    def client(self) -> httpx.Client:
        if self._client is None:
            self._client = httpx.Client(limits=httpx.Limits(max_connections=20, max_keepalive_connections=10))
        return self._client

    @property
    def configured(self) -> bool:
        return bool(self.api_key)

    @staticmethod
    def _has_untranslated_leak(text: str, target_language: str) -> bool:
        if target_language == "en":
            return bool(HAN_RE.search(text) or VIETNAMESE_RE.search(text))
        if target_language == "vi":
            return bool(HAN_RE.search(text))
        return False

    def _request_translations(
        self, client: httpx.Client, texts: dict[int, str], target_language: str, system_prompt: str
    ) -> dict[int, str]:
        response = client.post(
            f"{self.base_url}/chat/completions",
            headers={"Authorization": f"Bearer {self.api_key}"},
            json={
                "model": self.model,
                "response_format": {"type": "json_object"},
                **openrouter_reasoning_options(self.base_url),
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {
                        "role": "user",
                        "content": json.dumps(
                            {
                                "target_language": target_language,
                                "cues": [{"index": index, "text": text} for index, text in texts.items()],
                            },
                            ensure_ascii=False,
                        ),
                    },
                ],
            },
            timeout=45.0,
        )
        response.raise_for_status()
        data = response.json()
        content = data["choices"][0]["message"]["content"]
        try:
            if isinstance(content, str):
                fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", content.strip(), re.IGNORECASE | re.DOTALL)
                if fenced:
                    content = fenced[1]
            decoded: dict[str, Any] = json.loads(content)
            translations = decoded["translations"]
        except (KeyError, ValueError, TypeError) as exc:
            raise RuntimeError("Translation provider returned malformed JSON") from exc

        if not isinstance(translations, list):
            raise RuntimeError("Translation provider returned malformed JSON")
        by_index: dict[int, str] = {}
        for item in translations:
            if not isinstance(item, dict) or type(item.get("index")) not in (int, str):
                continue
            try:
                index = int(item["index"])
            except ValueError:
                continue
            if index in texts and "text" in item:
                by_index[index] = str(item["text"])
        return by_index

    def translate_cues(self, cues: list[dict], target_language: str) -> list[dict]:
        """Translate cue text while preserving cue order and metadata."""
        if not cues:
            return []
        if not self.configured:
            raise ProviderNotConfiguredError(
                "Translation is not configured; set MEDIA_TRANSLATE_API_KEY "
                "(or MEDIA_EMBEDDING_API_KEY or OPENROUTER_API_KEY)"
            )
        instructions = _TRANSLATION_INSTRUCTIONS.get(
            target_language, f"Translate all cues into {target_language} only."
        )
        base_prompt = (
            f"You translate subtitle cues. {instructions} Return only a JSON "
            'object with a "translations" array of '
            '{"index": <int>, "text": "<translation>"} '
            "preserving the exact order and indices of the input cues."
        )
        strict_prompt = (
            f"{base_prompt} STRICT REQUIREMENT: Your output MUST NOT leave any untranslated "
            f"foreign-script words or characters. Translate EVERY cue completely into {target_language}."
        )
        client = self.client

        def translate_batch(start: int) -> list[dict]:
            batch = cues[start : start + self.batch_size]
            texts = {index: cue["text"] for index, cue in enumerate(batch)}
            translations = self._request_translations(client, texts, target_language, base_prompt)
            retry_texts = {
                index: text
                for index, text in texts.items()
                if index not in translations or self._has_untranslated_leak(translations[index], target_language)
            }
            if retry_texts:
                translations.update(self._request_translations(client, retry_texts, target_language, strict_prompt))

            translated = []
            for index, cue in enumerate(batch):
                if index not in translations:
                    raise RuntimeError(f"Translation provider dropped a cue (missing index {start + index})")
                text = translations[index]
                if self._has_untranslated_leak(text, target_language):
                    raise RuntimeError(
                        f"Translation output still contained untranslated characters for {target_language}"
                    )
                if target_language == "zh-Hant":
                    text = to_traditional_chinese(text)
                translated.append({**cue, "text": text})
            return translated

        batch_starts = range(0, len(cues), self.batch_size)
        if len(batch_starts) == 1:
            return translate_batch(0)
        with ThreadPoolExecutor(max_workers=min(self.max_workers, len(batch_starts))) as executor:
            return [cue for batch in executor.map(translate_batch, batch_starts) for cue in batch]

    @classmethod
    def from_env(cls, client: httpx.Client | None = None) -> "TranslationProvider":
        api_key = os.getenv("MEDIA_TRANSLATE_API_KEY") or os.getenv("MEDIA_EMBEDDING_API_KEY")
        base_url = DEFAULT_TRANSLATION_BASE_URL
        model = DEFAULT_TRANSLATION_MODEL
        if not api_key and (api_key := os.getenv("OPENROUTER_API_KEY")):
            base_url = "https://openrouter.ai/api/v1"
            model = f"openai/{model}"
        return cls(
            api_key=api_key,
            base_url=os.getenv("MEDIA_TRANSLATE_BASE_URL", base_url),
            model=os.getenv("MEDIA_TRANSLATE_MODEL", model),
            client=client,
        )


def translate_caption_cues(
    provider: TranslationProvider,
    utterances: list[dict],
    cues: list[dict],
    target_language: str,
    *,
    force_all: bool = False,
) -> list[dict]:
    if force_all or not utterances_match_language(utterances, target_language):
        return provider.translate_cues(cues, target_language)

    indices = [
        index for index, cue in enumerate(cues)
        if cue_needs_translation(cue["text"], target_language)
    ]
    translated = provider.translate_cues([cues[index] for index in indices], target_language)
    result = cues.copy()
    for index, cue in zip(indices, translated, strict=True):
        result[index] = cue
    return result
