import math
import re
from datetime import UTC, datetime
from pathlib import Path

from PIL.ExifTags import GPS, IFD, Base

from .geocode import reverse_geocode
from .images import open_image
from .source import display_dimensions, probe, video_stream


def coordinates(latitude: float, longitude: float) -> dict:
    if -90 <= latitude <= 90 and -180 <= longitude <= 180:
        return {"gps_lat": latitude, "gps_lon": longitude}
    return {}


def iso6709(value: str) -> dict:
    match = re.fullmatch(
        r"([+-]\d{2}(?:\.\d+)?)([+-]\d{3}(?:\.\d+)?)(?:[+-]\d+(?:\.\d+)?)?/?", value
    )
    return coordinates(*map(float, match.groups())) if match else {}


def exif_coordinates(exif) -> dict:
    gps = exif.get_ifd(IFD.GPSInfo)

    def read_dms(value):
        degrees, minutes, seconds = map(float, value)
        if not (degrees >= 0 and 0 <= minutes < 60 and 0 <= seconds < 60):
            raise ValueError("Invalid coordinates")
        return degrees + minutes / 60 + seconds / 3600

    try:
        lat_ref, lon_ref = gps[GPS.GPSLatitudeRef], gps[GPS.GPSLongitudeRef]
        if lat_ref not in ("N", "S") or lon_ref not in ("E", "W"):
            return {}
        return coordinates(
            read_dms(gps[GPS.GPSLatitude]) * (-1 if lat_ref == "S" else 1),
            read_dms(gps[GPS.GPSLongitude]) * (-1 if lon_ref == "W" else 1),
        )
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        return {}


def captured_iso(value: str) -> str | None:
    try:
        timestamp = datetime.fromisoformat(value)
        if timestamp.tzinfo is not None:
            return timestamp.astimezone(UTC).isoformat()
    except (ValueError, OverflowError):
        pass
    return None


def image_metadata(source: Path, filename: str) -> tuple[dict, str | None]:
    with open_image(source, filename, decode=False) as (exif, (width, height)):
        if exif.get(Base.Orientation) in (5, 6, 7, 8):
            width, height = height, width
        details = {"width": width, "height": height, **exif_coordinates(exif)}
        timestamp = exif.get_ifd(IFD.Exif)
        value = timestamp.get(Base.DateTimeOriginal) or exif.get(Base.DateTimeOriginal)
        offset = timestamp.get(Base.OffsetTimeOriginal) or exif.get(
            Base.OffsetTimeOriginal
        )
        captured = None
        if isinstance(value, str) and isinstance(offset, str):
            captured = captured_iso(
                value.replace(":", "-", 2).replace(" ", "T", 1) + offset
            )
        return details, captured


def extract_metadata(source: Path, asset: dict) -> dict:
    if asset["media_type"] == "image":
        details, captured = image_metadata(source, asset["filename"])
    else:
        info = probe(source)
        details = {}
        if asset["media_type"] == "video":
            width, height = display_dimensions(video_stream(info))
            details.update(width=width, height=height)
        container = info.get("format", {})
        for stream in [container, *info.get("streams", [])]:
            try:
                duration = float(stream.get("duration", "nan"))
            except (TypeError, ValueError):
                continue
            if math.isfinite(duration) and duration >= 0:
                details["duration_sec"] = duration
                break
        tags = {
            key.lower(): value
            for section in [*info.get("streams", []), container]
            for key, value in section.get("tags", {}).items()
        }
        captured = captured_iso(
            tags.get("com.apple.quicktime.creationdate", "")
        ) or captured_iso(tags.get("creation_time", ""))
        for key in ("com.apple.quicktime.location.iso6709", "location", "location-eng"):
            gps = iso6709(tags.get(key, ""))
            if gps:
                details.update(gps)
                break
    if "gps_lat" in details and "gps_lon" in details and not (asset.get("metadata") or {}).get("location_label"):
        location = reverse_geocode(details["gps_lat"], details["gps_lon"])
        if location:
            details.update(location)
    values = {"metadata": details}
    if captured and not asset.get("captured_at"):
        values["captured_at"] = captured
    return values
