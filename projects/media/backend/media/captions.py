"""Pure, deterministic caption formatting and multi-clip timeline rebasing.

These helpers never touch the network or the database. The API and worker
pass in plain dictionaries for utterances and cues.
"""

import re
from math import ceil

from .languages import (
    HAN_RE,
    LATIN_WORD_RE,
    NON_ASCII_LATIN_RE,
    VIETNAMESE_RE,
    has_simplified_chinese,
    normalize_language,
    to_traditional_chinese,
)

_CJK = re.compile(
    r"[\u1100-\u11ff\u2e80-\u30ff\u3130-\u318f\u31c0-\u31ff"
    r"\u3400-\u4dbf\u4e00-\u9fff\ua960-\ua97f\uac00-\ud7ff"
    r"\uf900-\ufaff\ufe10-\ufe1f\ufe30-\ufe4f\uff01-\uffee"
    r"\U0001aff0-\U0001b16f\U00020000-\U000323af]"
)
_OPENING = "([{「『（《【“‘"
_CLOSING = ".,!?;:)]}%，。！？；：、…」』）》】”’"
_SENTENCE_END = ".!?。！？…"
_CLAUSE_END = ",;:、，；："


def weighted_length(text: str) -> int:
    return len(text) + sum(1 for _ in _CJK.finditer(text))


def join_tokens(tokens: list[str]) -> str:
    parts = []
    previous = ""
    for token in tokens:
        token = token.strip()
        if not token:
            continue
        if (
            previous
            and previous not in _OPENING
            and token[0] not in _CLOSING
            and not (_CJK.fullmatch(previous) and _CJK.match(token))
        ):
            parts.append(" ")
        parts.append(token)
        previous = token[-1]
    return "".join(parts)


def _break_points(text: str):
    for index in range(1, len(text)):
        left, right = text[index - 1], text[index]
        if left.isspace():
            continue
        if right.isspace() or (
            left not in _OPENING
            and right not in _CLOSING
            and (_CJK.fullmatch(left) or _CJK.fullmatch(right))
        ):
            preference = 8 if left in _SENTENCE_END else 4 if left in _CLAUSE_END else 0
            yield index, preference + (2 if right.isspace() else 0)


def has_oversized_cue(texts: list[str], *, threshold: int = 72) -> bool:
    return any(
        weighted_length(text) > threshold and next(_break_points(text.strip()), None) is not None
        for text in texts
    )


def _split_text(text: str, limit: int, desired_count: int, max_count: int) -> list[str]:
    remaining = text.strip()
    pieces = []
    while len(pieces) + 1 < max_count:
        weight = weighted_length(remaining)
        if weight <= limit:
            break
        count = max(ceil(weight / limit), desired_count - len(pieces))
        target = ceil(weight / count)
        best = None
        for index, preference in _break_points(remaining):
            size = weighted_length(remaining[:index])
            if size > limit:
                if best is None:
                    best = (0, index)
                break
            score = abs(target - size) - preference
            if best is None or score < best[0]:
                best = (score, index)
        if best is None:
            break
        _, index = best
        pieces.append(remaining[:index])
        remaining = remaining[index:].lstrip()
    return [*pieces, remaining]


def split_long_cues(
    cues: list[dict], *, max_weighted_chars: int = 48, max_duration_ms: int = 5000
) -> list[dict]:
    result = []
    for cue in cues:
        start, end = cue["start_ms"], cue["end_ms"]
        duration = end - start
        text = cue["text"]
        if weighted_length(text) <= max_weighted_chars or duration < 2:
            result.append(cue)
            continue

        pieces = _split_text(
            text, max_weighted_chars, ceil(duration / max_duration_ms), duration
        )
        if len(pieces) == 1:
            result.append(cue)
            continue
        weights = [weighted_length(piece) for piece in pieces]
        total_weight = sum(weights)
        elapsed_weight = 0
        previous_end = start
        for index, (piece, weight) in enumerate(zip(pieces, weights, strict=True)):
            elapsed_weight += weight
            remaining_pieces = len(pieces) - index - 1
            proportional_end = start + round(duration * elapsed_weight / total_weight)
            piece_end = min(end - remaining_pieces, max(previous_end + 1, proportional_end))
            result.append({**cue, "text": piece, "start_ms": previous_end, "end_ms": piece_end})
            previous_end = piece_end
    return result


def _timed_words(utterance: dict, start: int, end: int) -> list[dict]:
    words = []
    for word in utterance.get("words") or ():
        if not isinstance(word, dict):
            continue
        token = word.get("w") or word.get("text")
        word_start, word_end = word.get("start_ms"), word.get("end_ms")
        if not isinstance(token, str) or not token.strip():
            continue
        if not isinstance(word_start, int) or not isinstance(word_end, int):
            continue
        word_start, word_end = max(start, word_start), min(end, word_end)
        if word_end > word_start:
            words.append({"w": token.strip(), "start_ms": word_start, "end_ms": word_end})
    return words


def split_utterance_into_cues(
    utterance: dict,
    *,
    max_weighted_chars: int = 42,
    max_duration_ms: int = 4500,
    pause_gap_ms: int = 700,
) -> list[dict]:
    start = utterance["start_ms"]
    end = max(start + 1, utterance["end_ms"])
    text = utterance["text"]
    cue = {"start_ms": start, "end_ms": end, "text": text}
    cue.update({key: utterance[key] for key in ("speaker", "language") if key in utterance})
    words = sorted(
        _timed_words(utterance, start, end),
        key=lambda word: (word["start_ms"], word["end_ms"]),
    )
    weight = weighted_length(text)
    if weight <= max_weighted_chars and end - start <= max_duration_ms and (
        weight <= 24
        or all(right["start_ms"] - left["end_ms"] < pause_gap_ms for left, right in zip(words, words[1:]))
    ):
        return [cue]
    if not words:
        return split_long_cues(
            [cue], max_weighted_chars=max_weighted_chars, max_duration_ms=max_duration_ms
        )

    traditional = bool(HAN_RE.search(text)) or utterance.get("language") == "zh-Hant"
    chunks = []
    chunk = []
    chunk_text = ""
    for word in words:
        candidate = join_tokens([chunk_text, word["w"]])
        if chunk and (
            word["start_ms"] - chunk[-1]["end_ms"] >= pause_gap_ms
            or weighted_length(candidate) > max_weighted_chars
            or word["end_ms"] - chunk[0]["start_ms"] > max_duration_ms
            or (chunk_text[-1] in _SENTENCE_END and weighted_length(chunk_text) >= 16)
        ):
            chunks.append((chunk, chunk_text))
            chunk = []
            candidate = word["w"]
        chunk.append(word)
        chunk_text = candidate
    chunks.append((chunk, chunk_text))
    return [
        {
            **cue,
            "start_ms": chunk[0]["start_ms"],
            "end_ms": max(word["end_ms"] for word in chunk),
            "text": to_traditional_chinese(chunk_text) if traditional else chunk_text,
        }
        for chunk, chunk_text in chunks
    ]


def strip_single_unnamed_speaker(cues: list[dict]) -> list[dict]:
    speakers = {cue["speaker"] for cue in cues if cue.get("speaker")}
    if len(speakers) == 1 and re.fullmatch(r"SPEAKER_\d+", next(iter(speakers))):
        return [{key: value for key, value in cue.items() if key != "speaker"} for cue in cues]
    return cues


def cues_from_utterances(utterances: list[dict]) -> list[dict]:
    cues = []
    for utterance in utterances:
        speaker = utterance.get("speaker") or utterance.get("diarization_label")
        source = {**utterance, "speaker": speaker} if speaker else utterance
        cues.extend(split_utterance_into_cues(source))
    return strip_single_unnamed_speaker(cues)


def _timestamp(ms: int, separator: str) -> str:
    """Render ``ms`` as ``HH:MM:SS{.mmm|,mmm}`` using the given separator."""
    millis = ms % 1000
    total_seconds = ms // 1000
    seconds = total_seconds % 60
    minutes = (total_seconds // 60) % 60
    hours = total_seconds // 3600
    return f"{hours:02d}:{minutes:02d}:{seconds:02d}{separator}{millis:03d}"


def _cue_text(cue: dict) -> str:
    """Return cue text, prefixing the optional speaker/diarization label."""
    text = cue["text"]
    speaker = cue.get("speaker")
    if speaker:
        return f"{speaker}: {text}"
    return text


def format_vtt(cues: list[dict]) -> str:
    """Format cues as a WebVTT document (``.`` millisecond separator).

    Each cue needs ``start_ms``, ``end_ms``, and ``text``; ``speaker`` is an
    optional extra. The output is deterministic and ends each cue with a blank
    line delimiter, discarding the trailing newline-only artifact.
    """
    blocks: list[list[str]] = []
    for cue in cues:
        start = _timestamp(cue["start_ms"], ".")
        end = _timestamp(cue["end_ms"], ".")
        blocks.append([f"{start} --> {end}", _cue_text(cue)])
    lines = ["WEBVTT"]
    for block in blocks:
        lines.append("")
        lines.extend(block)
    return "\n".join(lines)


def format_srt(cues: list[dict]) -> str:
    """Format cues as SubRip (SRT) text (``,`` millisecond separator)."""
    blocks: list[str] = []
    for index, cue in enumerate(cues, start=1):
        start = _timestamp(cue["start_ms"], ",")
        end = _timestamp(cue["end_ms"], ",")
        blocks.append(f"{index}\n{start} --> {end}\n{_cue_text(cue)}")
    return "\n\n".join(blocks)


def rebase_utterances_for_clips(
    clips: list[dict],
    utterances_by_asset: dict[str, list[dict]],
    *,
    exclude_background: bool = True,
    split: bool = False,
) -> list[dict]:
    """Slice utterances against an ordered clip list onto a stitched timeline.

    ``clips`` is an ordered list of ``{"asset_id": str, "start_ms": int,
    "end_ms": int}``. Any utterance overlapping a clip window is included; its
    time base is moved so that the first clip starts at ``0ms`` and each clip
    follows the previous one contiguously. When an utterance carries a
    ``words`` list (each word having ``text``/``start_ms``/``end_ms``), the
    slice is trimmed to word boundaries; otherwise ``start_ms``/``end_ms`` are
    clamped to the clip window.

    Background utterances (a truthy ``background`` field) are dropped unless
    ``exclude_background`` is false. Cues keep ``start_ms``, ``end_ms``,
    ``text``, optional ``speaker`` and ``language``. With ``split=True``, each
    slice is split into short cues on the stitched timeline.
    """
    rebased: list[dict] = []
    offset = 0
    for clip in clips:
        asset_id = clip["asset_id"]
        clip_start = clip["start_ms"]
        clip_end = clip["end_ms"]
        utterances = utterances_by_asset.get(asset_id, [])
        ordered = sorted(utterances, key=lambda u: (u["start_ms"], u["end_ms"]))
        for utterance in ordered:
            if exclude_background and (utterance.get("is_background") or utterance.get("background")):
                continue
            words = utterance.get("words")
            if words:
                within = _timed_words(utterance, clip_start, clip_end)
                if not within:
                    continue
                start = min(word["start_ms"] for word in within)
                end = max(word["end_ms"] for word in within)
                if split:
                    within.sort(key=lambda word: (word["start_ms"], word["end_ms"]))
                text = join_tokens([word["w"] for word in within])
                if split:
                    text = to_traditional_chinese(text)
            else:
                start = max(utterance["start_ms"], clip_start)
                end = min(utterance["end_ms"], clip_end)
                if start >= end:
                    continue
                text = utterance["text"]

            cue: dict = {
                "start_ms": offset + (start - clip_start),
                "end_ms": offset + (end - clip_start),
                "text": text,
            }
            if language := utterance.get("language"):
                cue["language"] = language
            speaker = utterance.get("speaker") or utterance.get("diarization_label")
            if speaker:
                cue["speaker"] = speaker
            if split:
                if words:
                    cue["words"] = [
                        {
                            **word,
                            "start_ms": offset + word["start_ms"] - clip_start,
                            "end_ms": offset + word["end_ms"] - clip_start,
                        }
                        for word in within
                    ]
                rebased.extend(split_utterance_into_cues(cue))
            else:
                rebased.append(cue)
        offset += clip_end - clip_start
    return rebased


_SPEAKER_PREFIX = re.compile(r"^[^:\n]{1,60}:\s+")
_CUE_TIME_LINE = re.compile(r"^\d{2}:\d{2}:\d{2}[.,]\d{3}\s+-->\s+")
_VIET_ENGLISH_HINT = re.compile(
    r"(?:'(?:s|t|re|ve|ll|m|d)\b|\b(?:the|and|let's|lets|go|going|this|that|with|from|for|you|are|was|were|have|what|when|where|okay|yeah|right|just)\b)",
    re.IGNORECASE,
)


def extract_caption_cue_texts(content: str) -> list[str]:
    texts: list[str] = []
    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line or line == "WEBVTT" or line.isdigit() or _CUE_TIME_LINE.match(line):
            continue
        texts.append(_SPEAKER_PREFIX.sub("", line))
    return texts


def _has_language_leak(text: str, target_language: str) -> bool:
    if target_language == "en":
        return bool(HAN_RE.search(text) or VIETNAMESE_RE.search(text) or NON_ASCII_LATIN_RE.search(text))
    if target_language == "zh-Hant":
        return bool(has_simplified_chinese(text) or LATIN_WORD_RE.search(text))
    if target_language == "vi":
        return bool(HAN_RE.search(text) or _VIET_ENGLISH_HINT.search(text))
    return False


def cue_needs_translation(text: str, target_language: str) -> bool:
    return _has_language_leak(text, target_language) or (
        target_language == "zh-Hant" and not HAN_RE.search(text)
    )


def utterances_match_language(utterances: list[dict], target_language: str) -> bool:
    return all(normalize_language(row.get("language")) == target_language for row in utterances)


def needs_translation(utterances: list[dict], cues: list[dict], target_language: str) -> bool:
    return not utterances_match_language(utterances, target_language) or any(
        cue_needs_translation(cue["text"], target_language) for cue in cues
    )


def cached_track_has_language_leak(content: str, target_language: str) -> bool:
    return any(_has_language_leak(text, target_language) for text in extract_caption_cue_texts(content))


def cached_track_stale(content: str, target_language: str) -> bool:
    cue_texts = extract_caption_cue_texts(content)
    return any(_has_language_leak(text, target_language) for text in cue_texts) or has_oversized_cue(cue_texts)
