import gzip
from contextlib import nullcontext
from datetime import date
from pathlib import Path
from unittest.mock import Mock, patch
from uuid import UUID

import pytest

from worker.jobs import geocode, metadata
from worker.queue import Job, MediaQueue


@pytest.mark.parametrize(("lat", "lon", "label"), [
    (22.3193, 114.1694, "Hong Kong"),
    (22.2819, 114.1588, "Hong Kong"),
    (35.6812, 139.7671, "Tokyo, Japan"),
    (35.6938, 139.7034, "Tokyo, Japan"),
    (37.7749, -122.4194, "San Francisco, CA"),
])
def test_real_locations(lat, lon, label):
    result = geocode.reverse_geocode(lat, lon)
    assert result["location_label"] == label
    assert result["geonames_id"] > 0


@pytest.mark.parametrize(("lat", "lon"), [(0, 0), (91, 0), (0, 181), (float("nan"), 0), (True, 0)])
def test_ocean_or_invalid_coordinates(lat, lon):
    assert geocode.reverse_geocode(lat, lon) is None


def test_antimeridian_and_quoted_name_import(tmp_path, monkeypatch):
    cities = tmp_path / "cities.tsv.gz"
    with gzip.open(cities, "wt", encoding="utf-8") as file:
        file.write('1\t"Dateline\tFJ\t\t-16\t179.9\t20000\n')
    countries = tmp_path / "countries.json"
    countries.write_text('{"FJ": "Fiji"}')
    db = tmp_path / "nested" / "geonames.sqlite"
    geocode.build_sqlite_db(cities, countries, db)
    monkeypatch.setenv("MEDIA_GEOCODER_DB_PATH", str(db))
    assert geocode.reverse_geocode(-16, -179.95) == {"geonames_id": 1, "location_label": '"Dateline, Fiji'}
    assert geocode.reverse_geocode(-16, -179) is None


def test_extract_metadata_returns_only_extracted_keys(monkeypatch):
    gps = {"gps_lat": 35.6812, "gps_lon": 139.7671}
    monkeypatch.setattr(metadata, "image_metadata", lambda *_: (gps.copy(), "2026-01-03T02:00:00Z"))
    result = metadata.extract_metadata(Path("ignored.jpg"), {
        "filename": "image.jpg", "media_type": "image", "metadata": {"manual": "preserve"},
    })
    assert result == {
        "metadata": {**gps, **geocode.reverse_geocode(*gps.values())},
        "captured_at": "2026-01-03T02:00:00Z",
    }


def test_queue_merges_metadata():
    conn = Mock(spec=["execute"])
    job = Job("job", "owner", UUID(int=1), "extract_metadata", 1, 3, "worker", "2026-01-01")
    MediaQueue(conn).update_asset(job, {"metadata": {"location_label": "Tokyo, Japan"}})
    query, params = conn.execute.call_args.args
    assert "metadata = coalesce(metadata, '{}'::jsonb) || %s::jsonb" in query.as_string()
    assert params[0].obj == {"location_label": "Tokyo, Japan"}
    assert params[1:] == [str(job.asset_id), job.owner_id]


def test_backfill_updates_and_enqueues_both_notes():
    owner, asset, anchor = UUID(int=1), UUID(int=2), UUID(int=3)
    day = date(2026, 1, 2)
    conn = Mock(spec=["execute", "transaction"])
    conn.transaction.side_effect = nullcontext
    batch = Mock()
    batch.fetchall.return_value = [{"id": asset, "lat": "22.2819", "lon": "114.1588"}]
    changed = Mock()
    changed.fetchone.return_value = {"day": day}
    empty = Mock()
    empty.fetchall.return_value = []
    conn.execute.side_effect = [batch, changed, empty]

    with patch("worker.queue.request_note_job") as enqueue, patch(
        "worker.queue.day_asset_anchor", return_value={"id": anchor},
    ) as find_anchor:
        assert MediaQueue(conn).geocode_existing_assets(owner) == {"scanned": 1, "updated": 1}
    query, params = conn.execute.call_args_list[1].args
    assert "metadata = metadata || %s::jsonb" in query
    assert params[0].obj == geocode.reverse_geocode(22.2819, 114.1588)
    assert params[1:] == (owner, asset, "22.2819", "114.1588")
    find_anchor.assert_called_once_with(conn, owner, day)
    assert [call.args for call in enqueue.call_args_list] == [
        (conn, owner, asset, "synthesize_clip"),
        (conn, owner, anchor, "refresh_day_note", {"day_date": "2026-01-02"}),
    ]
