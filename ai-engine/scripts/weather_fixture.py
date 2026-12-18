"""SYNTHETIC TEST FIXTURE ONLY. Never a substitute for live provider data."""

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any

FIXTURE_TIME = datetime(2026, 12, 18, 10, 30, tzinfo=UTC)


class SyntheticClock:
    def __init__(self, start: datetime = FIXTURE_TIME) -> None:
        self.start = start
        self.elapsed = 0.0
        self.sleeps: list[float] = []

    def now(self) -> datetime:
        return self.start + timedelta(seconds=self.elapsed)

    def monotonic(self) -> float:
        return self.elapsed

    def advance(self, seconds: float) -> None:
        self.elapsed += seconds

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.advance(seconds)
        await asyncio.sleep(0)


def synthetic_payload(now: datetime = FIXTURE_TIME) -> dict[str, Any]:
    start = now.astimezone(UTC).replace(minute=0, second=0, microsecond=0) - timedelta(hours=2)
    timestamps = [int((start + timedelta(hours=i)).timestamp()) for i in range(96)]
    return {
        "_fixtureNotice": "SYNTHETIC TEST FIXTURE; NOT LIVE WEATHER",
        "latitude": 28.625,
        "longitude": 77.25,
        "utc_offset_seconds": 0,
        "timezone": "GMT",
        "current_units": {
            "time": "unixtime",
            "interval": "seconds",
            "temperature_2m": "°C",
            "apparent_temperature": "°C",
            "relative_humidity_2m": "%",
            "wind_speed_10m": "km/h",
            "precipitation": "mm",
            "weather_code": "wmo code",
        },
        "current": {
            "time": int(now.timestamp()),
            "interval": 900,
            "temperature_2m": 10.0,
            "apparent_temperature": 8.0,
            "relative_humidity_2m": 70.0,
            "wind_speed_10m": 5.0,
            "precipitation": 0.0,
            "weather_code": 3,
        },
        "hourly_units": {
            "time": "unixtime",
            "temperature_2m": "°C",
            "apparent_temperature": "°C",
            "relative_humidity_2m": "%",
            "wind_speed_10m": "km/h",
            "precipitation": "mm",
            "precipitation_probability": "%",
            "snowfall": "cm",
        },
        "hourly": {
            "time": timestamps,
            "temperature_2m": [2.0] * 96,
            "apparent_temperature": [-1.0] * 96,
            "relative_humidity_2m": [70.0] * 96,
            "wind_speed_10m": [5.0] * 96,
            "precipitation": [0.5] * 96,
            "precipitation_probability": [25.0] * 96,
            "snowfall": [0.1] * 96,
        },
    }
