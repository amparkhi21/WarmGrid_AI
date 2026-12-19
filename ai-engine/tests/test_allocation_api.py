"""Allocation HTTP, trusted-snapshot boundary and existing service integration."""

import copy
from datetime import timedelta

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings, load_settings
from app.main import create_app
from app.schemas.resources import ResourceType
from scripts.allocation_fixture import fixture_request, refresh_risk
from scripts.weather_fixture import FIXTURE_TIME, SyntheticClock, synthetic_payload


def allocation_app(*, trusted=True, transport=None, config=None, clock=None):
    return create_app(
        Settings(
            _env_file=None,
            weather_enabled=transport is not None,
            weather_max_retries=0,
            allocation_config=config or {"allowTrustedRiskSnapshots": trusted},
        ),
        weather_transport=transport,
        weather_clock=clock or SyntheticClock(),
    )


def single(body):
    body = copy.deepcopy(body)
    body["resourceType"] = body.pop("resourceTypes")[0]
    return body


def proposal(quantity=30, **changes):
    item = dict(
        shelterId="SH-000",
        collectionCentreId="CC-000",
        resourceType="BLANKET",
        quantity=quantity,
        requirementVersion=1,
        inventoryVersion=1,
    )
    item.update(changes)
    return item


def validate_body(*proposals):
    body = fixture_request((100,), (100,))
    body["proposedAllocations"] = list(proposals or [proposal()])
    return body


@pytest.mark.parametrize("path", ["batch", "recommend"])
def test_positive_allocation_uses_existing_risk_and_demand_contracts(path):
    body = fixture_request()
    if path == "recommend":
        body = single(body)
    before = copy.deepcopy(body)
    with TestClient(allocation_app()) as client:
        response = client.post(f"/api/v1/allocation/{path}", json=body)
        assert response.status_code == 200, response.text
        result = response.json()["data"]
        assert result["resourceSummaries"][0]["totalRecommendedAllocation"] == 150
        assert not result["planningOnly"] and not result["manualReview"]
        assert result["demandContext"][0]["riskContext"]["algorithmVersion"] == "winter-risk-v1.0.0"
        line = result["recommendations"][0]
        assert line["recommendationSource"] == "AI" and line["inventoryVersion"] == 1
        assert line["requirementVersion"] == 1 and line["requiresBackendRevalidation"]
        assert str(line["quantity"]) in line["explanation"] and line["steps"]
        assert response.headers["x-request-id"] and response.headers["cache-control"] == "no-store"
        assert client.post(f"/api/v1/allocation/{path}", json=body).json()["data"] == result
    assert body == before


def test_current_computed_risk_when_weather_disabled_requires_review():
    body = fixture_request()
    body["riskSnapshots"] = []
    with TestClient(allocation_app()) as client:
        result = client.post("/api/v1/allocation/batch", json=body).json()["data"]
    assert not result["recommendations"]
    assert result["demandContext"][0]["resources"][0]["currentNetDemand"] == 100
    assert "MISSING_WEATHER_EVIDENCE" in result["manualReview"][0]["reasons"]


def test_computed_synthetic_risk_keeps_demo_label_and_never_becomes_actionable():
    calls = []

    def transport(request):
        calls.append(request)
        return httpx.Response(200, json=synthetic_payload())

    body = fixture_request()
    body["riskSnapshots"] = []
    with TestClient(allocation_app(transport=httpx.MockTransport(transport))) as client:
        result = client.post("/api/v1/allocation/batch", json=body).json()["data"]
    assert len(calls) == 1  # existing weather singleflight/cache for identical coordinates
    assert not result["recommendations"]
    assert result["demandContext"][0]["riskContext"]["weather"]["isSynthetic"]
    assert result["snapshotMetadata"]["containsDemoData"] and result["planningOnly"]
    assert "STALE_OR_SYNTHETIC_WEATHER" in result["manualReview"][0]["reasons"]


def test_caller_risk_snapshots_are_disabled_by_default():
    with TestClient(allocation_app(trusted=False)) as client:
        result = client.post("/api/v1/allocation/batch", json=fixture_request()).json()["data"]
    assert not result["recommendations"]
    assert "TRUSTED_RISK_SNAPSHOTS_DISABLED" in result["manualReview"][0]["reasons"]


@pytest.mark.parametrize(
    ("field", "value", "reason"),
    [
        ("riskScore", 1.0, "RISK_SNAPSHOT_MISMATCH"),
        ("requirementVersion", 2, "RISK_SNAPSHOT_MISMATCH"),
        ("shelterVersion", 2, "RISK_SNAPSHOT_MISMATCH"),
        ("algorithmVersion", "unknown", "RISK_SNAPSHOT_MISMATCH"),
        ("classification", "LOW", "RISK_SNAPSHOT_MISMATCH"),
        (
            "calculatedAt",
            (FIXTURE_TIME - timedelta(seconds=901)).isoformat(),
            "RISK_TIMESTAMP_OUT_OF_RANGE",
        ),
    ],
)
def test_inconsistent_or_old_risk_snapshots_require_manual_review(field, value, reason):
    body = fixture_request((100,), (100,))
    body["riskSnapshots"][0][field] = value
    with TestClient(allocation_app()) as client:
        result = client.post("/api/v1/allocation/batch", json=body).json()["data"]
    assert not result["recommendations"]
    assert reason in result["manualReview"][0]["reasons"]


@pytest.mark.parametrize(
    ("field", "value", "reason"),
    [
        ("latitude", 0.0, "WEATHER_LOCATION_MISMATCH"),
        ("isSynthetic", True, "STALE_OR_SYNTHETIC_WEATHER"),
        ("isStale", True, "STALE_OR_SYNTHETIC_WEATHER"),
        ("source", "SYNTHETIC_FIXTURE", "STALE_OR_SYNTHETIC_WEATHER"),
        ("expiresAt", FIXTURE_TIME.isoformat(), "WEATHER_TIMESTAMP_OUT_OF_RANGE"),
        (
            "observedAt",
            (FIXTURE_TIME + timedelta(seconds=1)).isoformat(),
            "WEATHER_TIMESTAMP_OUT_OF_RANGE",
        ),
        (
            "analyzedAt",
            (FIXTURE_TIME - timedelta(seconds=901)).isoformat(),
            "WEATHER_TIMESTAMP_OUT_OF_RANGE",
        ),
        ("windowEnd", FIXTURE_TIME.isoformat(), "WEATHER_WINDOW_INCOMPLETE"),
    ],
)
def test_weather_snapshot_integrity(field, value, reason):
    body = fixture_request((100,), (100,))
    body["riskSnapshots"][0]["weather"][field] = value
    with TestClient(allocation_app()) as client:
        result = client.post("/api/v1/allocation/batch", json=body).json()["data"]
    assert not result["recommendations"]
    assert reason in result["manualReview"][0]["reasons"]


@pytest.mark.parametrize(
    ("entity", "field", "value"),
    [
        ("shelters", "lat", None),
        ("shelters", "lat", 91.0),
        ("collectionCentres", "lng", 181.0),
        ("collectionCentres", "lat", "28.0"),
        ("inventory", "availableQuantity", -1),
        ("inventory", "availableQuantity", 1.5),
        ("inventory", "availableQuantity", True),
        ("inventory", "receivedQuantity", 999),
        ("inventory", "id", "invalid"),
        ("inventory", "resourceType", "FOOD"),
        ("shelters", "organizationId", "OTHER"),
        ("collectionCentres", "organizationId", "OTHER"),
        ("inventory", "organizationId", "OTHER"),
        ("inventory", "collectionCentreId", "UNKNOWN"),
        ("riskSnapshots", "organizationId", "OTHER"),
        ("riskSnapshots", "shelterId", "UNKNOWN"),
    ],
)
def test_invalid_contract_data_returns_safe_422(entity, field, value):
    body = fixture_request((100,), (100,))
    body[entity][0][field] = value
    with TestClient(allocation_app()) as client:
        response = client.post("/api/v1/allocation/batch", json=body)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert "input" not in response.json()["error"]


@pytest.mark.parametrize(
    "entity", ["shelters", "collectionCentres", "inventory", "riskSnapshots", "resourceTypes"]
)
def test_duplicate_entities_rejected(entity):
    body = fixture_request((100,), (100,))
    body[entity].append(copy.deepcopy(body[entity][0]))
    with TestClient(allocation_app()) as client:
        assert client.post("/api/v1/allocation/batch", json=body).status_code == 422


def test_duplicate_incoming_and_foreign_centres_rejected():
    body = fixture_request((100,), (100,))
    incoming = dict(
        allocationId="AL-1",
        organizationId="NGO-DEMO-001",
        shelterId="SH-000",
        collectionCentreId="CC-000",
        resourceType="BLANKET",
        quantity=20,
        status="APPROVED",
    )
    with TestClient(allocation_app()) as client:
        body["confirmedIncoming"] = [incoming, incoming]
        assert client.post("/api/v1/allocation/batch", json=body).status_code == 422
        body["confirmedIncoming"] = [{**incoming, "collectionCentreId": "UNKNOWN"}]
        assert client.post("/api/v1/allocation/batch", json=body).status_code == 422


@pytest.mark.parametrize("entity", ["shelters", "inventory", "collectionCentres"])
def test_missing_coordinates_or_versions_are_explicit(entity):
    body = fixture_request((100,), (100,))
    with TestClient(allocation_app()) as client:
        if entity == "collectionCentres":
            del body[entity][0]["lat"]
            assert client.post("/api/v1/allocation/batch", json=body).status_code == 422
        else:
            body[entity][0]["version"] = None
            result = client.post("/api/v1/allocation/batch", json=body).json()["data"]
            assert not result["recommendations"] and result["manualReview"]


def test_missing_requirements_or_incoming_are_not_assumed_zero():
    body = fixture_request((100,), (100,), (ResourceType.JACKET,))
    body["shelters"][0]["requirements"] = []
    body["confirmedIncoming"] = None
    refresh_risk(body)
    with TestClient(allocation_app()) as client:
        result = client.post("/api/v1/allocation/batch", json=body).json()["data"]
    assert not result["recommendations"]
    assert result["resourceSummaries"][0]["totalVerifiedNetDemand"] is None
    assert result["unfulfilledDemand"][0]["initialNetDemand"] is None


def test_all_four_endpoints_config_and_lifecycle_readiness():
    app = allocation_app()
    assert app.state.allocation_service is None
    with TestClient(app) as client:
        config = client.get("/api/v1/allocation/config").json()["data"]
        assert config["weights"] == dict(risk=0.6, demand=0.25, proximity=0.15)
        assert config["fairnessTargetRatio"] == 0.2
        assert client.get("/api/v1/ready").json()["data"]["capabilities"][
            "allocationRecommendations"
        ]["implemented"]
        assert client.post("/api/v1/allocation/validate", json=validate_body()).json()["data"][
            "valid"
        ]
        app.state.allocation_service = None
        assert client.post("/api/v1/allocation/batch", json=fixture_request()).status_code == 503
    assert app.state.allocation_service is None


@pytest.mark.parametrize(
    "change,code",
    [
        (dict(shelterId="UNKNOWN"), "UNKNOWN_SHELTER_OR_RESOURCE"),
        (dict(collectionCentreId="UNKNOWN"), "UNKNOWN_CENTRE_INVENTORY_OR_RESOURCE"),
        (dict(resourceType="JACKET"), "UNKNOWN_SHELTER_OR_RESOURCE"),
        (dict(requirementVersion=2), "REQUIREMENT_VERSION_MISMATCH"),
        (dict(inventoryVersion=2), "INVENTORY_VERSION_MISMATCH"),
    ],
)
def test_proposal_validation_explains_bad_references_and_versions(change, code):
    with TestClient(allocation_app()) as client:
        result = client.post(
            "/api/v1/allocation/validate", json=validate_body(proposal(**change))
        ).json()["data"]
    assert not result["valid"] and code in {v["code"] for v in result["violations"]}
    assert result["checksSuppliedSnapshotOnly"] and result["requiresBackendRevalidation"]


def test_duplicate_proposals_checked_in_aggregate_against_both_ledgers():
    with TestClient(allocation_app()) as client:
        result = client.post(
            "/api/v1/allocation/validate", json=validate_body(proposal(60), proposal(60))
        ).json()["data"]
    assert not result["valid"]
    assert {v["code"] for v in result["violations"]} == {
        "AGGREGATE_DEMAND_EXCEEDED",
        "AGGREGATE_STOCK_EXCEEDED",
    }


@pytest.mark.parametrize("quantity", [0, -1, True, 1.5, 1_000_001])
def test_proposal_physical_quantity_and_backend_limit(quantity):
    with TestClient(allocation_app()) as client:
        assert (
            client.post(
                "/api/v1/allocation/validate", json=validate_body(proposal(quantity))
            ).status_code
            == 422
        )


def test_demo_and_projected_recommendations_are_planning_only_and_cannot_validate():
    body = fixture_request((100,), (500,), demo=True)
    body["demandMode"] = "PROJECTED"
    body["plans"] = [
        dict(
            shelterId="SH-000",
            futureRequirements=[
                dict(
                    resourceType="BLANKET",
                    requiredQuantity=200,
                    effectiveAt=(FIXTURE_TIME + timedelta(hours=1)).isoformat(),
                    authorizationReference="AUTH-1",
                    source="APPROVED_TEST_PLAN",
                )
            ],
        )
    ]
    refresh_risk(body)
    with TestClient(allocation_app()) as client:
        result = client.post("/api/v1/allocation/batch", json=body).json()["data"]
        assert result["planningOnly"] and result["snapshotMetadata"]["containsDemoData"]
        assert result["resourceSummaries"][0]["totalVerifiedNetDemand"] == 100
        assert result["resourceSummaries"][0]["totalPlanDemand"] == 200
        assert result["recommendations"][0]["quantity"] == 200
        assert result["recommendations"][0]["planningOnly"]
        body["proposedAllocations"] = [proposal()]
        result = client.post("/api/v1/allocation/validate", json=body).json()["data"]
    assert not result["valid"] and result["violations"][0]["code"] == "PLANNING_ONLY"


def test_inactive_or_stale_proposals_are_invalid():
    body = validate_body()
    body["snapshotGeneratedAt"] = (FIXTURE_TIME - timedelta(seconds=901)).isoformat()
    with TestClient(allocation_app()) as client:
        result = client.post("/api/v1/allocation/validate", json=body).json()["data"]
    assert {v["code"] for v in result["violations"]} == {
        "INELIGIBLE_SHELTER",
        "INELIGIBLE_INVENTORY",
    }


def test_configurable_limits_and_env_policy(monkeypatch):
    monkeypatch.setenv(
        "ALLOCATION_CONFIG", '{"weights":{"risk":0.5,"demand":0.3,"proximity":0.2},"maxShelters":1}'
    )
    settings = load_settings()
    assert settings.allocation_config.weights.risk == 0.5
    with TestClient(allocation_app(config=settings.allocation_config)) as client:
        response = client.post("/api/v1/allocation/batch", json=fixture_request())
        assert response.status_code == 422
        assert response.json()["error"]["code"] == "INVALID_ALLOCATION_INPUT"


def test_empty_shelter_and_absent_requirement_version_require_review():
    body = fixture_request((100,), (100,))
    shelter = body["shelters"][0]
    shelter.update(people=0, currentOccupancy=0, vulnerablePopulation=0, requirementVersion=None)
    refresh_risk(body)
    with TestClient(allocation_app()) as client:
        result = client.post("/api/v1/allocation/batch", json=body).json()["data"]
    assert not result["recommendations"]
    assert {"EMPTY_SHELTER", "MISSING_REQUIREMENT_VERSION"}.issubset(
        result["manualReview"][0]["reasons"]
    )


def test_incoming_already_delivered_is_never_credited_twice():
    body = fixture_request((100,), (100,))
    shelter = body["shelters"][0]
    shelter["received"] = shelter["requirements"][0]["availableQuantity"] = 20
    shelter["requirements"][0]["confirmedIncomingQuantity"] = 0
    body["confirmedIncoming"] = [
        dict(
            allocationId="AL-1",
            organizationId="NGO-DEMO-001",
            shelterId="SH-000",
            collectionCentreId="CC-000",
            resourceType="BLANKET",
            quantity=20,
            status="IN_TRANSIT",
            deliveryStatus="DELIVERED",
            alreadyIncludedInAvailable=True,
        )
    ]
    refresh_risk(body)
    with TestClient(allocation_app()) as client:
        result = client.post("/api/v1/allocation/batch", json=body).json()["data"]
    assert result["resourceSummaries"][0]["totalRecommendedAllocation"] == 80


@pytest.mark.parametrize("status", ["APPROVED", "RESERVED", "IN_TRANSIT"])
def test_active_incoming_is_credited_once_by_service(status):
    body = fixture_request((100,), (100,))
    body["shelters"][0]["received"] = 20
    body["shelters"][0]["requirements"][0].update(
        availableQuantity=20, confirmedIncomingQuantity=50
    )
    body["confirmedIncoming"] = [
        dict(
            allocationId="AL-1",
            organizationId="NGO-DEMO-001",
            shelterId="SH-000",
            collectionCentreId="CC-000",
            resourceType="BLANKET",
            quantity=50,
            status=status,
        )
    ]
    refresh_risk(body)
    with TestClient(allocation_app()) as client:
        result = client.post("/api/v1/allocation/batch", json=body).json()["data"]
    assert result["resourceSummaries"][0]["totalRecommendedAllocation"] == 30


def test_mixed_supplied_and_computed_risk_preserves_scope_and_partial_results():
    body = fixture_request((100, 100), (200,))
    body["riskSnapshots"] = body["riskSnapshots"][:1]
    with TestClient(allocation_app()) as client:
        result = client.post("/api/v1/allocation/batch", json=body).json()["data"]
    assert {r["shelterId"] for r in result["recommendations"]} == {"SH-000"}
    assert result["resourceSummaries"][0]["manualReviewShelters"] == ["SH-001"]


@pytest.mark.parametrize(
    "kind", ["duplicate_plan", "unknown_plan", "unsafe_supply", "unsafe_demand"]
)
def test_plan_identity_and_safe_aggregate_boundaries(kind):
    body = fixture_request((100, 100), (100, 100))
    if kind == "duplicate_plan":
        body["plans"] = [dict(shelterId="SH-000")] * 2
    elif kind == "unknown_plan":
        body["plans"] = [dict(shelterId="UNKNOWN")]
    elif kind == "unsafe_supply":
        for bucket in body["inventory"]:
            bucket["availableQuantity"] = bucket["receivedQuantity"] = 2**53 - 1
    else:
        for shelter in body["shelters"]:
            shelter["needed"] = shelter["requirements"][0]["requiredQuantity"] = 2**53 - 1
    with TestClient(allocation_app()) as client:
        assert client.post("/api/v1/allocation/batch", json=body).status_code == 422


def test_cross_line_demand_and_stock_checks_are_independent():
    with TestClient(allocation_app()) as client:
        for demands, supplies, second, code in [
            ((100, 100), (100,), dict(shelterId="SH-001"), "AGGREGATE_STOCK_EXCEEDED"),
            ((100,), (100, 100), dict(collectionCentreId="CC-001"), "AGGREGATE_DEMAND_EXCEEDED"),
        ]:
            body = fixture_request(demands, supplies)
            body["proposedAllocations"] = [proposal(80), proposal(80, **second)]
            result = client.post("/api/v1/allocation/validate", json=body).json()["data"]
            assert {v["code"] for v in result["violations"]} == {code}


def test_projected_and_demo_are_independent_planning_restrictions():
    with TestClient(allocation_app()) as client:
        for demo, mode in [(True, "CURRENT"), (False, "PROJECTED")]:
            body = fixture_request((100,), (200,), demo=demo)
            body["demandMode"] = mode
            refresh_risk(body)
            result = client.post("/api/v1/allocation/batch", json=body).json()["data"]
            assert result["planningOnly"] and result["recommendations"][0]["planningOnly"]
            assert result["snapshotMetadata"]["containsDemoData"] == demo
