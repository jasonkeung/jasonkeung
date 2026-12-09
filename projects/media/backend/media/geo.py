from math import asin, cos, isfinite, radians, sin, sqrt


def valid_coordinates(lat, lon):
    return (
        isinstance(lat, (int, float)) and not isinstance(lat, bool)
        and isinstance(lon, (int, float)) and not isinstance(lon, bool)
        and -90 <= lat <= 90 and -180 <= lon <= 180
        and isfinite(lat) and isfinite(lon)
    )


def distance_km(lat, lon, other_lat, other_lon):
    a = sin(radians(other_lat - lat) / 2) ** 2
    a += cos(radians(lat)) * cos(radians(other_lat)) * sin(radians(other_lon - lon) / 2) ** 2
    return 6371.0088 * 2 * asin(sqrt(min(1.0, a)))
