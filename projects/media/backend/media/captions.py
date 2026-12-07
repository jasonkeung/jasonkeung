"""Pure, deterministic caption formatting and multi-clip timeline rebasing.

These helpers never touch the network or the database. They accept plain
dictionaries so the router can hand them rows straight from the Supabase
client and tests can call them with tiny fixtures.
"""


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
    ``text``, and optional ``speaker``.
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
                within = [
                    word
                    for word in words
                    if word["end_ms"] > clip_start and word["start_ms"] < clip_end
                ]
                if not within:
                    continue
                start = min(word["start_ms"] for word in within)
                end = max(word["end_ms"] for word in within)
                start = max(start, clip_start)
                end = min(end, clip_end)
                text = " ".join(
                    word.get("w") if "w" in word else word["text"] for word in within
                )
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
            rebased.append(cue)
        offset += clip_end - clip_start
    return rebased
