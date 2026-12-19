"""Approximate great-circle distances; never driving distances or travel times."""

import math

EARTH_RADIUS_KM = 6371.0


def haversine_km(
    lat1: float | None, lng1: float | None, lat2: float | None, lng2: float | None
) -> float:
    values = (lat1, lng1, lat2, lng2)
    if any(
        value is None or isinstance(value, bool) or not math.isfinite(value) for value in values
    ):
        raise ValueError("Coordinates must be available finite numbers")
    assert lat1 is not None and lng1 is not None and lat2 is not None and lng2 is not None
    if not (
        -90 <= lat1 <= 90 and -90 <= lat2 <= 90 and -180 <= lng1 <= 180 and -180 <= lng2 <= 180
    ):
        raise ValueError("Coordinates outside geographic bounds")
    a1, a2 = math.radians(lat1), math.radians(lat2)
    angle_lat, angle_lng = math.radians(lat2 - lat1), math.radians(lng2 - lng1)
    value = (
        math.sin(angle_lat / 2) ** 2 + math.cos(a1) * math.cos(a2) * math.sin(angle_lng / 2) ** 2
    )
    return 2 * EARTH_RADIUS_KM * math.asin(math.sqrt(max(0.0, min(1.0, value))))


def proximity_score(distance: float, scale: float) -> float:
    if not math.isfinite(distance) or not math.isfinite(scale) or distance < 0 or scale <= 0:
        raise ValueError("Invalid distance normalization")
    return max(0.0, min(100.0, 100 * (1 - distance / scale)))
