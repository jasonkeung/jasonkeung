from datetime import UTC, datetime, timedelta
from hashlib import sha256
from uuid import UUID

from media.trips import suggest_trips
from tests import test_media_api
from tests.test_media_api import OTHER, OWNER, bearer, new_token

setup = test_media_api.setup


def asset(number, when, label=None, point=None, **extra):
    metadata = {}
    if label:
        metadata["location_label"] = label
    if point:
        metadata.update(zip(("gps_lat", "gps_lon"), point))
    return dict(id=str(UUID(int=number)), captured_at=when, metadata=metadata, **extra)


def test_dominant_home_excluded_multi_city_run_brackets_and_return():
    home = [asset(day, f"2026-01-{day:02d}T12:00Z", " HOME  " if day == 5 else None,
                  (40.7, -74) if day < 5 else None) for day in range(1, 6)]
    home[0]["metadata"]["location_label"] = "Home"
    away = [
        asset(6, "2026-01-06T14:00Z"),
        asset(7, "2026-01-06T19:00Z", "Tokyo, Japan"),
        asset(8, "2026-01-06T23:00Z"),
        asset(9, "2026-01-07T04:00Z", "Kyoto, Japan", thumbnail_key="cover"),
        asset(10, "2026-01-07T12:00Z"),
        asset(11, "2026-01-08T02:00Z", "Osaka, Japan"),
        asset(12, "2026-01-08T03:00Z", point=(40.8, -74)),
        asset(13, "2026-01-08T04:00Z", "Kyoto, Japan"),
        asset(14, "2026-01-08T05:00Z", "Tokyo, Japan"),
        asset(15, "invalid", "Tokyo, Japan"),
    ]
    assets = list(reversed(home + away))
    trip, = suggest_trips(assets, [])
    ids = [row["id"] for row in (away[1], away[2], away[3], away[5])]
    assert trip == {
        "key": f"v1:{ids[0]}", "revision": sha256(",".join(ids).encode()).hexdigest()[:16],
        "name": "Tokyo, Kyoto & more", "asset_ids": ids, "item_count": 4,
        "locations": ["Tokyo, Japan", "Kyoto, Japan", "Osaka, Japan"],
        "start_date": "2026-01-06", "end_date": "2026-01-08", "cover_asset_id": ids[2],
    }
    assert not suggest_trips(assets, [{"suggestion_key": trip["key"]}])
    assert suggest_trips(assets, [{"asset_ids": ids[:3]}, {"asset_ids": ids[3:]}]) == [trip]


def test_tied_home_falls_back_to_runs_and_single_trip_overlap_threshold():
    base = datetime(2026, 1, 1, tzinfo=UTC)
    first = [asset(day + 1, base + timedelta(days=day), "Tokyo, Japan") for day in range(5)]
    second = [asset(day + 11, base + timedelta(days=7, seconds=1, hours=day * 24), "Kyoto, Japan")
              for day in range(5)]
    first_trip, second_trip = suggest_trips(first + second, [])
    assert first_trip["name"] == "Tokyo, Japan"
    assert second_trip["name"] == "Kyoto, Japan"
    assert suggest_trips(first + second, [{"asset_ids": first_trip["asset_ids"][:4]}]) == [second_trip]
    assert len(suggest_trips(first + second, [{"asset_ids": first_trip["asset_ids"][:3]}])) == 2


def test_minimums_and_exact_gap_and_bracket_boundaries():
    rows = [
        asset(1, "2026-01-01T18:00Z", "Tokyo, Japan"),
        asset(2, "2026-01-02T00:00Z"),
        asset(3, "2026-01-02T06:00Z", "Kyoto, Japan"),
        asset(4, "2026-01-05T06:00Z", "Kyoto, Japan"),
    ]
    trip, = suggest_trips(rows, [])
    assert trip["name"] == "Tokyo & Kyoto"
    assert trip["item_count"] == 4
    assert not suggest_trips([rows[0], rows[2]], [])
    assert not suggest_trips([asset(i, f"2026-01-01T0{i}:00Z", "Tokyo") for i in range(1, 4)], [])


def seed(tables):
    rows = [
        asset(1, "2026-01-01T23:00-02:00", "Tokyo, Japan"),
        asset(2, "2026-01-03T02:00Z", "Kyoto, Japan"),
        asset(3, "2026-01-04T02:00Z", "Kyoto, Japan"),
    ]
    tables["media_assets"].extend(dict(row, owner_id=OWNER) for row in rows)
    tables["media_assets"].append(asset(100, "2026-01-03T00:00Z", "Private", owner_id=OTHER))
    tables["media_derivatives"].append(dict(
        owner_id=OWNER, asset_id=rows[1]["id"], kind="thumbnail", status="ready", storage_key="cover.jpg",
    ))
    return [row["id"] for row in rows]


def test_collection_crud_members_summary_and_permissions(setup):
    client, _, tables, store = setup
    one, two, three = seed(tables)
    store.presign_get.return_value = "https://example.test/cover.jpg"
    auth = bearer()
    read = bearer(new_token(client, "catalog:read")["token"])
    assert client.post("collections", headers=read, json={"name": "Blocked"}).status_code == 403
    assert client.post("collections", headers=auth, json={
        "name": "Private", "asset_ids": [one, str(UUID(int=100))],
    }).status_code == 404
    response = client.post("collections", headers=auth, json={
        "name": "  Favorites  ", "description": "First cuts", "asset_ids": [one, two, one],
    })
    assert response.status_code == 201
    collection = response.json()
    assert collection["name"] == "Favorites"
    assert collection["item_count"] == 2
    assert collection["start_date"] == "2026-01-02"
    assert collection["end_date"] == "2026-01-03"
    assert collection["locations"] == ["Tokyo, Japan", "Kyoto, Japan"]
    assert collection["cover_asset_id"] == two
    assert collection["cover_thumbnail_url"] == store.presign_get.return_value
    target = f"collections/{collection['id']}"
    listed = client.get(f"collections?kind=collection&asset_id={two}", headers=read).json()["collections"]
    assert listed[0]["cover_thumbnail_url"] is None
    assert listed[0]["contains_asset"] is True
    assert client.get("collections?kind=trip", headers=read).json()["collections"] == []
    detail = client.get(f"{target}?limit=1&offset=1", headers=read).json()
    assert [row["id"] for row in detail["assets"]] == [two]
    assert detail["assets"][0]["derivatives"]["thumbnail"] == {"status": "ready", "url": None}
    assert client.get(f"{target}?limit=1", headers=read).json()["next_offset"] == 1

    for invalid in ({}, {"name": None}, {"description": None}, {"name": " "}):
        assert client.patch(target, headers=auth, json=invalid).status_code == 422
    assert client.patch(target, headers=auth, json={"name": " New "}).json()["name"] == "New"
    assert client.put(f"{target}/items/{UUID(int=100)}", headers=auth).status_code == 404
    for method in (client.put, client.delete):
        assert method(f"{target}/items/{three}", headers=auth).status_code == 204
        timestamp = client.get(target, headers=read).json()["updated_at"]
        assert method(f"{target}/items/{three}", headers=auth).status_code == 204
        assert client.get(target, headers=read).json()["updated_at"] == timestamp
    assert client.delete(target, headers=auth).status_code == 204
    assert client.delete(target, headers=auth).status_code == 404
    assert client.get(target, headers=read).status_code == 404
    assert not tables["media_collection_items"]
    assert len(tables["media_assets"]) == 4


def test_suggestions_scope_revision_drift_and_idempotent_save(setup):
    client, _, tables, store = setup
    ids = seed(tables)
    store.presign_get.return_value = "https://example.test/cover.jpg"
    read = bearer(new_token(client, "catalog:read")["token"])
    list_path = "trips/suggestions"
    path = f"{list_path}/save"
    suggestion, = client.get(list_path, headers=read).json()["suggestions"]
    assert suggestion["asset_ids"] == ids
    assert suggestion["cover_thumbnail_url"] is None
    assert client.get(list_path, headers=bearer()).json()["suggestions"][0]["cover_thumbnail_url"] == store.presign_get.return_value
    body = {key: suggestion[key] for key in ("key", "revision")} | {"name": "Japan archive"}
    assert client.post(path, headers=read, json=body).status_code == 403
    tables["media_assets"].append(asset(4, "2026-01-04T04:00Z", "Kyoto, Japan", owner_id=OWNER))
    assert client.post(path, headers=bearer(), json=body).status_code == 409
    updated, = client.get(list_path, headers=read).json()["suggestions"]
    response = client.post(path, headers=bearer(), json={**body, "revision": updated["revision"]})
    assert response.status_code == 201
    assert response.json()["name"] == "Japan archive"
    assert response.json()["item_count"] == 4
    repeat = client.post(path, headers=bearer(), json=body)
    assert repeat.status_code == 200 and repeat.json() == response.json()
    assert client.get(list_path, headers=read).json()["suggestions"] == []
