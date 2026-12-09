import argparse
import csv
import gzip
import json
import os
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock, local

from backend.media.geo import distance_km, valid_coordinates

DATA = Path(__file__).resolve().parents[1] / "data"
TOKYO_NAMES = frozenset("""
tokyo tokyo-to shinjuku shibuya minato chiyoda chuo taito shinagawa meguro
setagaya toshima bunkyo nakano suginami ota sumida koto arakawa itabashi
nerima adachi katsushika edogawa kita ginza honcho
""".split())
_cache = None
_lock = Lock()
_local = local()


def build_sqlite_db(tsv_gz_path, countries_json_path, db_path):
    destination = Path(db_path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=destination.parent) as temp:
        staging = Path(temp) / destination.name
        with closing(sqlite3.connect(staging)) as db, db:
            db.executescript("""
                CREATE TABLE cities (
                    geonameid INTEGER PRIMARY KEY, name TEXT, country TEXT,
                    admin1 TEXT, lat REAL, lon REAL, pop INTEGER
                );
                CREATE INDEX cities_lat_idx ON cities(lat);
                CREATE TABLE countries (code TEXT PRIMARY KEY, name TEXT);
            """)
            with gzip.open(tsv_gz_path, "rt", encoding="utf-8", newline="") as source:
                db.executemany("INSERT INTO cities VALUES (?, ?, ?, ?, ?, ?, ?)", csv.reader(source, delimiter="\t", quoting=csv.QUOTE_NONE))
            countries = json.loads(Path(countries_json_path).read_text(encoding="utf-8"))
            db.executemany("INSERT INTO countries VALUES (?, ?)", countries.items())
        staging.chmod(0o444)
        staging.replace(destination)


def _build(path):
    build_sqlite_db(DATA / "geonames_cities15000.tsv.gz", DATA / "geonames_countries.json", path)


def _db_path():
    global _cache
    configured = os.getenv("MEDIA_GEOCODER_DB_PATH")
    if configured and Path(configured).is_file():
        return Path(configured)
    with _lock:
        if _cache is None:
            cache = TemporaryDirectory(prefix="media-geocoder-")
            _build(Path(cache.name) / "geonames.sqlite")
            _cache = cache
        return Path(_cache.name) / "geonames.sqlite"


def _connection():
    path = _db_path().resolve()
    if getattr(_local, "path", None) != path:
        if getattr(_local, "db", None) is not None:
            _local.db.close()
        _local.db = sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True)
        _local.db.execute("PRAGMA cache_size = -1024")
        _local.path = path
    return _local.db


def _label(name, country, admin1, country_name):
    if country in ("HK", "MO", "SG"):
        return {"HK": "Hong Kong", "MO": "Macao", "SG": "Singapore"}[country]
    ward = name.casefold().translate(str.maketrans("ōū", "ou"))
    if country == "JP" and admin1 == "40" and ward.removesuffix("-ku").removesuffix(" city") in TOKYO_NAMES:
        return "Tokyo, Japan"
    if country == "US" and admin1:
        return f"{name}, {admin1}"
    if not country_name or name.casefold() == country_name.casefold():
        return name
    return f"{name}, {country_name}"


def reverse_geocode(lat: float, lon: float) -> dict | None:
    if not valid_coordinates(lat, lon):
        return None
    rows = _connection().execute("""
        SELECT c.geonameid, c.name, c.country, c.admin1, c.lat, c.lon, countries.name
        FROM cities c LEFT JOIN countries ON countries.code = c.country
        WHERE c.lat BETWEEN ? AND ?
    """, (lat - 0.5, lat + 0.5))
    best = None
    for geonameid, name, country, admin1, city_lat, city_lon, country_name in rows:
        rank = (distance_km(lat, lon, city_lat, city_lon), geonameid)
        if rank[0] <= 50.0 and (best is None or rank < best[0]):
            best = (rank, name, country, admin1, country_name)
    if best is None:
        return None
    rank, *label_parts = best
    return {"location_label": _label(*label_parts), "geonames_id": rank[1]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--build", required=True, type=Path)
    _build(parser.parse_args().build)
