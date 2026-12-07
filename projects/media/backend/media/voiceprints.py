from collections import defaultdict
from math import hypot, isfinite

MODEL_VERSION = "campplus_zh_en_v1"
EMBEDDING_DIMENSION = 192
AUTO_ASSIGN_THRESHOLD = 0.72
AUTO_ASSIGN_MARGIN = 0.08
SUGGEST_THRESHOLD = 0.56
INBOX_CLUSTER_THRESHOLD = 0.68


def l2_normalize(vec: list[float]) -> list[float]:
    norm = hypot(*vec)
    return [value / norm for value in vec] if norm and isfinite(norm) else [0.0] * len(vec)


def _dot(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b, strict=True))


def cosine_similarity(a: list[float], b: list[float]) -> float:
    return _dot(l2_normalize(a), l2_normalize(b))


def _centroid(embeddings: list[list[float]]) -> list[float]:
    return l2_normalize([sum(column) for column in zip(*embeddings, strict=True)])


def build_speaker_profiles(confirmed_samples: list[dict], max_exemplars: int = 12) -> dict[str, dict]:
    by_speaker = defaultdict(list)
    for sample in sorted(confirmed_samples, key=lambda row: -row.get("quality", 1.0)):
        if sample["speaker_id"] is not None:
            by_speaker[str(sample["speaker_id"])].append(l2_normalize(sample["embedding"]))
    return {
        speaker_id: {"centroid": _centroid(exemplars), "exemplars": exemplars[:max_exemplars]}
        for speaker_id, exemplars in by_speaker.items()
    }


def score_cluster(cluster_samples: list[dict], profiles: dict[str, dict]) -> dict | None:
    if not cluster_samples or not profiles:
        return None
    centroid = _centroid([l2_normalize(sample["embedding"]) for sample in cluster_samples])
    scores = []
    for speaker_id, profile in profiles.items():
        similarity = cosine_similarity(centroid, profile["centroid"])
        best = max((cosine_similarity(centroid, embedding) for embedding in profile["exemplars"]),
                   default=similarity)
        score = 0.6 * similarity + 0.4 * best
        scores.append((max(-1.0, min(1.0, score)), speaker_id))
    scores.sort(key=lambda result: (-result[0], result[1]))
    score, speaker_id = scores[0]
    margin = score - (scores[1][0] if len(scores) > 1 else 0.0)
    if score >= AUTO_ASSIGN_THRESHOLD and margin >= AUTO_ASSIGN_MARGIN:
        decision = "auto"
    elif score >= SUGGEST_THRESHOLD:
        decision = "suggest"
    else:
        decision = "none"
    return {"speaker_id": speaker_id, "score": score, "margin": margin, "decision": decision}


def cluster_unknown_samples(
    samples: list[dict], rejected_pairs: set[tuple[str, str]], threshold: float = INBOX_CLUSTER_THRESHOLD,
) -> list[list[dict]]:
    groups = []
    rejected = {frozenset(pair) for pair in rejected_pairs}
    unit_vectors = {str(sample["id"]): l2_normalize(sample["embedding"]) for sample in samples}
    for sample in sorted(samples, key=lambda row: str(row["id"])):
        sample_id = str(sample["id"])
        for group in groups:
            if all(
                frozenset((sample_id, str(other["id"]))) not in rejected
                and _dot(unit_vectors[sample_id], unit_vectors[str(other["id"])]) >= threshold
                for other in group
            ):
                group.append(sample)
                break
        else:
            groups.append([sample])
    return groups
