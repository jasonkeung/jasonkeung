from __future__ import annotations

import pytest

from trading_research.stats import aggregate_event_clusters


def test_aggregate_event_clusters_normalizes_ids_and_uses_stable_sums() -> None:
    observations = [
        ("  event-a  ", 1e16),
        ("event-a", 1.0),
        (" event-a", -1e16),
        ("event-b", 0.25),
        (" event-b ", 0.75),
    ]

    assert aggregate_event_clusters(observations) == pytest.approx(
        {"event-a": 1.0, "event-b": 1.0}
    )
