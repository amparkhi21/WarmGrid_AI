"""Weather tests use synthetic responses and deterministic clocks; no live network."""

import asyncio
import copy
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta, timezone
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.core.config import Settings, load_settings
from app.core.weather_errors import WeatherError
from app.integrations.open_meteo import FORECAST_URL, OpenMeteoClient
from app.main import create_app
from app.schemas.resources import WeatherObservation
from app.schemas.weather import WeatherBatchInput
from app.services.weather_service import WeatherService
from app.utils.weather_analysis import forecast_window
from scripts.weather_fixture import SyntheticClock, synthetic_payload


@asynccontextmanager
async def service_for(
    handler: Callable[..., Any],
    clock: SyntheticClock | None = None,
    **overrides: Any,
) -> AsyncIterator[tuple[WeatherService, SyntheticClock]]:
    clock = clock or SyntheticClock()
    options = {"weather_enabled": True, "weather_max_retries": 0, **overrides}
    settings = Settings(_env_file=None, **options)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        provider = OpenMeteoClient(
            client,
            settings,
            clock=clock,
            sleep=clock.sleep,
            jitter=lambda: 0.5,
            synthetic_fixture=True,
        )
        service = WeatherService(settings, provider, clock=clock)
        try:
            yield service, clock
        finally:
            await service.close()


@pytest.mark.parametrize("hours", [24, 48])
async def test_forecast_complete_future_window_and_all_calculations(hours: int) -> None:
    payload = synthetic_payload()
    # Very cold historical data must never affect future minima.
    payload["hourly"]["temperature_2m"][0:3] = [-99.0, -98.0, -97.0]
    payload["hourly"]["temperature_2m"][4] = -5.0
    payload["hourly"]["temperature_2m"][5] = 8.0
    payload["hourly"]["precipitation"][3] = 999.0  # Interval overlaps the past; exclude it.
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json=payload)

    async with service_for(handler) as (service, _clock):
        result = await service.get(28.6139, 77.2090, hours)
        assert result.current_temperature == 10 and result.apparent_temperature == 8
        assert result.minimum_temperature == -5 and result.maximum_temperature == 8
        assert result.average_temperature == pytest.approx((2 * hours - 1) / hours)
        assert result.minimum_apparent_temperature == -1
        assert result.maximum_wind_speed == 5 and result.average_humidity == 70
        assert result.total_precipitation == hours * 0.5
        assert result.total_snowfall == pytest.approx(hours * 0.1)
        assert result.maximum_precipitation_probability == 25
        assert result.temperature_drop == 15
        assert result.coldest_timestamp == datetime(2026, 12, 18, 12, tzinfo=UTC)
        assert result.window_start == datetime(2026, 12, 18, 11, tzinfo=UTC)
        assert (result.window_end - result.window_start).total_seconds() == hours * 3600
        assert result.coverage.complete and result.coverage.present_hours == hours
        assert set(result.coverage.model_dump()["metrics"]) == {
            "temperature",
            "apparentTemperature",
            "windSpeed",
            "humidity",
            "precipitation",
            "precipitationProbability",
            "snowfall",
        }
        assert result.units.snowfall == "cm" and result.units.precipitation == "mm"
        assert result.source == "SYNTHETIC_FIXTURE" and result.is_synthetic
    request = requests[0]
    assert str(request.url).split("?")[0] == FORECAST_URL
    assert request.url.params["timeformat"] == "unixtime"
    assert request.url.params["timezone"] == "UTC"
    assert int(request.url.params["forecast_hours"]) >= hours + 4
    assert set(request.url.params["current"].split(",")) == {
        "temperature_2m",
        "apparent_temperature",
        "relative_humidity_2m",
        "wind_speed_10m",
        "precipitation",
        "weather_code",
    }


@pytest.mark.parametrize(
    "temperature,forecast,drop", [(-10, -20, 10), (0, -5, 5), (0, 0, 0), (-5, 2, 0)]
)
async def test_zero_negative_temperatures_and_drop(
    temperature: int, forecast: int, drop: int
) -> None:
    payload = synthetic_payload()
    payload["current"]["temperature_2m"] = temperature
    payload["hourly"]["temperature_2m"] = [forecast] * 96
    async with service_for(lambda _: httpx.Response(200, json=payload)) as (service, _):
        result = await service.get(0, 0, 24)
        assert result.current_temperature == temperature
        assert result.minimum_temperature == forecast and result.temperature_drop == drop


async def test_current_retrieval_and_shared_observation_contract() -> None:
    async with service_for(lambda _: httpx.Response(200, json=synthetic_payload())) as (service, _):
        result = await service.get(28.6139, 77.209)
        assert result.forecast_hours is None and result.coverage is None
        assert result.humidity == 70 and result.current_precipitation == 0
        assert result.current_missing_values == []
        observation = WeatherObservation(
            lat=result.latitude,
            lng=result.longitude,
            observed_at=result.observed_at,
            source=result.source,
            temperature_c=result.current_temperature,
        )
        assert observation.model_dump(mode="json")["temperatureC"] == 10


async def test_missing_measurements_are_null_and_coverage_is_explicit() -> None:
    payload = synthetic_payload()
    payload["current"]["temperature_2m"] = None
    for field in (
        "temperature_2m",
        "apparent_temperature",
        "wind_speed_10m",
        "relative_humidity_2m",
        "precipitation",
        "precipitation_probability",
        "snowfall",
    ):
        payload["hourly"][field][5] = None
    async with service_for(lambda _: httpx.Response(200, json=payload)) as (service, _):
        result = await service.get(1, 2, 24)
        assert result.current_temperature is None and result.current_missing_values == [
            "currentTemperature"
        ]
        assert result.minimum_temperature is None and result.maximum_temperature is None
        assert result.average_temperature is None and result.temperature_drop is None
        assert result.coldest_timestamp is None and result.minimum_apparent_temperature is None
        assert result.maximum_wind_speed is None and result.average_humidity is None
        assert result.total_precipitation is None and result.total_snowfall is None
        assert result.maximum_precipitation_probability is None
        assert not result.coverage.complete
        assert all(item.missing_count == 1 for item in result.coverage.metrics.values())


async def test_missing_hour_is_reported_without_zero_filling() -> None:
    payload = synthetic_payload()
    removed = payload["hourly"]["time"][8]
    for series in payload["hourly"].values():
        series.pop(8)
    async with service_for(lambda _: httpx.Response(200, json=payload)) as (service, _):
        result = await service.get(1, 2, 24)
        assert result.coverage.present_hours == 23
        assert result.coverage.missing_timestamps == [datetime.fromtimestamp(removed, UTC)]
        assert result.minimum_temperature is None and result.total_precipitation is None


@pytest.mark.parametrize(
    "case",
    [
        "missing_current",
        "missing_measurement",
        "missing_hourly",
        "missing_units",
        "bad_units",
        "bad_interval_unit",
        "bad_offset",
        "bad_current_time",
        "bool_time",
        "bad_interval",
        "string_temperature",
        "bool_temperature",
        "infinite_temperature",
        "negative_rain",
        "humidity_over_100",
        "negative_wind",
        "bad_code",
        "mismatched_arrays",
        "unordered_time",
        "duplicate_time",
        "unaligned_time",
        "string_time",
        "oversize_arrays",
        "negative_snow",
        "probability_over_100",
        "bad_hourly_units",
        "missing_hourly_measurement",
    ],
)
async def test_malformed_provider_data_is_rejected_and_never_cached(case: str) -> None:
    payload = synthetic_payload()
    if case == "missing_current":
        del payload["current"]
    elif case == "missing_measurement":
        del payload["current"]["temperature_2m"]
    elif case == "missing_hourly":
        del payload["hourly"]
    elif case == "missing_units":
        del payload["current_units"]
    elif case == "bad_units":
        payload["current_units"]["temperature_2m"] = "°F"
    elif case == "bad_interval_unit":
        payload["current_units"]["interval"] = "minutes"
    elif case == "bad_offset":
        payload["utc_offset_seconds"] = 19800
    elif case == "bad_current_time":
        payload["current"]["time"] = -1
    elif case == "bool_time":
        payload["current"]["time"] = True
    elif case == "bad_interval":
        payload["current"]["interval"] = 0
    elif case == "string_temperature":
        payload["current"]["temperature_2m"] = "2"
    elif case == "bool_temperature":
        payload["current"]["temperature_2m"] = True
    elif case == "infinite_temperature":
        payload["current"]["temperature_2m"] = 1e200
    elif case == "negative_rain":
        payload["current"]["precipitation"] = -1
    elif case == "humidity_over_100":
        payload["current"]["relative_humidity_2m"] = 101
    elif case == "negative_wind":
        payload["current"]["wind_speed_10m"] = -1
    elif case == "bad_code":
        payload["current"]["weather_code"] = 100
    elif case == "mismatched_arrays":
        payload["hourly"]["snowfall"].pop()
    elif case == "unordered_time":
        payload["hourly"]["time"].reverse()
    elif case == "duplicate_time":
        payload["hourly"]["time"][4] = payload["hourly"]["time"][3]
    elif case == "unaligned_time":
        payload["hourly"]["time"][4] += 1
    elif case == "string_time":
        payload["hourly"]["time"][4] = str(payload["hourly"]["time"][4])
    elif case == "oversize_arrays":
        for key in payload["hourly"]:
            payload["hourly"][key] *= 3
    elif case == "negative_snow":
        payload["hourly"]["snowfall"][4] = -1
    elif case == "probability_over_100":
        payload["hourly"]["precipitation_probability"][4] = 101
    elif case == "bad_hourly_units":
        payload["hourly_units"]["snowfall"] = "mm"
    elif case == "missing_hourly_measurement":
        del payload["hourly"]["apparent_temperature"]
    calls = 0

    def handler(_: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(200, json=payload)

    async with service_for(handler) as (service, _):
        for _attempt in range(2):
            with pytest.raises(WeatherError) as error:
                await service.get(1, 2, 24)
            assert error.value.code == "INVALID_WEATHER_RESPONSE"
        assert not service.cache.entries and calls == 2


@pytest.mark.parametrize(
    "case",
    [
        "all_current_null",
        "all_forecast_null",
        "empty",
        "past_only",
        "old_current",
        "future_current",
    ],
)
async def test_insufficient_data_is_not_cached(case: str) -> None:
    payload = synthetic_payload()
    if case == "all_current_null":
        for field in set(payload["current"]) - {"time", "interval"}:
            payload["current"][field] = None
    elif case == "all_forecast_null":
        payload["hourly"]["temperature_2m"] = [None] * 96
    elif case == "empty":
        for key in payload["hourly"]:
            payload["hourly"][key] = []
    elif case == "past_only":
        payload["hourly"]["time"] = [t - 200 * 3600 for t in payload["hourly"]["time"]]
    elif case == "old_current":
        payload["current"]["time"] -= 7201
    elif case == "future_current":
        payload["current"]["time"] += 301
    async with service_for(lambda _: httpx.Response(200, json=payload)) as (service, _):
        with pytest.raises(WeatherError) as error:
            await service.get(1, 2, 24)
        assert error.value.code == "INSUFFICIENT_FORECAST_DATA" and not service.cache.entries


@pytest.mark.parametrize("body", ["{SECRET", "[]", "null", '{"error":true,"reason":"SECRET"}'])
async def test_invalid_json_shapes_are_safe(body: str) -> None:
    async with service_for(lambda _: httpx.Response(200, text=body)) as (service, _):
        with pytest.raises(WeatherError) as error:
            await service.get(1, 2)
        assert error.value.code == "INVALID_WEATHER_RESPONSE" and "SECRET" not in str(error.value)


@pytest.mark.parametrize("failure", [429, 500, 502, 503, 504, 408, 425, "connect", "timeout"])
async def test_transient_failures_retry_with_exponential_backoff(failure: int | str) -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls < 3:
            if failure == "connect":
                raise httpx.ConnectError("SECRET", request=request)
            if failure == "timeout":
                raise httpx.ReadTimeout("SECRET", request=request)
            return httpx.Response(failure, text="SECRET")
        return httpx.Response(200, json=synthetic_payload())

    async with service_for(handler, weather_max_retries=2) as (service, clock):
        assert (await service.get(1, 2)).current_temperature == 10
        assert calls == 3 and clock.sleeps == [0.25, 0.5]


@pytest.mark.parametrize("status", [400, 401, 403, 404, 302])
async def test_permanent_errors_and_redirects_are_not_retried(status: int) -> None:
    calls = 0

    def handler(_: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(status, headers={"Location": "http://127.0.0.1:8001/SECRET"})

    async with service_for(handler, weather_max_retries=2) as (service, _):
        with pytest.raises(WeatherError) as error:
            await service.get(1, 2)
        assert error.value.code == "WEATHER_PROVIDER_UNAVAILABLE" and calls == 1


@pytest.mark.parametrize(
    "header,delay",
    [
        ("1", 1),
        ("Fri, 18 Dec 2026 10:30:01 GMT", 1),
        ("bad", 0.25),
        ("nan", 0.25),
        ("-3", 0.25),
    ],
)
async def test_retry_after_is_respected_within_deadline(header: str, delay: float) -> None:
    calls = 0

    def handler(_: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return (
            httpx.Response(429, headers={"Retry-After": header})
            if calls == 1
            else (httpx.Response(200, json=synthetic_payload()))
        )

    async with service_for(handler, weather_max_retries=1) as (service, clock):
        await service.get(1, 2)
        assert calls == 2 and clock.sleeps == [delay]


async def test_retry_after_beyond_budget_does_not_retry_early() -> None:
    calls = 0

    def handler(_: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(429, headers={"Retry-After": "100"})

    async with service_for(handler, weather_max_retries=2) as (service, clock):
        with pytest.raises(WeatherError) as error:
            await service.get(1, 2)
        assert error.value.code == "WEATHER_RATE_LIMITED" and calls == 1 and not clock.sleeps


async def test_overall_deadline_cancels_stalled_provider() -> None:
    async def handler(_: httpx.Request) -> httpx.Response:
        await asyncio.Event().wait()
        raise AssertionError("unreachable")

    async with service_for(handler, weather_timeout_seconds=0.1) as (service, _):
        with pytest.raises(WeatherError) as error:
            await service.get(1, 2)
        assert error.value.code == "WEATHER_TIMEOUT"


async def test_cache_hits_expiry_and_moving_forecast_window() -> None:
    calls = 0
    clock = SyntheticClock()

    def handler(_: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(200, json=synthetic_payload(clock.now()))

    async with service_for(handler, clock) as (service, _):
        initial = await service.get(1, 2, 24)
        again = await service.get(1, 2, 24)
        assert calls == 1 and not initial.is_cached and again.is_cached
        clock.advance(1800)
        # Expired response is refreshed; summaries are never cached independently of time.
        changed = await service.get(1, 2, 24)
        assert calls == 2 and changed.window_start == initial.window_start
        clock.advance(1)
        moved = await service.get(1, 2, 24)
        assert calls == 2 and moved.is_cached
        assert moved.window_start == initial.window_start + timedelta(hours=1)
        assert moved.window_end - moved.window_start == timedelta(hours=24)


async def test_cache_key_separates_windows_operations_and_exact_coordinates() -> None:
    calls = 0

    def handler(_: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(200, json=synthetic_payload())

    async with service_for(handler) as (service, _):
        for latitude, hours in [(1, None), (1, 24), (1, 48), (1.00001, 24), (1, 24)]:
            await service.get(latitude, 2, hours)
        assert calls == 4


async def test_cache_lru_eviction_and_expiration_cleanup() -> None:
    async with service_for(
        lambda _: httpx.Response(200, json=synthetic_payload()),
        weather_max_cache_entries=2,
    ) as (service, clock):
        await service.get(1, 2)
        await service.get(2, 2)
        await service.get(1, 2)
        await service.get(3, 2)
        assert len(service.cache.entries) == 2
        assert {key[1] for key in service.cache.entries} == {1, 3}
        clock.advance(7201)
        assert service.cache.get(next(iter(service.cache.entries))) is None
        snapshot = next(iter(service.cache.entries.values())).snapshot
        service.cache.put(("current", 4, 2, 0, "test"), snapshot)
        assert len(service.cache.entries) == 1


async def test_stale_fallback_is_labelled_and_has_absolute_age_limit() -> None:
    fail = False

    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(503) if fail else httpx.Response(200, json=synthetic_payload())

    async with service_for(handler) as (service, clock):
        await service.get(1, 2, 24)
        clock.advance(1801)
        fail = True
        result = await service.get(1, 2, 24)
        assert result.is_cached and result.is_stale and result.cache_age_seconds == 1801
        assert result.fallback_reason == "WEATHER_PROVIDER_UNAVAILABLE"
        assert service.provider_status == "unavailable"
        clock.advance(5400)
        with pytest.raises(WeatherError):
            await service.get(1, 2, 24)


async def test_cache_cannot_reuse_a_forecast_with_no_future_measurements() -> None:
    payload = synthetic_payload()
    payload["hourly"]["temperature_2m"] = [None] * 96
    payload["hourly"]["temperature_2m"][3] = 2.0
    fail = False

    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(503) if fail else httpx.Response(200, json=payload)

    async with service_for(handler, weather_forecast_cache_ttl=7200) as (service, clock):
        await service.get(1, 2, 24)
        clock.advance(1801)
        fail = True
        with pytest.raises(WeatherError) as error:
            await service.get(1, 2, 24)
        assert error.value.code == "WEATHER_PROVIDER_UNAVAILABLE"


async def test_concurrent_identical_misses_share_one_fetch_and_survive_cancellation() -> None:
    entered, release = asyncio.Event(), asyncio.Event()
    calls = 0

    async def handler(_: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        entered.set()
        await release.wait()
        return httpx.Response(200, json=synthetic_payload())

    async with service_for(handler) as (service, _):
        first = asyncio.create_task(service.get(1, 2, 24))
        await entered.wait()
        followers = [asyncio.create_task(service.get(1, 2, 24)) for _ in range(9)]
        await asyncio.sleep(0)
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        release.set()
        results = await asyncio.gather(*followers)
        assert calls == 1 and all(item.is_cached for item in results)
        assert (await service.get(1, 2, 24)).is_cached


async def test_inflight_limit_and_shutdown_cancel_outstanding_requests() -> None:
    entered = asyncio.Event()

    async def handler(_: httpx.Request) -> httpx.Response:
        entered.set()
        await asyncio.Event().wait()
        raise AssertionError("unreachable")

    async with service_for(handler, weather_max_cache_entries=1) as (service, _):
        first = asyncio.create_task(service.get(1, 2))
        await entered.wait()
        with pytest.raises(WeatherError):
            await service.get(2, 2)
        await service.close()
        with pytest.raises(asyncio.CancelledError):
            await first
        assert not service.inflight


async def test_batch_concurrency_partial_failures_ids_and_order() -> None:
    active, peak = 0, 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0)
        active -= 1
        if request.url.params["latitude"] == "3.0":
            return httpx.Response(503)
        return httpx.Response(200, json=synthetic_payload())

    body = WeatherBatchInput.model_validate(
        {
            "locations": [
                {"shelterId": f"SH-{i}", "latitude": i, "longitude": 2} for i in range(25)
            ],
            "hours": 48,
        }
    )
    async with service_for(handler, weather_batch_concurrency=2) as (service, _):
        result = await service.batch(body)
        assert [item.shelter_id for item in result.results] == [f"SH-{i}" for i in range(25)]
        assert result.successful_count == 24 and result.failed_count == 1 and result.partial
        assert result.results[3].error.code == "WEATHER_PROVIDER_UNAVAILABLE"
        assert peak == 2


@pytest.mark.parametrize("delta", [0, 1, 1800, 3600])
def test_timezone_aware_exact_hour_windows(delta: int) -> None:
    now = datetime(2026, 12, 18, 10, tzinfo=UTC) + timedelta(seconds=delta)
    local = now.astimezone(timezone(timedelta(hours=5, minutes=30)))
    start, end = forecast_window(local, 48)
    assert start >= now and start.tzinfo == UTC and end - start == timedelta(hours=48)
    assert (start - now).total_seconds() < 3600


def weather_app(handler: Callable[..., Any] | None = None, **settings: Any):
    return create_app(
        Settings(_env_file=None, weather_enabled=True, weather_max_retries=0, **settings),
        weather_transport=httpx.MockTransport(
            handler or (lambda _: httpx.Response(200, json=synthetic_payload()))
        ),
        weather_clock=SyntheticClock(),
    )


def test_weather_routes_envelopes_current_forecasts_batch_and_readiness() -> None:
    app = weather_app(cors_origins=["http://localhost:5173"])
    with TestClient(app) as client:
        assert client.get("/api/v1/ready").json()["data"]["weatherProviderStatus"] == "unchecked"
        for path in ("current", "forecast?hours=24", "forecast?hours=48"):
            separator = "&" if "?" in path else "?"
            response = client.get(
                f"/api/v1/weather/{path}{separator}latitude=28.6139&longitude=77.209"
            )
            assert response.status_code == 200
            data = response.json()["data"]
            assert data["latitude"] == 28.6139 and data["source"] == "SYNTHETIC_FIXTURE"
            assert data["isSynthetic"] and data["currentTemperature"] == 10
            assert response.headers["x-request-id"]
        response = client.post(
            "/api/v1/weather/batch",
            json={
                "locations": [
                    {"shelterId": "SH-101", "latitude": 28.6139, "longitude": 77.209},
                    {"shelterId": "SH_102", "latitude": 28.6139, "longitude": 77.209},
                ]
            },
        )
        assert response.status_code == 200
        assert response.json()["data"]["successfulCount"] == 2
        assert [item["shelterId"] for item in response.json()["data"]["results"]] == [
            "SH-101",
            "SH_102",
        ]
        preflight = client.options(
            "/api/v1/weather/batch",
            headers={
                "Origin": "http://localhost:5173",
                "Access-Control-Request-Method": "POST",
            },
        )
        assert preflight.status_code == 200
        ready = client.get("/api/v1/ready").json()["data"]
        assert ready["weatherProviderStatus"] == "synthetic"
        assert ready["capabilities"]["weatherIntelligence"]["implemented"]
        assert not ready["capabilities"]["weatherIntelligence"]["operational"]
    assert app.state.weather_service is None and not app.state.ready


@pytest.mark.parametrize(
    "query",
    [
        "latitude=91&longitude=0",
        "latitude=-91&longitude=0",
        "latitude=0&longitude=181",
        "latitude=0&longitude=-181",
        "latitude=nan&longitude=0",
        "latitude=0&longitude=inf",
        "latitude=0&longitude=0&hours=12",
        "latitude=0&longitude=0&hours=24.0",
        "latitude=0&longitude=0&hours=49",
        "latitude=0&longitude=0&url=http://localhost:8001",
        "longitude=0",
        "latitude=true&longitude=0",
    ],
)
def test_invalid_query_parameters(query: str) -> None:
    with TestClient(weather_app()) as client:
        response = client.get(f"/api/v1/weather/forecast?{query}")
        assert (
            response.status_code == 422 and response.json()["error"]["code"] == "VALIDATION_ERROR"
        )


@pytest.mark.parametrize(
    "case",
    [
        "empty",
        "too_many",
        "duplicate",
        "blank_id",
        "string_lat",
        "bool_lat",
        "nan_lat",
        "bad_hours",
    ],
)
def test_invalid_batch_inputs(case: str) -> None:
    location = {"shelterId": "SH-101", "latitude": 28.6, "longitude": 77.2}
    body = {"locations": [copy.deepcopy(location)], "hours": 24}
    if case == "empty":
        body["locations"] = []
    elif case == "too_many":
        body["locations"] = [dict(location, shelterId=f"SH-{i}") for i in range(26)]
    elif case == "duplicate":
        body["locations"] *= 2
    elif case == "blank_id":
        body["locations"][0]["shelterId"] = " "
    elif case == "string_lat":
        body["locations"][0]["latitude"] = "28.6"
    elif case == "bool_lat":
        body["locations"][0]["latitude"] = True
    elif case == "nan_lat":
        body["locations"][0]["latitude"] = "NaN"
    elif case == "bad_hours":
        body["hours"] = "24"
    with TestClient(weather_app()) as client:
        response = client.post("/api/v1/weather/batch", json=body)
        assert response.status_code == 422


@pytest.mark.parametrize(
    "path,method",
    [
        ("current?latitude=0&longitude=0", "GET"),
        ("forecast?latitude=0&longitude=0", "GET"),
        ("batch", "POST"),
    ],
)
def test_disabled_operations_have_clear_response(
    client: TestClient, path: str, method: str
) -> None:
    body = {"locations": [{"shelterId": "SH-1", "latitude": 0, "longitude": 0}]}
    response = client.request(
        method, f"/api/v1/weather/{path}", **({"json": body} if method == "POST" else {})
    )
    assert response.status_code == 503
    assert response.json()["error"] == {
        "code": "WEATHER_DISABLED",
        "requestId": response.headers["x-request-id"],
    }


@pytest.mark.parametrize(
    "failure,status,code",
    [
        (429, 503, "WEATHER_RATE_LIMITED"),
        (503, 503, "WEATHER_PROVIDER_UNAVAILABLE"),
        ("timeout", 504, "WEATHER_TIMEOUT"),
        ("invalid", 502, "INVALID_WEATHER_RESPONSE"),
        ("insufficient", 502, "INSUFFICIENT_FORECAST_DATA"),
    ],
)
def test_weather_errors_are_safe_and_keep_cors(failure: int | str, status: int, code: str) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if failure == "timeout":
            raise httpx.ReadTimeout("SECRET", request=request)
        if failure == "invalid":
            return httpx.Response(200, text="SECRET invalid json")
        if failure == "insufficient":
            payload = synthetic_payload()
            payload["current"]["time"] -= 7201
            return httpx.Response(200, json=payload)
        return httpx.Response(failure, text="SECRET")

    with TestClient(weather_app(handler, cors_origins=["http://localhost:5173"])) as client:
        response = client.get(
            "/api/v1/weather/current?latitude=0&longitude=0",
            headers={"Origin": "http://localhost:5173"},
        )
        assert response.status_code == status and response.json()["error"]["code"] == code
        assert response.headers["access-control-allow-origin"] == "http://localhost:5173"
        assert "SECRET" not in response.text and "traceback" not in response.text.lower()


@pytest.mark.parametrize(
    "name,value",
    [
        ("WEATHER_TIMEOUT_SECONDS", "0"),
        ("WEATHER_TIMEOUT_SECONDS", "nan"),
        ("WEATHER_TIMEOUT_SECONDS", "61"),
        ("WEATHER_MAX_RETRIES", "-1"),
        ("WEATHER_MAX_RETRIES", "5"),
        ("WEATHER_CURRENT_CACHE_TTL", "0"),
        ("WEATHER_FORECAST_CACHE_TTL", "0"),
        ("WEATHER_MAX_STALE_SECONDS", "0"),
        ("WEATHER_MAX_STALE_SECONDS", "86401"),
        ("WEATHER_MAX_CACHE_ENTRIES", "0"),
        ("WEATHER_MAX_CACHE_ENTRIES", "5001"),
        ("WEATHER_BATCH_CONCURRENCY", "0"),
        ("WEATHER_BATCH_CONCURRENCY", "26"),
        ("WEATHER_MAX_STALE_SECONDS", "100"),
    ],
)
def test_weather_configuration_limits(
    monkeypatch: pytest.MonkeyPatch, name: str, value: str
) -> None:
    monkeypatch.setenv(name, value)
    with pytest.raises(ValidationError):
        Settings(_env_file=None)
    with pytest.raises(RuntimeError) as error:
        load_settings()
    assert "SECRET" not in str(error.value)
