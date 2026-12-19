"""Cached weather orchestration with cancellation-safe shared refresh tasks."""

import asyncio
from dataclasses import replace

from app.core.config import Settings
from app.core.weather_errors import WeatherError
from app.integrations.open_meteo import MEASUREMENT_OPTIONS, OpenMeteoClient
from app.schemas.weather import (
    ForecastHours,
    WeatherBatchData,
    WeatherBatchInput,
    WeatherBatchItem,
    WeatherData,
    WeatherItemError,
    WeatherLocation,
)
from app.services.weather_cache import CacheEntry, CacheKey, WeatherCache
from app.utils.clock import Clock, SystemClock
from app.utils.weather_analysis import analyze_weather


class WeatherService:
    def __init__(
        self,
        settings: Settings,
        provider: OpenMeteoClient | None,
        *,
        clock: Clock | None = None,
    ) -> None:
        self.settings = settings
        self.provider = provider
        self.clock = clock or SystemClock()
        self.cache = WeatherCache(
            self.clock,
            settings.weather_max_cache_entries,
            settings.weather_max_stale_seconds,
        )
        self.inflight: dict[
            CacheKey, asyncio.Task[tuple[CacheEntry, bool, WeatherError | None]]
        ] = {}
        self.semaphore = asyncio.Semaphore(settings.weather_batch_concurrency)
        self.last_success_at: float | None = None
        self.last_attempt_failed = False

    @property
    def provider_status(self) -> str:
        if not self.settings.weather_enabled:
            return "disabled"
        if self.last_attempt_failed:
            return "unavailable"
        if self.last_success_at is None or (
            self.clock.monotonic() - self.last_success_at > self.settings.weather_current_cache_ttl
        ):
            return "unchecked"
        return "synthetic" if self.provider and self.provider.is_synthetic else "available"

    def require_enabled(self) -> None:
        if not self.settings.weather_enabled:
            raise WeatherError("WEATHER_DISABLED")

    async def get(
        self,
        latitude: float,
        longitude: float,
        hours: ForecastHours | None = None,
    ) -> WeatherData:
        self.require_enabled()
        key: CacheKey = (
            "current" if hours is None else "forecast",
            latitude,
            longitude,
            hours or 0,
            MEASUREMENT_OPTIONS,
        )
        cached = self.cache.get(key)
        if cached:
            try:
                result = analyze_weather(
                    cached, latitude, longitude, hours, self.settings, self.clock
                )
                # Forecast validity alone cannot establish current observation freshness.
                attempted = cached.refresh_attempted_at
                cooling_down = attempted is not None and (
                    self.clock.monotonic() - attempted
                    < self.settings.weather_refresh_min_interval_seconds
                )
                if not result.is_stale or cooling_down:
                    result.is_cached = True
                    result.fallback_reason = cached.refresh_error
                    return result
            except WeatherError:
                # A previously valid forecast can cease to cover a later window.
                pass
        task = self.inflight.get(key)
        joined = task is not None
        if task is None:
            if len(self.inflight) >= self.settings.weather_max_cache_entries:
                raise WeatherError("WEATHER_PROVIDER_UNAVAILABLE")
            task = asyncio.create_task(self._refresh(key, latitude, longitude, hours, cached))
            self.inflight[key] = task
            task.add_done_callback(lambda completed: self._completed(key, completed))
        entry, fallback, error = await asyncio.shield(task)
        result = analyze_weather(entry, latitude, longitude, hours, self.settings, self.clock)
        result.is_cached = joined or fallback or entry.current_fetched_at is not None
        if fallback:
            result.is_stale = True
            result.fallback_reason = error.code if error is not None else None
        return result

    def _completed(
        self,
        key: CacheKey,
        task: asyncio.Task[tuple[CacheEntry, bool, WeatherError | None]],
    ) -> None:
        self.inflight.pop(key, None)
        if not task.cancelled():
            task.exception()  # Retrieve exceptions even when every waiting caller disconnected.

    async def _refresh(
        self,
        key: CacheKey,
        latitude: float,
        longitude: float,
        hours: ForecastHours | None,
        cached: CacheEntry | None,
    ) -> tuple[CacheEntry, bool, WeatherError | None]:
        try:
            try:
                # Queueing, retries, backoff and network calls share one request deadline.
                async with asyncio.timeout(self.settings.weather_timeout_seconds), self.semaphore:
                    if self.provider is None:
                        raise WeatherError("WEATHER_PROVIDER_UNAVAILABLE")
                    # Keep still-valid hourly data and refresh only the current observation.
                    reuse_forecast = False
                    if (
                        cached
                        and hours is not None
                        and (
                            self.clock.monotonic() - cached.inserted_at
                            < self.settings.weather_forecast_cache_ttl
                        )
                    ):
                        try:
                            analyze_weather(
                                cached, latitude, longitude, hours, self.settings, self.clock
                            )
                            reuse_forecast = True
                        except WeatherError:
                            pass
                    snapshot = await self.provider.fetch(
                        latitude, longitude, None if reuse_forecast else hours
                    )
                    entry = CacheEntry(
                        snapshot,
                        self.clock.now(),
                        self.clock.monotonic(),
                        self.provider.is_synthetic,
                    )
                    if reuse_forecast:
                        assert cached is not None
                        entry = replace(
                            cached,
                            snapshot=cached.snapshot.model_copy(
                                update={"current": snapshot.current}
                            ),
                            current_fetched_at=self.clock.now(),
                            current_inserted_at=self.clock.monotonic(),
                            refresh_attempted_at=self.clock.monotonic(),
                            refresh_error=None,
                        )
                    analysis = analyze_weather(
                        entry, latitude, longitude, hours, self.settings, self.clock
                    )
                    # Only an already-stale result needs retry throttling. A fresh observation
                    # near its expiry must still be refreshed immediately when it expires.
                    entry = replace(
                        entry,
                        refresh_attempted_at=(
                            self.clock.monotonic() if analysis.is_stale else None
                        ),
                    )
                    entry = self.cache.store(key, entry)
                    self.last_success_at = self.clock.monotonic()
                    self.last_attempt_failed = False
                    return entry, False, None
            except TimeoutError:
                raise WeatherError("WEATHER_TIMEOUT") from None
        except WeatherError as error:
            self.last_attempt_failed = True
            if cached and self.clock.monotonic() - cached.inserted_at <= (
                self.settings.weather_max_stale_seconds
            ):
                try:
                    analyze_weather(cached, latitude, longitude, hours, self.settings, self.clock)
                except WeatherError:
                    pass
                else:
                    cached = self.cache.store(
                        key,
                        replace(
                            cached,
                            refresh_attempted_at=self.clock.monotonic(),
                            refresh_error=error.code,
                        ),
                    )
                    return cached, True, error
            raise

    async def batch(self, request: WeatherBatchInput) -> WeatherBatchData:
        self.require_enabled()

        async def location_result(location: WeatherLocation) -> WeatherBatchItem:
            try:
                result = await self.get(location.latitude, location.longitude, request.hours)
                return WeatherBatchItem(shelter_id=location.shelter_id, success=True, data=result)
            except WeatherError as error:
                return WeatherBatchItem(
                    shelter_id=location.shelter_id,
                    success=False,
                    error=WeatherItemError(code=error.code, message=error.message),
                )

        results = await asyncio.gather(*(location_result(item) for item in request.locations))
        successful = sum(item.success for item in results)
        return WeatherBatchData(
            results=results,
            successful_count=successful,
            failed_count=len(results) - successful,
            partial=0 < successful < len(results),
        )

    async def close(self) -> None:
        tasks = list(self.inflight.values())
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self.inflight.clear()
