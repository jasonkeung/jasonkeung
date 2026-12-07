from math import hypot, sqrt

import pytest

from media.voiceprints import build_speaker_profiles, cluster_unknown_samples, cosine_similarity, l2_normalize, score_cluster


def test_normalization_and_cosine():
    assert l2_normalize([3, 4]) == [0.6, 0.8]
    assert l2_normalize([0, 0]) == [0, 0]
    assert l2_normalize([float("nan"), 1]) == [0, 0]
    assert cosine_similarity([4, 0], [0, 9]) == 0
    assert cosine_similarity([4, 0], [-9, 0]) == -1


def test_profile_uses_multiple_exemplars_and_a_unit_centroid():
    profiles = build_speaker_profiles([
        {"speaker_id": "mom", "embedding": [3, 0], "quality": 1.0},
        {"speaker_id": "mom", "embedding": [0, 4], "quality": 0.9},
    ])
    profile = profiles["mom"]
    assert hypot(*profile["centroid"]) == pytest.approx(1)
    assert profile["exemplars"] == [[1, 0], [0, 1]]
    match = score_cluster([{"embedding": [0, 9]}], profiles)
    assert match["score"] == pytest.approx(0.6 / sqrt(2) + 0.4)
    assert match["decision"] == "auto"


@pytest.mark.parametrize(("similarity", "runner_up", "decision"), [
    (0.72, 0.60, "auto"),
    (0.90, 0.85, "suggest"),
    (0.57, 0.10, "suggest"),
    (0.55, 0.10, "none"),
])
def test_decision_thresholds_and_margin(similarity, runner_up, decision):
    profiles = build_speaker_profiles([
        {"speaker_id": "a", "embedding": [similarity, sqrt(1 - similarity**2)]},
        {"speaker_id": "b", "embedding": [runner_up, sqrt(1 - runner_up**2)]},
    ])
    match = score_cluster([{"embedding": [1, 0]}], profiles)
    assert match["speaker_id"] == "a"
    assert match["decision"] == decision
    assert match["margin"] == pytest.approx(similarity - runner_up)
    assert score_cluster([], profiles) is None


def test_complete_linkage_blocks_chaining_and_rejections():
    samples = [
        {"id": "c", "embedding": [0, 1]},
        {"id": "a", "embedding": [1, 0]},
        {"id": "b", "embedding": [1, 1]},
    ]
    assert [[r["id"] for r in group] for group in cluster_unknown_samples(samples, set())] == [["a", "b"], ["c"]]
    assert [[r["id"] for r in group] for group in cluster_unknown_samples(samples, {("b", "a")})] == [["a"], ["b", "c"]]
