"""HTTP providers for media embeddings, Decisions reranking, and caption translation."""

import json
import math
import os
from typing import Any

import httpx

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
            encoded_candidates.append(
                {
                    "id": key,
                    "source_kind": row["source_kind"],
                    "filename": " ".join((row.get("filename") or "").split())[:200],
                    "start": _moment_time(row["start_ms"]),
                    "end": _moment_time(row["end_ms"]),
                    "text": " ".join(row["description"].split())[:600],
                }
            )
            questions[key] = {
                "type": "noul",
                "instructions": f"Does the candidate with id '{key}' meaningfully match the user's search query?",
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


class TranslationProvider:
    """OpenAI-compatible caption translation via a single JSON chat call."""

    def __init__(
        self,
        *,
        api_key: str | None,
        base_url: str = DEFAULT_TRANSLATION_BASE_URL,
        model: str = DEFAULT_TRANSLATION_MODEL,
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

    @staticmethod
    def _has_untranslated_leak(cues: list[dict], target_language: str) -> bool:
        if target_language == "en":
            return any(HAN_RE.search(cue["text"]) or VIETNAMESE_RE.search(cue["text"]) for cue in cues)
        if target_language == "vi":
            return any(HAN_RE.search(cue["text"]) for cue in cues)
        return False

    def _request_translations(self, cues: list[dict], indexed: list[dict], target_language: str, system_prompt: str) -> list[dict]:
        response = self.client.post(
            f"{self.base_url}/chat/completions",
            headers={"Authorization": f"Bearer {self.api_key}"},
            json={
                "model": self.model,
                "response_format": {"type": "json_object"},
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {
                        "role": "user",
                        "content": json.dumps(
                            {
                                "target_language": target_language,
                                "cues": indexed,
                            },
                            ensure_ascii=False,
                        ),
                    },
                ],
            },
            timeout=30.0,
        )
        response.raise_for_status()
        data = response.json()
        content = data["choices"][0]["message"]["content"]
        try:
            decoded: dict[str, Any] = json.loads(content)
            translations = decoded["translations"]
        except (KeyError, ValueError, TypeError) as exc:
            raise RuntimeError("Translation provider returned malformed JSON") from exc

        by_index = {item["index"]: item for item in translations}
        translated: list[dict] = []
        for index, cue in enumerate(cues):
            item = by_index.get(index)
            if item is None:
                raise RuntimeError(
                    "Translation provider dropped a cue "
                    f"(missing index {index})"
                )
            text = str(item["text"])
            if target_language == "zh-Hant":
                text = to_traditional_chinese(text)
            copy = dict(cue)
            copy["text"] = text
            translated.append(copy)
        return translated

    def translate_cues(self, cues: list[dict], target_language: str) -> list[dict]:
        """Translate a full cue list in one call, preserving index and timing.

        Each cue keeps its ``start_ms``/``end_ms``/``speaker``; only ``text``
        is replaced with the translation for ``target_language``.
        """
        if not self.configured:
            raise ProviderNotConfiguredError(
                "Translation is not configured; set MEDIA_TRANSLATE_API_KEY "
                "(or MEDIA_EMBEDDING_API_KEY or OPENROUTER_API_KEY)"
            )
        instructions = _TRANSLATION_INSTRUCTIONS.get(
            target_language, f"Translate all cues into {target_language} only."
        )
        indexed = [
            {
                "index": index,
                "start_ms": cue["start_ms"],
                "end_ms": cue["end_ms"],
                "speaker": cue.get("speaker"),
                "text": cue["text"],
            }
            for index, cue in enumerate(cues)
        ]
        base_prompt = (
            f"You translate subtitle cues. {instructions} Return only a JSON "
            'object with a "translations" array of '
            '{"index": <int>, "text": "<translation>"} '
            "preserving the exact order and indices of the input cues."
        )
        translated = self._request_translations(cues, indexed, target_language, base_prompt)
        if self._has_untranslated_leak(translated, target_language):
            strict_prompt = (
                f"{base_prompt} STRICT REQUIREMENT: Your output MUST NOT leave any untranslated "
                f"foreign-script words or characters. Translate EVERY cue completely into {target_language}."
            )
            translated = self._request_translations(cues, indexed, target_language, strict_prompt)
            if self._has_untranslated_leak(translated, target_language):
                raise RuntimeError(
                    f"Translation output still contained untranslated characters for {target_language}"
                )
        return translated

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
