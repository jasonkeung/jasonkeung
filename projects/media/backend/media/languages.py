from functools import lru_cache
import re

from opencc import OpenCC


_LANGUAGE_TAG = re.compile(r"[a-z]{2,8}(?:-[a-z0-9]{1,8})*", re.IGNORECASE | re.ASCII)
_TRADITIONAL_CHINESE_TAGS = {"yue", "zh", "zh-hk", "zh-tw", "zh-hant", "zh-yue"}
HAN_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")
NON_ASCII_LATIN_RE = re.compile(r"[\u00c0-\u024f\u1e00-\u1eff]")
VIETNAMESE_RE = re.compile(r"[ăđơưạ-ỹ\u0309\u0323]", re.IGNORECASE)
LATIN_WORD_RE = re.compile(r"[A-Za-z]{2,}")


@lru_cache(maxsize=1)
def _s2hk() -> OpenCC:
    return OpenCC("s2hk")


def to_traditional_chinese(text: str) -> str:
    if not text or not HAN_RE.search(text):
        return text
    return _s2hk().convert(text)


def has_simplified_chinese(text: str) -> bool:
    return bool(HAN_RE.search(text) and to_traditional_chinese(text) != text)


def normalize_language(code: str | None) -> str:
    tag = (code or "").strip().replace("_", "-")
    if len(tag) > 20 or not _LANGUAGE_TAG.fullmatch(tag):
        return "en"
    lowered = tag.lower()
    if lowered in _TRADITIONAL_CHINESE_TAGS:
        return "zh-Hant"
    primary = lowered.split("-", 1)[0]
    if primary in {"en", "vi"}:
        return primary
    return tag
