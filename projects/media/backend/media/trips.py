from collections import Counter, defaultdict
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from itertools import product
from math import cos, floor, radians, sin

from .geo import distance_km, valid_coordinates

HOME_RADIUS_KM = 50
HOME_CELL_KM = HOME_RADIUS_KM / 2
NEIGHBOR_CELLS = tuple(product(range(-2, 3), repeat=3))


def captured_time(asset):
    value = asset.get("captured_at")
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value)
        except ValueError:
            return None
    if not isinstance(value, datetime):
        return None
    try:
        return value.astimezone(UTC) if value.tzinfo else value.replace(tzinfo=UTC)
    except OverflowError:
        return None


def location_label(asset):
    value = (asset.get("metadata") or {}).get("location_label")
    return " ".join(value.split()) if isinstance(value, str) else ""


def _coordinates(asset):
    metadata = asset.get("metadata") or {}
    lat, lon = metadata.get("gps_lat"), metadata.get("gps_lon")
    return (lat, lon) if valid_coordinates(lat, lon) else None


def summarize_members(assets):
    dates = [time.date().isoformat() for asset in assets if (time := captured_time(asset))]
    locations = {}
    for asset in assets:
        if label := location_label(asset):
            locations.setdefault(label.casefold(), label)
    cover = next((
        asset for asset in assets
        if asset.get("thumbnail_key")
        or (asset.get("derivatives") or {}).get("thumbnail", {}).get("status") == "ready"
    ), assets[0] if assets else None)
    return {
        "start_date": min(dates, default=None),
        "end_date": max(dates, default=None),
        "locations": list(locations.values()),
        "cover_asset_id": str(cover["id"]) if cover else None,
        "item_count": len(assets),
    }


def _home_indices(located):
    parents = {index: index for index, _, _, _ in located}

    def root(index):
        while parents[index] != index:
            parents[index] = parents[parents[index]]
            index = parents[index]
        return index

    labels = {}
    coordinates = {}
    cells = defaultdict(list)
    for index, _, label, point in located:
        if label:
            parents[root(index)] = root(labels.setdefault(label, index))
        if point is None:
            continue
        if point in coordinates:
            parents[root(index)] = root(coordinates[point])
            continue
        coordinates[point] = index
        lat, lon = map(radians, point)
        x, y, z = (floor(axis * 6371.0088 / HOME_CELL_KM) for axis in (
            cos(lat) * cos(lon), cos(lat) * sin(lon), sin(lat)
        ))
        for dx, dy, dz in NEIGHBOR_CELLS:
            neighbors = cells.get((x + dx, y + dy, z + dz))
            if not neighbors or root(index) == root(coordinates[neighbors[0]]):
                continue
            if any(distance_km(*point, *other) <= HOME_RADIUS_KM for other in neighbors):
                parents[root(index)] = root(coordinates[neighbors[0]])
        cells[x, y, z].append(point)

    days = defaultdict(set)
    for index, time, _, _ in located:
        days[root(index)].add(time.date())
    ranked = sorted(days, key=lambda cluster: len(days[cluster]), reverse=True)
    if not ranked or len(days[ranked[0]]) < 5:
        return set()
    if len(ranked) > 1 and len(days[ranked[0]]) == len(days[ranked[1]]):
        return set()
    return {index for index in parents if root(index) == ranked[0]}


def _runs(located, home):
    run = []
    for index, time, _, _ in located:
        if run and (index in home or time - run[-1][1] > timedelta(hours=72)):
            yield run
            run = []
        if index not in home:
            run.append((index, time))
    if run:
        yield run


def _title(locations):
    if not locations:
        return "Trip"
    if len(locations) == 1:
        return locations[0]
    parts = [label.rpartition(", ") for label in locations]
    suffix_counts = Counter(country.casefold() for _, separator, country in parts if separator)
    places = [
        city if separator and suffix_counts[country.casefold()] > 1 else label
        for label, (city, separator, country) in zip(locations[:2], parts[:2])
    ]
    return " & ".join(places) if len(locations) == 2 else f"{places[0]}, {places[1]} & more"


def suggest_trips(assets, saved_trips):
    dated = sorted(
        ((time, str(asset["id"]), asset) for asset in assets if (time := captured_time(asset))),
        key=lambda item: item[:2],
    )
    located = []
    for index, (time, _, asset) in enumerate(dated):
        label, point = location_label(asset).casefold(), _coordinates(asset)
        if label or point is not None:
            located.append((index, time, label, point))

    saved_trips = list(saved_trips)
    saved_keys = {trip.get("suggestion_key") for trip in saved_trips}
    saved_members = [{str(asset_id) for asset_id in trip.get("asset_ids", ())} for trip in saved_trips]
    suggestions = []
    for run in _runs(located, _home_indices(located)):
        if run[0][1].date() == run[-1][1].date():
            continue
        indices = [run[0][0]]
        for (left, start), (right, end) in zip(run, run[1:]):
            indices.extend(
                index for index in range(left + 1, right)
                if dated[index][0] - start <= timedelta(hours=6)
                and end - dated[index][0] <= timedelta(hours=6)
            )
            indices.append(right)
        asset_ids = [dated[index][1] for index in indices]
        key = f"v1:{asset_ids[0]}"
        if len(asset_ids) < 3 or key in saved_keys or any(
            len(members.intersection(asset_ids)) * 5 >= len(asset_ids) * 4
            for members in saved_members
        ):
            continue
        summary = summarize_members([dated[index][2] for index in indices])
        suggestions.append({
            **summary,
            "key": key,
            "revision": sha256(",".join(asset_ids).encode()).hexdigest()[:16],
            "name": _title(summary["locations"])[:200],
            "asset_ids": asset_ids,
        })
    return suggestions
