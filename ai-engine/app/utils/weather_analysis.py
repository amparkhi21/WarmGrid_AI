"""Pure UTC forecast calculations; incomplete metrics stay null, never zero-filled."""

from datetime import UTC, datetime, timedelta
from statistics import fmean

from app.core.config import Settings
from app.core.weather_errors import WeatherError
from app.schemas.weather import (
    ForecastCoverage,
    ForecastHours,
    MetricCoverage,
    WeatherData,
    WeatherSource,
)
from app.services.weather_cache import CacheEntry
from app.utils.clock import Clock

METRIC_NAMES = {
    "temperature_2m": "temperature",
    "apparent_temperature": "apparentTemperature",
    "wind_speed_10m": "windSpeed",
    "relative_humidity_2m": "humidity",
    "precipitation": "precipitation",
    "precipitation_probability": "precipitationProbability",
    "snowfall": "snowfall",
}


def forecast_window(now: datetime, hours: ForecastHours) -> tuple[datetime, datetime]:
    now = now.astimezone(UTC)
    start = now.replace(minute=0, second=0, microsecond=0)
    if start < now:
        start += timedelta(hours=1)
    return start, start + timedelta(hours=hours)


def analyze_weather(
    entry: CacheEntry,
    latitude: float,
    longitude: float,
    hours: ForecastHours | None,
    settings: Settings,
    clock: Clock,
) -> WeatherData:
    snapshot = entry.snapshot
    current = snapshot.current
    now = clock.now().astimezone(UTC)
    observed = datetime.fromtimestamp(current.time, UTC)
    observation_age = (now - observed).total_seconds()
    if observation_age < -300 or observation_age > settings.weather_max_stale_seconds:
        raise WeatherError("INSUFFICIENT_FORECAST_DATA")
    current_names = {
        "temperature_2m": "currentTemperature",
        "apparent_temperature": "apparentTemperature",
        "relative_humidity_2m": "humidity",
        "wind_speed_10m": "currentWindSpeed",
        "precipitation": "currentPrecipitation",
        "weather_code": "weatherCode",
    }
    missing_current = [
        public for field, public in current_names.items() if getattr(current, field) is None
    ]
    if len(missing_current) == len(current_names):
        raise WeatherError("INSUFFICIENT_FORECAST_DATA")
    ttl = (
        settings.weather_current_cache_ttl if hours is None else settings.weather_forecast_cache_ttl
    )
    age = max(0.0, clock.monotonic() - entry.inserted_at)
    current_fetched = (entry.current_fetched_at or entry.fetched_at).astimezone(UTC)
    current_inserted = (
        entry.current_inserted_at if entry.current_inserted_at is not None else entry.inserted_at
    )
    current_age = max(0.0, clock.monotonic() - current_inserted)
    expires = min(
        entry.fetched_at.astimezone(UTC) + timedelta(seconds=ttl),
        current_fetched + timedelta(seconds=settings.weather_current_cache_ttl),
        observed + timedelta(seconds=settings.weather_observation_max_age_seconds),
    )
    result = WeatherData(
        latitude=latitude,
        longitude=longitude,
        current_temperature=current.temperature_2m,
        apparent_temperature=current.apparent_temperature,
        humidity=current.relative_humidity_2m,
        current_wind_speed=current.wind_speed_10m,
        current_precipitation=current.precipitation,
        weather_code=current.weather_code,
        observed_at=observed,
        analyzed_at=now,
        fetched_at=entry.fetched_at.astimezone(UTC),
        expires_at=expires,
        cache_age_seconds=age,
        observation_age_seconds=max(0.0, observation_age),
        current_missing_values=missing_current,
        is_stale=(
            age >= ttl
            or current_age >= settings.weather_current_cache_ttl
            or observation_age >= settings.weather_observation_max_age_seconds
            or now >= expires
            or entry.refresh_error is not None
        ),
        source="SYNTHETIC_FIXTURE" if entry.is_synthetic else "OPEN_METEO",
        is_synthetic=entry.is_synthetic,
        source_metadata=WeatherSource(
            provider_latitude=snapshot.latitude,
            provider_longitude=snapshot.longitude,
            current_interval_seconds=current.interval,
        ),
    )
    if hours is None:
        return result
    hourly = snapshot.hourly
    if hourly is None:
        raise WeatherError("INSUFFICIENT_FORECAST_DATA")
    start, end = forecast_window(now, hours)
    instant_times = [int((start + timedelta(hours=i)).timestamp()) for i in range(hours)]
    interval_times = [int((start + timedelta(hours=i + 1)).timestamp()) for i in range(hours)]
    indices = {timestamp: index for index, timestamp in enumerate(hourly.time)}
    metrics: dict[str, MetricCoverage] = {}

    def values(field: str, times: list[int]) -> list[float] | None:
        source: list[float | None] = getattr(hourly, field)
        found = [source[indices[t]] for t in times if t in indices]
        valid = [v for v in found if v is not None]
        count = len(valid)
        metrics[field] = MetricCoverage(
            expected_count=hours,
            available_count=count,
            missing_count=hours - count,
            complete=count == hours,
        )
        return valid if count == hours else None

    temperatures = values("temperature_2m", instant_times)
    if metrics["temperature_2m"].available_count == 0:
        raise WeatherError("INSUFFICIENT_FORECAST_DATA")
    apparent = values("apparent_temperature", instant_times)
    winds = values("wind_speed_10m", instant_times)
    humidity = values("relative_humidity_2m", instant_times)
    precipitation = values("precipitation", interval_times)
    probability = values("precipitation_probability", interval_times)
    snowfall = values("snowfall", interval_times)
    result.forecast_hours = hours
    result.window_start, result.window_end = start, end
    if temperatures is not None:
        result.minimum_temperature = min(temperatures)
        result.maximum_temperature = max(temperatures)
        result.average_temperature = fmean(temperatures)
        result.coldest_timestamp = datetime.fromtimestamp(
            instant_times[temperatures.index(min(temperatures))],
            UTC,
        )
        if current.temperature_2m is not None:
            result.temperature_drop = max(0.0, current.temperature_2m - min(temperatures))
    result.minimum_apparent_temperature = min(apparent) if apparent is not None else None
    result.maximum_wind_speed = max(winds) if winds is not None else None
    result.average_humidity = fmean(humidity) if humidity is not None else None
    result.total_precipitation = sum(precipitation) if precipitation is not None else None
    result.maximum_precipitation_probability = max(probability) if probability is not None else None
    result.total_snowfall = sum(snowfall) if snowfall is not None else None
    result.coverage = ForecastCoverage(
        expected_hours=hours,
        present_hours=sum(t in indices for t in instant_times),
        missing_timestamps=[
            datetime.fromtimestamp(t, UTC) for t in instant_times if t not in indices
        ],
        metrics={METRIC_NAMES[name]: value for name, value in metrics.items()},
        complete=all(item.complete for item in metrics.values()),
    )
    return result
