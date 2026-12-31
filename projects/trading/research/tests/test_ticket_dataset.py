import gzip
import json
from datetime import UTC, datetime

import pytest

from trading_research.tickets.dataset import export, observations


def archive():
    meta = dict(event_uqid="example", captured_at="2025-01-01T01:00Z")
    start = "2025-01-03T00:00Z"
    level = dict(price="10", qty=3)
    tables = dict(
        tickets_events=[dict(crowdvolt_id="example", name="Show", date=start)],
        orderbook_snapshots=[dict(**meta, ticket_type="GA", bid=[], ask=[level], observed_until="2025-01-01T04:00Z")],
        crowdvolt_api_observations=[
            dict(
                **meta,
                endpoint="/api/book/get",
                payload=dict(buy=[], sell=[dict(**level, ticket_type="GA", extra="redacted")]),
            ),
            dict(event_uqid="example", captured_at="2025-01-01T05:00Z", endpoint="tickr:book-poll-failure", payload={}),
        ],
    )
    return dict(
        format="tickr-ticket-event-archive",
        schema_version=1,
        event_uqid="example",
        event_date=start,
        tables=tables,
        row_counts={k: len(v) for k, v in tables.items()},
    )


def test_confirmations_without_interpolation(tmp_path):
    source, dest = tmp_path / "test.gz", tmp_path / "data"
    with gzip.open(source, "wt") as file:
        json.dump(archive(), file)
    assert export([source], dest) == 3
    assert dest.stat().st_mode & 0o077 == 0
    assert "redacted" not in dest.read_text()
    a, b, c = map(json.loads, dest.read_text().splitlines())
    assert a["asks"] == b["asks"] and not c["asks"]
    assert [r["at"][11:13] for r in (a, b, c)] == ["01", "04", "05"]
    with pytest.raises(FileExistsError):
        export([source], dest)


def test_wrong_archive():
    data = archive()
    data["row_counts"]["crowdvolt_api_observations"] += 1
    with pytest.raises(ValueError):
        list(observations(data, datetime.now(UTC)))
