"""Offline API, weather/risk reuse and backend-compatible demand contract tests."""

import copy
import json
from datetime import timedelta

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings, load_settings
from app.main import create_app
from scripts.demand_fixture import synthetic_demand_request, synthetic_projection
from scripts.risk_fixture import synthetic_risk_weather
from scripts.weather_fixture import FIXTURE_TIME, SyntheticClock


def demand_app(handler=None, policy=None):
    config = policy or {"policies": [{"resourceType": "BLANKET", "perPerson": 1}]}
    return create_app(
        Settings(_env_file=None, weather_enabled=True, weather_max_retries=0, demand_config=config),
        weather_transport=httpx.MockTransport(
            handler or (lambda _: httpx.Response(200, json=synthetic_risk_weather()))
        ),
        weather_clock=SyntheticClock(),
    )


def batch_request(body=None, second=None):
    body = body or synthetic_demand_request()
    result = {
        key: body[key] for key in ("organizationId", "confirmedIncoming", "forecastHours", "asOf")
    }
    result["shelters"] = [body["shelter"]]
    if body.get("projection"):
        result["plans"] = [{"shelterId": body["shelter"]["id"], "projection": body["projection"]}]
    if second is not None:
        result["shelters"].append(second)
    return result


def test_current_estimate_works_with_weather_disabled_and_is_not_risk_multiplied(client):
    response = client.post("/api/v1/demand/estimate", json=synthetic_demand_request())
    assert response.status_code == 200
    data = response.json()["data"]
    row = data["resources"][0]
    assert row["currentRequired"] == 100 and row["availableQuantity"] == 40
    assert row["confirmedIncoming"] == 20 and row["physicalShortage"] == 60
    assert row["currentNetDemand"] == 40 and row["surplusQuantity"] == 0
    assert data["dataQuality"]["state"] == "VERIFIED" and data["riskContext"]["riskScore"] is None
    assert row["weatherBufferStatus"] == "DISABLED" and row["weatherBufferQuantity"] == 0
    assert response.headers["x-request-id"] and data["advisoryOnly"]


@pytest.mark.parametrize("hours", [24, 48])
def test_forecast_uses_explicit_population_plan_and_policy(hours):
    body = synthetic_demand_request(hours)
    body["projection"] = synthetic_projection(hours)
    before = copy.deepcopy(body)
    with TestClient(demand_app()) as client:
        response = client.post("/api/v1/demand/forecast", json=body)
        assert response.status_code == 200
        data = response.json()["data"]
        assert data["forecastHours"] == hours and data["projectedOccupancy"] == 120
        assert data["isOverCapacity"] and data["projectionSource"] == "EXPLICIT_INPUT"
        row = data["resources"][0]
        assert row["currentNetDemand"] == 40 and row["projectedNetDemand"] == 60
        assert row["additionalProjectedDemand"] == 20 and row["projectedAvailable"] == 40
        assert row["currentSeverity"] == "MODERATE" and row["projectedSeverity"] == "HIGH"
        assert data["riskContext"]["weather"]["isSynthetic"]
        assert data["algorithmVersion"] == "resource-demand-v1.0.0"
    assert body == before


def test_demand_risk_and_weather_routes_share_one_provider_fetch():
    calls = 0

    def handler(_request):
        nonlocal calls
        calls += 1
        return httpx.Response(200, json=synthetic_risk_weather())

    with TestClient(demand_app(handler)) as client:
        assert (
            client.get(
                "/api/v1/weather/forecast?latitude=28.6139&longitude=77.209&hours=24"
            ).status_code
            == 200
        )
        request = batch_request()
        request["confirmedIncoming"] = []
        request["shelters"] = [
            dict(request["shelters"][0], id=f"SH-{index}") for index in range(25)
        ]
        response = client.post("/api/v1/demand/batch", json=request)
        assert response.status_code == 200 and response.json()["data"]["estimatedCount"] == 25
        assert [item["shelterId"] for item in response.json()["data"]["results"]] == [
            f"SH-{index}" for index in range(25)
        ]
        assert calls == 1


def test_partial_snapshot_keeps_other_shelter_and_summary_totals_honest():
    body = synthetic_demand_request()
    second = copy.deepcopy(body["shelter"])
    second["id"] = "SH-102"
    second["requirements"].pop(1)
    request = batch_request(body, second)
    with TestClient(demand_app()) as client:
        data = client.post("/api/v1/demand/batch", json=request).json()["data"]
        assert data["partial"] and data["estimatedCount"] == data["incompleteCount"] == 1
        assert [item["shelterId"] for item in data["results"]] == ["SH-101", "SH-102"]
        assert data["results"][0]["resources"][0]["currentNetDemand"] == 40
        assert data["results"][1]["resources"][1]["currentNetDemand"] is None
        summary = client.post("/api/v1/demand/summary", json=request).json()["data"]
        assert summary["totals"][0]["currentNetDemand"] == 100
        assert summary["totals"][1]["currentNetDemand"] is None
        assert summary["totals"][1]["missingCurrentShelters"] == ["SH-102"]


@pytest.mark.parametrize("failure", ["timeout", "unavailable", "invalid", "rate_limit"])
def test_weather_failures_do_not_erase_base_demand(failure):
    def handler(request):
        if failure == "timeout":
            raise httpx.ReadTimeout("SECRET", request=request)
        if failure == "invalid":
            return httpx.Response(200, text="SECRET")
        return httpx.Response(429 if failure == "rate_limit" else 503, text="SECRET")

    policy = {
        "policies": [
            {
                "resourceType": "BLANKET",
                "perPerson": 1,
                "weatherBuffer": {"enabled": True, "ratio": 0.1},
            }
        ]
    }
    body = synthetic_demand_request(24)
    body["projection"] = synthetic_projection()
    with TestClient(demand_app(handler, policy)) as client:
        response = client.post("/api/v1/demand/forecast", json=body)
        assert response.status_code == 200 and "SECRET" not in response.text
        row = response.json()["data"]["resources"][0]
        assert row["currentNetDemand"] == 40 and row["projectedNetDemand"] == 60
        assert (
            row["weatherAdjustedNetDemand"] is None and row["weatherBufferStatus"] == "UNAVAILABLE"
        )


def test_weather_buffer_is_explicit_separate_and_provisionally_labelled():
    config = {
        "policies": [
            {
                "resourceType": "BLANKET",
                "perPerson": 1,
                "weatherBuffer": {"enabled": True, "ratio": 0.1},
            }
        ]
    }
    body = synthetic_demand_request(24)
    body["projection"] = synthetic_projection()
    with TestClient(demand_app(policy=config)) as client:
        row = client.post("/api/v1/demand/forecast", json=body).json()["data"]["resources"][0]
        assert row["projectedRequired"] == 120 and row["currentRequired"] == 100
        assert row["weatherAdjustedRequired"] == 132 and row["weatherAdjustedNetDemand"] == 72
        assert row["weatherBufferProvisional"]


@pytest.mark.parametrize(
    "case",
    [
        "negative_quantity",
        "bool_quantity",
        "invalid_capacity",
        "invalid_occupancy",
        "invalid_resource",
        "duplicate_resource",
        "invalid_horizon",
        "naive_arrival",
        "invalid_arrival",
        "wrong_org",
        "duplicate_allocation",
        "unknown_shelter",
        "duplicate_future",
        "missing_authorization",
        "late_future_requirement",
        "projection_wrong_current",
        "negative_projection",
        "inconsistent_projection",
        "projection_wrong_hours",
        "projection_future_generated",
        "projection_missing_source",
        "projection_no_input",
        "caller_policy",
        "caller_weather",
        "current_with_projection",
    ],
)
def test_invalid_demand_requests_are_safe_422(case):
    body = synthetic_demand_request(24)
    body["projection"] = synthetic_projection()
    future = {
        "resourceType": "BLANKET",
        "requiredQuantity": 50,
        "effectiveAt": (FIXTURE_TIME + timedelta(hours=12)).isoformat(),
        "authorizationReference": "AUTH-1",
        "source": "NGO_APPROVAL",
    }
    if case == "negative_quantity":
        body["shelter"]["needed"] = -1
    elif case == "bool_quantity":
        body["confirmedIncoming"][0]["quantity"] = True
    elif case == "invalid_capacity":
        body["shelter"]["maxCapacity"] = 0
    elif case == "invalid_occupancy":
        body["shelter"]["people"] = 1.5
    elif case == "invalid_resource":
        body["confirmedIncoming"][0]["resourceType"] = "SECRET"
    elif case == "duplicate_resource":
        body["shelter"]["requirements"].append(copy.deepcopy(body["shelter"]["requirements"][0]))
    elif case == "invalid_horizon":
        body["forecastHours"] = 12
    elif case == "naive_arrival":
        body["confirmedIncoming"][0]["expectedArrivalAt"] = "2026-12-18T11:00:00"
    elif case == "invalid_arrival":
        body["confirmedIncoming"][0]["expectedArrivalAt"] = "SECRET"
    elif case == "wrong_org":
        body["organizationId"] = "OTHER"
    elif case == "duplicate_allocation":
        body["confirmedIncoming"] *= 2
    elif case == "unknown_shelter":
        body["confirmedIncoming"][0]["shelterId"] = "MISSING"
    elif case == "duplicate_future":
        body["futureRequirements"] = [future, future]
    elif case == "missing_authorization":
        future.pop("authorizationReference")
        body["futureRequirements"] = [future]
    elif case == "late_future_requirement":
        future["effectiveAt"] = (FIXTURE_TIME + timedelta(hours=25)).isoformat()
        body["futureRequirements"] = [future]
    elif case == "projection_wrong_current":
        body["projection"]["currentOccupancy"] = 1
    elif case == "negative_projection":
        body["projection"]["expectedDepartures"] = 200
    elif case == "inconsistent_projection":
        body["projection"]["projectedOccupancy"] = 130
    elif case == "projection_wrong_hours":
        body["projection"]["forecastHours"] = 48
    elif case == "projection_future_generated":
        body["projection"]["generatedAt"] = (FIXTURE_TIME + timedelta(seconds=1)).isoformat()
    elif case == "projection_missing_source":
        body["projection"].pop("source")
    elif case == "projection_no_input":
        for field in ("expectedArrivals", "expectedDepartures", "projectedOccupancy"):
            body["projection"].pop(field)
    elif case == "caller_policy":
        body["demandConfig"] = {"policies": "SECRET"}
    elif case == "caller_weather":
        body["weather"] = {"source": "OPEN_METEO"}
    elif case == "current_with_projection":
        body["forecastHours"] = 0
    with TestClient(demand_app()) as client:
        response = client.post("/api/v1/demand/estimate", json=body)
        assert response.status_code == 422 and "SECRET" not in response.text


@pytest.mark.parametrize(
    "case", ["empty", "too_many", "duplicate_shelters", "duplicate_plans", "unknown_plan"]
)
def test_batch_limits_and_plan_scope(case):
    request = batch_request()
    if case == "empty":
        request["shelters"] = []
    elif case == "too_many":
        request["shelters"] *= 26
    elif case == "duplicate_shelters":
        request["shelters"] *= 2
    elif case == "duplicate_plans":
        request["plans"] = [{"shelterId": "SH-101"}] * 2
    elif case == "unknown_plan":
        request["plans"] = [{"shelterId": "MISSING"}]
    with TestClient(demand_app()) as client:
        assert client.post("/api/v1/demand/batch", json=request).status_code == 422


def test_projection_validation_when_server_clock_supplies_as_of():
    body = synthetic_demand_request(24)
    body.pop("asOf")
    body["projection"] = synthetic_projection(generatedAt="2099-01-01T00:00:00Z")
    with TestClient(demand_app()) as client:
        response = client.post("/api/v1/demand/forecast", json=body)
        assert (
            response.status_code == 422
            and response.json()["error"]["code"] == "INVALID_DEMAND_INPUT"
        )


def test_explicit_only_and_flow_only_projections_and_timezone_offsets():
    for mode in ("explicit", "flow"):
        body = synthetic_demand_request(24)
        body["projection"] = synthetic_projection()
        if mode == "explicit":
            body["projection"].pop("expectedArrivals")
            body["projection"].pop("expectedDepartures")
        else:
            body["projection"].pop("projectedOccupancy")
        body["confirmedIncoming"][0]["expectedArrivalAt"] = "2026-12-19T04:00:00+05:30"
        with TestClient(demand_app()) as client:
            data = client.post("/api/v1/demand/forecast", json=body).json()["data"]
            assert (
                data["projectedOccupancy"] == 120
                and data["resources"][0]["eligibleIncomingQuantity"] == 20
            )


def test_readonly_config_and_server_environment(monkeypatch, client):
    before = client.get("/api/v1/demand/config").json()["data"]
    assert before["policies"] == [] and "risk" in before["assumptions"][-1].lower()
    assert client.post("/api/v1/demand/config", json={}).status_code == 405
    assert (
        client.post(
            "/api/v1/demand/estimate", json=dict(synthetic_demand_request(), policies=[])
        ).status_code
        == 422
    )
    assert client.get("/api/v1/demand/config").json()["data"] == before
    monkeypatch.setenv(
        "DEMAND_CONFIG", json.dumps({"policies": [{"resourceType": "BLANKET", "perPerson": 0.5}]})
    )
    assert Settings(_env_file=None).demand_config.policies[0].per_person == 0.5
    monkeypatch.setenv("DEMAND_CONFIG", json.dumps({"policies": [{"resourceType": "SECRET"}]}))
    with pytest.raises(RuntimeError) as error:
        load_settings()
    assert "demand_config" in str(error.value) and "SECRET" not in str(error.value)


def test_unauthenticated_origins_and_malformed_json_keep_safe_envelopes():
    app = demand_app()
    with TestClient(app) as client:
        response = client.post(
            "/api/v1/demand/estimate",
            content="{SECRET",
            headers={"Content-Type": "application/json"},
        )
        assert response.status_code == 400 and "SECRET" not in response.text
        assert (
            client.post(
                "/api/v1/demand/estimate",
                json=synthetic_demand_request(),
                headers={"Origin": "https://untrusted.example"},
            ).status_code
            == 403
        )


async def test_unstarted_demand_service_returns_safe_not_ready():
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=demand_app()), base_url="http://test"
    ) as client:
        response = await client.post("/api/v1/demand/estimate", json=synthetic_demand_request())
        assert response.status_code == 503 and response.json()["error"]["code"] == "NOT_READY"


def test_demand_readiness_is_available_for_current_demand_without_weather(client):
    capability = client.get("/api/v1/ready").json()["data"]["capabilities"]["demandEstimation"]
    assert capability == {"configured": True, "implemented": True, "operational": True}
