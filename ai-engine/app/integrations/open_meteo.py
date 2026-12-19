"""Fixed-provider HTTP transport, strict decoding and bounded transient retries."""

import asyncio
import math
import random
from collections.abc import Awaitable, Callable
from datetime import UTC
from email.utils import parsedate_to_datetime

import httpx
from pydantic import ValidationError

from app.core.config import Settings
from app.core.weather_errors import WeatherError
from app.schemas.weather import ForecastHours, ProviderWeather
from app.utils.clock import Clock, SystemClock

FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
CURRENT_VARIABLES = (
    "temperature_2m",
    "apparent_temperature",
    "relative_humidity_2m",
    "wind_speed_10m",
    "precipitation",
    "weather_code",
)
HOURLY_VARIABLES = (
    "temperature_2m",
    "apparent_temperature",
    "relative_humidity_2m",
    "wind_speed_10m",
    "precipitation",
    "precipitation_probability",
    "snowfall",
)
MEASUREMENT_OPTIONS = "celsius|kmh|mm|snowfall_cm|UTC|unixtime|v1"
EXPECTED_UNITS = {
    "time": "unixtime",
    "temperature_2m": "°C",
    "apparent_temperature": "°C",
    "relative_humidity_2m": "%",
    "wind_speed_10m": "km/h",
    "precipitation": "mm",
    "weather_code": "wmo code",
    "precipitation_probability": "%",
    "snowfall": "cm",
}


class OpenMeteoClient:
    def __init__(
        self,
        client: httpx.AsyncClient,
        settings: Settings,
        *,
        clock: Clock | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        jitter: Callable[[], float] = random.random,
        synthetic_fixture: bool = False,
    ) -> None:
        self.client = client
        self.settings = settings
        self.clock = clock or SystemClock()
        self.sleep = sleep
        self.jitter = jitter
        self.is_synthetic = synthetic_fixture
        self.retry_not_before = 0.0

    async def fetch(
        self,
        latitude: float,
        longitude: float,
        hours: ForecastHours | None,
    ) -> ProviderWeather:
        if self.clock.monotonic() < self.retry_not_before:
            raise WeatherError("WEATHER_RATE_LIMITED")
        params: dict[str, str | int | float] = {
            "latitude": latitude,
            "longitude": longitude,
            "current": ",".join(CURRENT_VARIABLES),
            "temperature_unit": "celsius",
            "wind_speed_unit": "kmh",
            "precipitation_unit": "mm",
            "timezone": "UTC",
            "timeformat": "unixtime",
        }
        if hours is not None:
            params["hourly"] = ",".join(HOURLY_VARIABLES)
            # Extra points cover the next whole hour, the end-interval and stale reuse.
            params["forecast_hours"] = (
                hours + math.ceil(self.settings.weather_max_stale_seconds / 3600) + 2
            )
        try:
            async with asyncio.timeout(self.settings.weather_timeout_seconds):
                return await self._attempts(params, hours)
        except TimeoutError:
            raise WeatherError("WEATHER_TIMEOUT") from None

    async def _attempts(
        self,
        params: dict[str, str | int | float],
        hours: ForecastHours | None,
    ) -> ProviderWeather:
        deadline = self.clock.monotonic() + self.settings.weather_timeout_seconds
        for attempt in range(self.settings.weather_max_retries + 1):
            if self.clock.monotonic() < self.retry_not_before:
                raise WeatherError("WEATHER_RATE_LIMITED")
            retry_after: str | None = None
            try:
                remaining = deadline - self.clock.monotonic()
                if remaining <= 0:
                    raise WeatherError("WEATHER_TIMEOUT")
                response = await self.client.get(
                    FORECAST_URL,
                    params=params,
                    timeout=remaining,
                    follow_redirects=False,
                )
                if response.status_code == 200:
                    return self._decode(response, hours)
                error = WeatherError(
                    "WEATHER_RATE_LIMITED"
                    if response.status_code == 429
                    else "WEATHER_PROVIDER_UNAVAILABLE"
                )
                if response.status_code not in {408, 425, 429, 500, 502, 503, 504}:
                    raise error
                retry_after = response.headers.get("retry-after")
                if response.status_code == 429:
                    self.retry_not_before = max(
                        self.retry_not_before,
                        self.clock.monotonic() + self._retry_after(retry_after),
                    )
            except httpx.TimeoutException:
                error = WeatherError("WEATHER_TIMEOUT")
            except httpx.RequestError:
                error = WeatherError("WEATHER_PROVIDER_UNAVAILABLE")
            if attempt == self.settings.weather_max_retries:
                raise error
            delay = min(2.0, 0.25 * 2**attempt * (0.5 + self.jitter()))
            delay = max(delay, self._retry_after(retry_after))
            if delay >= deadline - self.clock.monotonic():
                # Never retry before the provider's requested time or outside our budget.
                raise error
            await self.sleep(delay)
        raise AssertionError("Retry loop must return or raise")  # pragma: no cover

    def _retry_after(self, value: str | None) -> float:
        if value is None:
            return 0
        try:
            seconds = float(value)
            if math.isfinite(seconds):
                return max(0, seconds)
        except ValueError:
            pass
        try:
            parsed = parsedate_to_datetime(value)
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=UTC)
            return max(0, (parsed - self.clock.now()).total_seconds())
        except (ValueError, TypeError, OverflowError):
            return 0

    @staticmethod
    def _decode(response: httpx.Response, hours: ForecastHours | None) -> ProviderWeather:
        try:
            if len(response.content) > 1_000_000:
                raise ValueError("Oversized response")
            data = ProviderWeather.model_validate(response.json())
            for variable in ("time", *CURRENT_VARIABLES):
                if data.current_units.get(variable) != EXPECTED_UNITS[variable]:
                    raise ValueError("Unexpected current measurement unit")
            if data.current_units.get("interval") not in {"seconds", "s"}:
                raise ValueError("Unexpected current interval unit")
            if hours is not None:
                if data.hourly is None or data.hourly_units is None:
                    raise ValueError("Missing hourly data")
                for variable in ("time", *HOURLY_VARIABLES):
                    if data.hourly_units.get(variable) != EXPECTED_UNITS[variable]:
                        raise ValueError("Unexpected hourly measurement unit")
            return data
        except (ValueError, ValidationError):
            raise WeatherError("INVALID_WEATHER_RESPONSE") from None
