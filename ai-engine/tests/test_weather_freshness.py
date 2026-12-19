"""Synthetic fixtures verify freshness; no live weather or business mutations."""

import asyncio
from datetime import UTC, datetime, timedelta, timezone

import httpx
import pytest
from fastapi.testclient import TestClient
from test_weather import service_for

from app.algorithms.risk_scoring import assess_shelter
from app.core.config import Settings
from app.core.risk_config import RiskConfig
from app.core.weather_errors import WeatherError
from app.main import create_app
from app.schemas.resources import Shelter
from scripts.risk_fixture import synthetic_risk_request, synthetic_shelter
from scripts.weather_fixture import SyntheticClock, synthetic_payload


async def test_observation_expiry_refreshes_only_current_with_valid_forecast():
    clock = SyntheticClock()
    requests = []

    def handler(request):
        requests.append(request)
        payload = synthetic_payload(clock.now())
        payload["current"]["time"] -= 500 if len(requests) == 1 else 0
        if len(requests) > 1:
            payload["current"]["temperature_2m"] = -5.0
            payload.pop("hourly")
            payload.pop("hourly_units")
        return httpx.Response(200, json=payload)

    async with service_for(handler, clock) as (service, _):
        initial = await service.get(1, 2, 24)
        assert not initial.is_stale
        assert initial.expires_at == clock.now() + timedelta(seconds=100)
        clock.advance(100)
        refreshed = await service.get(1, 2, 24)
        assert len(requests) == 2 and "hourly" not in requests[1].url.params
        assert not refreshed.is_stale and refreshed.current_temperature == -5
        assert refreshed.observed_at == clock.now()
        assert refreshed.fetched_at == initial.fetched_at  # Oldest component (forecast).
        assert refreshed.cache_age_seconds == 100
        assert refreshed.minimum_temperature == initial.minimum_temperature
        assert refreshed.expires_at == clock.now() + timedelta(seconds=600)
        assert (await service.get(1, 2, 24)).is_cached and len(requests) == 2


@pytest.mark.parametrize("hours", [None, 24, 48])
async def test_current_fetch_cache_expires_independently_of_observation_age(hours):
    clock = SyntheticClock()
    requests = []

    def handler(request):
        requests.append(request)
        return httpx.Response(200, json=synthetic_payload(clock.now()))

    async with service_for(handler, clock, weather_observation_max_age_seconds=7200) as (
        service,
        _,
    ):
        await service.get(1, 2, hours)
        clock.advance(600)
        result = await service.get(1, 2, hours)
        assert len(requests) == 2 and not result.is_stale
        assert "hourly" not in requests[-1].url.params
        assert result.observed_at == clock.now()


async def test_forecast_expiry_still_refreshes_hourly_data():
    clock = SyntheticClock()
    requests = []

    def handler(request):
        requests.append(request)
        return httpx.Response(200, json=synthetic_payload(clock.now()))

    async with service_for(handler, clock, weather_forecast_cache_ttl=300) as (service, _):
        first = await service.get(1, 2, 24)
        clock.advance(300)
        second = await service.get(1, 2, 24)
        assert len(requests) == 2 and "hourly" in requests[-1].url.params
        assert second.fetched_at > first.fetched_at and second.cache_age_seconds == 0


async def test_successful_fetch_of_old_observation_never_makes_it_fresh_or_hammers_provider():
    clock = SyntheticClock()
    payload = synthetic_payload(clock.now() - timedelta(seconds=601))
    calls = 0

    def handler(_):
        nonlocal calls
        calls += 1
        return httpx.Response(200, json=payload)

    async with service_for(handler, clock) as (service, _):
        first = await service.get(1, 2, 24)
        for _ in range(10):
            result = await service.get(1, 2, 24)
            assert result.is_stale and result.observed_at == first.observed_at
            assert result.expires_at < clock.now()
        assert calls == 1
        clock.advance(60)
        result = await service.get(1, 2, 24)
        assert calls == 2 and result.is_stale
        assert result.observed_at == first.observed_at


@pytest.mark.parametrize("elapsed", [601, 1801])
@pytest.mark.parametrize("failure", [503, 429, "timeout", "invalid", "missing"])
async def test_failed_refresh_preserves_bounded_stale_fallback_and_recovery(elapsed, failure):
    clock = SyntheticClock()
    requests = []
    fail = False

    def handler(request):
        requests.append(request)
        if fail:
            if failure == "timeout":
                raise httpx.ReadTimeout("fixture", request=request)
            if failure == "invalid":
                return httpx.Response(200, json={})
            if failure == "missing":
                payload = synthetic_payload(clock.now())
                for name in payload["current"]:
                    if name not in {"time", "interval"}:
                        payload["current"][name] = None
                return httpx.Response(200, json=payload)
            return httpx.Response(failure)
        return httpx.Response(200, json=synthetic_payload(clock.now()))

    async with service_for(handler, clock) as (service, _):
        first = await service.get(1, 2, 24)
        clock.advance(elapsed)
        fail = True
        stale = await service.get(1, 2, 24)
        assert stale.is_stale and stale.is_cached and stale.fallback_reason
        assert stale.observed_at == first.observed_at and stale.fetched_at == first.fetched_at
        assert stale.cache_age_seconds == elapsed
        for _ in range(10):
            result = await service.get(1, 2, 24)
            assert result.is_stale and result.fallback_reason == stale.fallback_reason
        assert len(requests) == 2
        clock.advance(60)
        fail = False
        recovered = await service.get(1, 2, 24)
        assert len(requests) == 3 and not recovered.is_stale
        assert recovered.fallback_reason is None and recovered.observed_at == clock.now()
        assert len(service.cache.entries) == 1


async def test_retry_after_applies_across_new_locations_not_just_one_request():
    calls = 0

    def handler(_):
        nonlocal calls
        calls += 1
        return httpx.Response(429, headers={"Retry-After": "120"})

    async with service_for(handler) as (service, clock):
        for latitude in [1, 2, 3]:
            with pytest.raises(WeatherError) as error:
                await service.get(latitude, 2)
            assert error.value.code == "WEATHER_RATE_LIMITED"
        assert calls == 1
        clock.advance(120)
        with pytest.raises(WeatherError):
            await service.get(4, 2)
        assert calls == 2


async def test_expired_current_refresh_is_deduplicated_and_cancellation_safe():
    clock = SyntheticClock()
    entered, release = asyncio.Event(), asyncio.Event()
    calls = 0

    async def handler(_):
        nonlocal calls
        calls += 1
        if calls > 1:
            entered.set()
            await release.wait()
        return httpx.Response(200, json=synthetic_payload(clock.now()))

    async with service_for(handler, clock) as (service, _):
        await service.get(1, 2, 24)
        clock.advance(601)
        leader = asyncio.create_task(service.get(1, 2, 24))
        await entered.wait()
        followers = [asyncio.create_task(service.get(1, 2, 24)) for _ in range(15)]
        await asyncio.sleep(0)
        leader.cancel()
        with pytest.raises(asyncio.CancelledError):
            await leader
        release.set()
        results = await asyncio.gather(*followers)
        assert calls == 2 and all(not result.is_stale for result in results)
        assert not service.inflight


@pytest.mark.parametrize("offset", [-8, 0, 5.5, 14])
async def test_refresh_across_year_and_timezone_boundary_preserves_provider_instant(offset):
    instant = datetime(2026, 12, 31, 23, 55, tzinfo=UTC)
    clock = SyntheticClock(instant.astimezone(timezone(timedelta(hours=offset))))

    async with service_for(
        lambda _: httpx.Response(200, json=synthetic_payload(clock.now())), clock
    ) as (service, _):
        first = await service.get(1, 2, 48)
        clock.advance(601)
        second = await service.get(1, 2, 48)
        assert first.observed_at == instant
        assert second.observed_at == instant + timedelta(seconds=601)
        assert second.observed_at.utcoffset() == second.fetched_at.utcoffset() == timedelta(0)
        assert second.window_start == datetime(2027, 1, 1, 1, tzinfo=UTC)
        assert not second.is_stale


def test_http_risk_refreshes_current_and_retains_response_contract():
    clock = SyntheticClock()
    requests = []

    def handler(request):
        requests.append(request)
        return httpx.Response(200, json=synthetic_payload(clock.now()))

    app = create_app(
        Settings(_env_file=None, weather_enabled=True, weather_max_retries=0),
        weather_transport=httpx.MockTransport(handler),
        weather_clock=clock,
    )
    with TestClient(app) as client:
        url = "/api/v1/weather/forecast?latitude=28.6139&longitude=77.209&hours=24"
        original = client.get(url).json()["data"]
        clock.advance(601)
        response = client.post("/api/v1/risk/assess", json=synthetic_risk_request())
        assert response.status_code == 200
        data = response.json()["data"]
        assert data["riskScore"] is not None and not data["weather"]["isStale"]
        assert "STALE_WEATHER" not in {i["code"] for i in data["dataQuality"]["issues"]}
        assert len(requests) == 2 and "hourly" not in requests[-1].url.params
        assert set(data["weather"]) == set(original)
        assert data["weather"]["observedAt"] != original["observedAt"]
        assert data["weather"]["observedAt"].endswith("Z")


async def test_risk_expiry_is_checked_even_when_stale_flag_is_false():
    async with service_for(lambda _: httpx.Response(200, json=synthetic_payload())) as (
        service,
        clock,
    ):
        weather = await service.get(1, 2, 24)
        clock.advance(600)
        assert weather.is_stale is False  # A previously returned snapshot.
        result = assess_shelter(
            Shelter.model_validate(synthetic_shelter()),
            {},
            weather,
            RiskConfig(),
            24,
            clock.now(),
        )
        assert "STALE_WEATHER" in {i.code for i in result.data_quality.issues}
        assert result.provisional and not result.eligible_for_ranking


def test_missing_risk_fields_are_reported_without_inventing_values():
    shelter = synthetic_shelter()
    del shelter["maxCapacity"], shelter["vulnerablePopulation"]
    shelter["requirements"] = shelter["requirements"][:1]
    result = assess_shelter(
        Shelter.model_validate(shelter),
        None,
        None,
        RiskConfig(),
        24,
        SyntheticClock().now(),
    )
    codes = {issue.code for issue in result.data_quality.issues}
    assert {
        "MISSING_CAPACITY",
        "MISSING_VULNERABLE_POPULATION",
        "MISSING_RESOURCE_REQUIREMENT",
        "MISSING_CONFIRMED_INCOMING",
        "MISSING_FORECAST_TEMPERATURE",
    } <= codes
    assert result.risk_score is None and result.manual_review_required
    assert len([r for r in result.resource_shortages if r.requirement_source == "MISSING"]) == 5


async def test_near_expiry_fresh_observation_is_not_delayed_by_retry_cooldown():
    clock = SyntheticClock()
    calls = 0

    def handler(_):
        nonlocal calls
        calls += 1
        payload = synthetic_payload(clock.now())
        if calls == 1:
            payload["current"]["time"] -= 590
        return httpx.Response(200, json=payload)

    async with service_for(handler, clock) as (service, _):
        assert not (await service.get(1, 2, 24)).is_stale
        clock.advance(10)
        result = await service.get(1, 2, 24)
        assert calls == 2 and not result.is_stale
        assert result.observed_at == clock.now() and result.is_cached


def test_custom_current_ttl_retains_original_observation_limit_unless_explicit():
    assert (
        Settings(_env_file=None, weather_current_cache_ttl=300).weather_observation_max_age_seconds
        == 300
    )
    assert (
        Settings(
            _env_file=None, weather_current_cache_ttl=300, weather_observation_max_age_seconds=120
        ).weather_observation_max_age_seconds
        == 120
    )


@pytest.mark.parametrize(
    "options",
    [
        {"weather_observation_max_age_seconds": 0},
        {"weather_observation_max_age_seconds": 7201},
        {"weather_refresh_min_interval_seconds": 0},
        {"weather_refresh_min_interval_seconds": 601},
        {
            "weather_current_cache_ttl": 100,
            "weather_forecast_cache_ttl": 100,
            "weather_max_stale_seconds": 100,
            "weather_observation_max_age_seconds": 101,
        },
    ],
)
def test_freshness_configuration_is_bounded(options):
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        Settings(_env_file=None, **options)


async def test_partial_current_refresh_retains_null_values_instead_of_old_measurements():
    clock = SyntheticClock()
    calls = 0

    def handler(_):
        nonlocal calls
        calls += 1
        payload = synthetic_payload(clock.now())
        if calls > 1:
            payload["current"]["temperature_2m"] = None
        return httpx.Response(200, json=payload)

    async with service_for(handler, clock) as (service, _):
        assert (await service.get(1, 2, 24)).current_temperature == 10
        clock.advance(601)
        result = await service.get(1, 2, 24)
        assert calls == 2 and result.current_temperature is None
        assert "currentTemperature" in result.current_missing_values
        assert result.temperature_drop is None and not result.is_stale
