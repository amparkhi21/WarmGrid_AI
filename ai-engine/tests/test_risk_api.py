"""Offline risk API and managed weather integration checks; no live I/O."""

import asyncio
import copy
import json

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.core.config import Settings, load_settings
from app.core.risk_config import RiskConfig
from app.main import create_app
from app.schemas.risk import BatchRiskRequest, SingleRiskRequest
from app.services.risk_service import RiskService
from scripts.risk_fixture import synthetic_risk_request, synthetic_risk_weather, synthetic_shelter
from scripts.weather_fixture import SyntheticClock


def risk_app(handler=None, **settings):
    return create_app(
        Settings(_env_file=None, weather_enabled=True, weather_max_retries=0, **settings),
        weather_transport=httpx.MockTransport(
            handler or (lambda _: httpx.Response(200, json=synthetic_risk_weather()))
        ),
        weather_clock=SyntheticClock(),
    )


def batch_body(shelters=None, **changes):
    result = {
        "organizationId": "NGO-DEMO-001",
        "confirmedIncoming": [],
        "hours": 24,
        "shelters": shelters or [synthetic_shelter()],
    }
    result.update(changes)
    return result


@pytest.mark.parametrize("hours", [24, 48])
def test_assess_api_correct_components_contract_and_explicit_synthetic_policy(hours):
    with TestClient(risk_app()) as client:
        response = client.post("/api/v1/risk/assess", json=synthetic_risk_request(hours=hours))
        assert response.status_code == 200
        data = response.json()["data"]
        assert data["riskScore"] == 83.5 and data["classification"] == "CRITICAL"
        assert data["riskLevel"] == "Critical" and data["shelterId"] == "SH-101"
        assert data["forecastHours"] == hours and data["temperatureUsed"] == -2.5
        assert data["components"]["temperature"]["weightedContribution"] == 31.5
        assert data["resourceShortages"][0]["physicalShortage"] == 80
        assert data["weather"]["isSynthetic"] and data["weather"]["source"] == "SYNTHETIC_FIXTURE"
        assert data["dataQuality"]["state"] == "PARTIAL" and data["provisional"]
        assert data["manualReviewRequired"] and not data["eligibleForRanking"]
        assert data["algorithmVersion"] == "winter-risk-v1.0.0" and data["advisoryOnly"]
        assert data["calculatedAt"].endswith("Z")
        assert response.headers["x-request-id"] and response.headers["cache-control"] == "no-store"


def test_shared_phase02_weather_cache_avoids_duplicate_requests_across_risk_routes():
    calls = 0

    def handler(_request):
        nonlocal calls
        calls += 1
        return httpx.Response(200, json=synthetic_risk_weather())

    with TestClient(risk_app(handler)) as client:
        assert (
            client.get(
                "/api/v1/weather/forecast?latitude=28.6139&longitude=77.209&hours=24"
            ).status_code
            == 200
        )
        response = client.post(
            "/api/v1/risk/batch",
            json=batch_body([synthetic_shelter(f"SH-{index}") for index in range(25)]),
        )
        assert response.status_code == 200 and response.json()["data"]["scoredCount"] == 25
        ranking = client.post("/api/v1/risk/rank", json=batch_body())
        assert ranking.status_code == 200 and not ranking.json()["data"]["ranked"]
        assert len(ranking.json()["data"]["manualReview"]) == 1
        assert calls == 1


@pytest.mark.parametrize(
    "failure", ["timeout", "unavailable", "malformed", "rate_limited", "missing_minimum"]
)
def test_batch_partial_weather_failure_preserves_success_order_and_manual_review(failure):
    def handler(request):
        if float(request.url.params["latitude"]) == 3:
            if failure == "timeout":
                raise httpx.ReadTimeout("SECRET", request=request)
            if failure == "unavailable":
                return httpx.Response(503, text="SECRET")
            if failure == "rate_limited":
                return httpx.Response(429, text="SECRET")
            if failure == "malformed":
                return httpx.Response(200, text="SECRET")
            payload = synthetic_risk_weather()
            payload["hourly"]["temperature_2m"] = [None] * 96
            return httpx.Response(200, json=payload)
        return httpx.Response(200, json=synthetic_risk_weather())

    shelters = [synthetic_shelter("SH-Z"), synthetic_shelter("SH-A", lat=3.0)]
    with TestClient(risk_app(handler)) as client:
        response = client.post("/api/v1/risk/batch", json=batch_body(shelters))
        assert response.status_code == 200 and "SECRET" not in response.text
        data = response.json()["data"]
        assert data["partial"] and data["scoredCount"] == data["unscoredCount"] == 1
        assert [item["shelterId"] for item in data["results"]] == ["SH-Z", "SH-A"]
        assert data["results"][0]["riskScore"] == 83.5
        assert (
            data["results"][1]["riskScore"] is None and data["results"][1]["manualReviewRequired"]
        )
        assert data["results"][1]["classification"] is None


def test_weather_disabled_is_structured_incomplete_not_low(client):
    response = client.post("/api/v1/risk/assess", json=synthetic_risk_request())
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["riskScore"] is None and data["classification"] is None
    assert data["manualReviewRequired"] and data["weather"] is None
    assert "WEATHER_DISABLED" in {issue["code"] for issue in data["dataQuality"]["issues"]}


def test_all_incomplete_rankings_are_separate_and_never_low_priority(client):
    response = client.post(
        "/api/v1/risk/rank", json=batch_body([synthetic_shelter("SH-Z"), synthetic_shelter("SH-A")])
    )
    data = response.json()["data"]
    assert response.status_code == 200 and data["ranked"] == []
    assert [item["shelterId"] for item in data["manualReview"]] == ["SH-A", "SH-Z"]
    assert all(item["riskScore"] is None for item in data["manualReview"])


def test_stale_cached_weather_is_preserved_through_risk_service():
    fail = False
    clock = SyntheticClock()

    def handler(_request):
        return httpx.Response(503) if fail else httpx.Response(200, json=synthetic_risk_weather())

    app = create_app(
        Settings(_env_file=None, weather_enabled=True, weather_max_retries=0),
        weather_transport=httpx.MockTransport(handler),
        weather_clock=clock,
    )
    with TestClient(app) as client:
        client.post("/api/v1/risk/assess", json=synthetic_risk_request())
        clock.advance(1801)
        fail = True
        response = client.post("/api/v1/risk/assess", json=synthetic_risk_request())
        data = response.json()["data"]
        assert response.status_code == 200 and data["riskScore"] == 83.5
        assert data["weather"]["isStale"] and data["weather"]["isCached"]
        assert data["weather"]["fallbackReason"] == "WEATHER_PROVIDER_UNAVAILABLE"
        assert data["weather"]["cacheAgeSeconds"] == 1801
        assert data["manualReviewRequired"] and data["provisional"]


def test_incoming_allocation_provenance_is_counted_once_and_not_added_to_summary():
    request = synthetic_risk_request()
    request["shelter"]["requirements"][0].update(
        {
            "confirmedIncomingQuantity": 30,
            "physicalShortage": 80,
            "netUnmetDemand": 50,
        }
    )
    request["confirmedIncoming"] = [
        {
            "allocationId": "AL-1",
            "organizationId": "NGO-DEMO-001",
            "shelterId": "SH-101",
            "collectionCentreId": "CC-1",
            "resourceType": "BLANKET",
            "quantity": 30,
            "status": "IN_TRANSIT",
            "deliveryId": "DL-1",
        }
    ]
    with TestClient(risk_app()) as client:
        data = client.post("/api/v1/risk/assess", json=request).json()["data"]
        assert data["resourceShortages"][0]["netUnmetDemand"] == 50
        assert data["components"]["shortage"]["score"] == 50
        assert data["resourceShortages"][0]["confirmedIncomingQuantity"] == 30
    assert request["shelter"]["risk"] == "Low"  # Input snapshot was not mutated.


@pytest.mark.parametrize(
    "case",
    [
        "bad_capacity",
        "negative_capacity",
        "fractional_occupancy",
        "bool_population",
        "negative_population",
        "vulnerable_exceeds",
        "bad_latitude",
        "nan_longitude",
        "invalid_resource",
        "negative_requirement",
        "duplicate_resource",
        "alias_mismatch",
        "wrong_organization",
        "bad_hours",
        "caller_weights",
        "caller_weather",
        "individual_records",
    ],
)
def test_invalid_single_requests_are_rejected_without_echoing_private_content(case):
    request = synthetic_risk_request()
    shelter = request["shelter"]
    if case == "bad_capacity":
        shelter["maxCapacity"] = 0
    elif case == "negative_capacity":
        shelter["maxCapacity"] = -1
    elif case == "fractional_occupancy":
        shelter["people"] = 1.5
    elif case == "bool_population":
        shelter["people"] = True
    elif case == "negative_population":
        shelter["people"] = -1
    elif case == "vulnerable_exceeds":
        shelter["vulnerablePopulation"] = 181
    elif case == "bad_latitude":
        shelter["lat"] = 91
    elif case == "nan_longitude":
        shelter["lng"] = "nan"
    elif case == "invalid_resource":
        shelter["requirements"][0]["resourceType"] = "SECRET"
    elif case == "negative_requirement":
        shelter["requirements"][0]["requiredQuantity"] = -1
    elif case == "duplicate_resource":
        shelter["requirements"].append(copy.deepcopy(shelter["requirements"][0]))
    elif case == "alias_mismatch":
        shelter["currentOccupancy"] = 1
    elif case == "wrong_organization":
        request["organizationId"] = "OTHER"
    elif case == "bad_hours":
        request["hours"] = 12
    elif case == "caller_weights":
        request["riskConfig"] = {"weights": {"temperature": "SECRET"}}
    elif case == "caller_weather":
        request["weather"] = {"source": "OPEN_METEO", "temperature": -10}
    elif case == "individual_records":
        shelter["individualMedicalRecords"] = ["SECRET"]
    with TestClient(risk_app()) as client:
        response = client.post("/api/v1/risk/assess", json=request)
        assert (
            response.status_code == 422 and response.json()["error"]["code"] == "VALIDATION_ERROR"
        )
        assert "SECRET" not in response.text and "traceback" not in response.text.lower()


@pytest.mark.parametrize(
    "case",
    [
        "empty",
        "too_many",
        "duplicate_ids",
        "foreign_shelter",
        "duplicate_allocation",
        "foreign_allocation",
        "unknown_destination",
    ],
)
def test_invalid_batch_scope_and_size(case):
    body = batch_body()
    if case == "empty":
        body["shelters"] = []
    elif case == "too_many":
        body["shelters"] = [synthetic_shelter(f"SH-{i}") for i in range(26)]
    elif case == "duplicate_ids":
        body["shelters"] *= 2
    elif case == "foreign_shelter":
        body["shelters"][0]["organizationId"] = "OTHER"
    else:
        item = {
            "allocationId": "AL-1",
            "organizationId": "NGO-DEMO-001",
            "shelterId": "SH-101",
            "collectionCentreId": "CC-1",
            "resourceType": "BLANKET",
            "quantity": 30,
            "status": "APPROVED",
        }
        body["confirmedIncoming"] = [item]
        if case == "duplicate_allocation":
            body["confirmedIncoming"] *= 2
        elif case == "foreign_allocation":
            item["organizationId"] = "OTHER"
        elif case == "unknown_destination":
            item["shelterId"] = "MISSING"
    with TestClient(risk_app()) as client:
        for path in ("batch", "rank"):
            assert client.post(f"/api/v1/risk/{path}", json=body).status_code == 422


def test_request_configuration_cannot_modify_server_settings():
    with TestClient(risk_app()) as client:
        before = client.get("/api/v1/risk/config").json()["data"]
        response = client.post(
            "/api/v1/risk/assess", json=synthetic_risk_request(weights={"temperature": 1})
        )
        assert response.status_code == 422
        after = client.get("/api/v1/risk/config").json()["data"]
        assert before == after and before["weights"] == {
            "temperature": 0.35,
            "shortage": 0.35,
            "vulnerability": 0.2,
            "occupancy": 0.1,
        }
        assert before["thresholds"] == {"moderate": 30, "high": 60, "critical": 80}
        assert "prototype" in before["assumptions"][0].lower()
        assert client.post("/api/v1/risk/config", json={}).status_code == 405


def test_server_owned_environment_configuration_and_safe_validation(monkeypatch):
    monkeypatch.setenv(
        "RISK_CONFIG", json.dumps({"temperature": {"warmBoundary": 15, "coldBoundary": -10}})
    )
    assert Settings(_env_file=None).risk_config.temperature.warm_boundary == 15
    monkeypatch.setenv("RISK_CONFIG", json.dumps({"weights": {"temperature": "SECRET"}}))
    with pytest.raises(RuntimeError) as error:
        load_settings()
    assert "risk_config" in str(error.value) and "SECRET" not in str(error.value)


@pytest.mark.parametrize("value", [0, -1, 26, "SECRET"])
def test_invalid_risk_batch_concurrency(monkeypatch, value):
    monkeypatch.setenv("RISK_BATCH_CONCURRENCY", str(value))
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


def test_malformed_json_and_cors_for_new_risk_routes():
    with TestClient(risk_app(cors_origins=["http://localhost:5173"])) as client:
        malformed = client.post(
            "/api/v1/risk/assess",
            content="{SECRET",
            headers={"Content-Type": "application/json", "Origin": "http://localhost:5173"},
        )
        assert malformed.status_code == 400 and "SECRET" not in malformed.text
        assert malformed.headers["access-control-allow-origin"] == "http://localhost:5173"
        denied = client.post(
            "/api/v1/risk/assess",
            json=synthetic_risk_request(),
            headers={"Origin": "https://untrusted.example"},
        )
        assert denied.status_code == 403


async def test_unstarted_risk_route_returns_safe_not_ready():
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=risk_app()), base_url="http://test"
    ) as client:
        response = await client.post("/api/v1/risk/assess", json=synthetic_risk_request())
        assert response.status_code == 503 and response.json()["error"]["code"] == "NOT_READY"


async def test_bounded_risk_service_concurrency_and_safe_empty_batch_state():
    # Reuse normalized synthetic data from the real weather adapter, without a network request.
    app = risk_app()
    async with app.router.lifespan_context(app):
        template = await app.state.weather_service.get(28.6139, 77.209, 24)
        active = peak = 0

        class StubWeather:
            async def get(self, _latitude, _longitude, _hours):
                nonlocal active, peak
                active += 1
                peak = max(peak, active)
                await asyncio.sleep(0)
                active -= 1
                return template.model_copy(deep=True)

        service = RiskService(StubWeather(), RiskConfig(), concurrency=3, clock=SyntheticClock())
        body = BatchRiskRequest.model_validate(
            batch_body([synthetic_shelter(f"SH-{i}") for i in range(25)])
        )
        result = await service.batch(body)
        assert result.scored_count == 25 and peak == 3
        assert [item.shelter_id for item in result.results] == [f"SH-{i}" for i in range(25)]


def test_missing_capacity_vulnerability_and_requirements_are_incomplete():
    shelter = synthetic_shelter(maxCapacity=None, vulnerablePopulation=None)
    del shelter["requirements"]
    with TestClient(risk_app()) as client:
        data = client.post(
            "/api/v1/risk/assess", json=synthetic_risk_request(shelter=shelter)
        ).json()["data"]
        assert data["riskScore"] is None and data["manualReviewRequired"]
        assert data["components"]["occupancy"]["score"] is None
        assert data["components"]["vulnerability"]["score"] is None
        assert data["components"]["shortage"]["score"] is None


def test_validated_risk_request_does_not_mutate_backend_snapshot():
    payload = synthetic_risk_request()
    before = copy.deepcopy(payload)
    SingleRiskRequest.model_validate(payload)
    assert payload == before
