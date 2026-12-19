"""Backend-compatible API, work integrity, privacy and frozen-weather integration."""

import copy
from datetime import timedelta

import boto3
import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings, load_settings
from app.main import create_app
from scripts.reallocation_fixture import (
    proposed_request,
    reallocation_snapshot,
    recommend_request,
)
from scripts.weather_fixture import FIXTURE_TIME, SyntheticClock, synthetic_payload


def application(*, config=None, transport=None, clock=None):
    return create_app(
        Settings(
            _env_file=None,
            log_level="CRITICAL",
            weather_enabled=transport is not None,
            weather_max_retries=0,
            reallocation_config=config or {},
        ),
        weather_transport=transport,
        weather_clock=clock or SyntheticClock(),
    )


def checked(response, status=200):
    assert response.status_code == status, response.text
    assert response.headers["x-request-id"] and response.headers["cache-control"] == "no-store"
    return response.json()["data"] if status == 200 else response.json()


def add_commitment(
    source, *, target="SH-001", quantity=20, allocation_id="AL-OTHER", delivery_id="DL-OTHER"
):
    allocation = copy.deepcopy(source["allocations"][0])
    allocation.update(
        id=allocation_id,
        shelterId=target,
        quantity=quantity,
        status="APPROVED",
        requirementVersion=1,
        deliveryId=delivery_id,
    )
    delivery = copy.deepcopy(source["deliveries"][0])
    delivery.update(
        deliveryId=delivery_id,
        allocationId=allocation_id,
        shelterId=target,
        quantity=quantity,
        status="PENDING",
        requirementVersion=1,
        custodyStatus="AT_CENTRE",
    )
    delivery["currentDestination"]["id"] = target
    source["allocations"].append(allocation)
    source["deliveries"].append(delivery)
    source["inventory"][0]["reservedQuantity"] += quantity
    source["inventory"][0]["receivedQuantity"] += quantity


def test_positive_recommendation_envelope_exact_node_payload_and_determinism():
    body = recommend_request()
    before = copy.deepcopy(body)
    with TestClient(application()) as client:
        result = checked(client.post("/api/v1/reallocation/recommend", json=body))
        assert result["recommendationStatus"] == "REASSIGNMENT_RECOMMENDED"
        assert result["recommendedShelterId"] == "SH-001" and result["quantity"] == 50
        assert set(result["proposedReassignment"]) == {
            "version",
            "destinationRevision",
            "allocationVersion",
            "shelterId",
            "requirementVersion",
            "reason",
        }
        assert result["proposedReassignment"]["requirementVersion"] == 1
        assert len(result["proposedReassignment"]["reason"]) <= 1000
        assert result["manualReviewRequired"] and result["requiresAdminApproval"]
        assert result["recommendationOnly"] and not result["grantsExecutionPermission"]
        assert result["planningOnly"] and result["snapshotMetadata"]["demonstrationOnly"]
        assert result["priorityBreakdown"]["proximityContribution"] == 0
        assert "SH-002" in result["explanation"] and "SH-003" in result["explanation"]
        assert result == checked(client.post("/api/v1/reallocation/recommend", json=body))
    assert body == before


def test_five_endpoints_lifecycle_config_and_readiness():
    app = application()
    assert app.state.reallocation_service is None
    with TestClient(app) as client:
        config = checked(client.get("/api/v1/reallocation/config"))
        assert config["config"]["weights"] == dict(risk=0.5, demand=0.3, proximity=0.2)
        assert config["eligibleDeliveryStates"] == ["PENDING", "CLAIMED", "PICKED_UP", "IN_TRANSIT"]
        assert "FAILED" in config["excludedDeliveryStates"]
        assert checked(client.get("/api/v1/ready"))["capabilities"]["reallocationRecommendations"][
            "implemented"
        ]
        source = reallocation_snapshot((0, 60), (50, 50))
        batch = checked(
            client.post(
                "/api/v1/reallocation/batch",
                json=dict(snapshot=source, deliveryIds=["DL-001", "DL-000"]),
            )
        )
        assert batch["processingOrder"] == ["DL-000", "DL-001"]
        assert (
            len([r for r in batch["recommendations"] if r["recommendedShelterId"] == "SH-001"]) == 1
        )
        assert checked(client.post("/api/v1/reallocation/validate", json=proposed_request()))[
            "valid"
        ]
        simulation = checked(client.post("/api/v1/reallocation/simulate", json=proposed_request()))
        assert simulation["valid"] and simulation["simulation"]["simulationOnly"]
        app.state.reallocation_service = None
        checked(client.post("/api/v1/reallocation/recommend", json=recommend_request()), 503)
    assert app.state.reallocation_service is None


@pytest.mark.parametrize("state", ["PENDING", "CLAIMED", "PICKED_UP", "IN_TRANSIT"])
def test_backend_eligible_state_allocation_pairs(state):
    with TestClient(application()) as client:
        result = checked(
            client.post(
                "/api/v1/reallocation/recommend",
                json=recommend_request(reallocation_snapshot(status=state)),
            )
        )
    assert result["recommendationStatus"] == "REASSIGNMENT_RECOMMENDED"
    assert (
        result["simulation"]["deliveryStatusBefore"]
        == result["simulation"]["deliveryStatusAfter"]
        == state
    )
    assert result["distanceOrigin"]["kind"] == (
        "COLLECTION_CENTRE_BEFORE_PICKUP" if state in {"PENDING", "CLAIMED"} else "UNAVAILABLE"
    )


@pytest.mark.parametrize("state", ["DELIVERED", "CANCELLED", "RETURNED", "FAILED"])
def test_backend_ineligible_states_never_generate_a_payload(state):
    with TestClient(application()) as client:
        result = checked(
            client.post(
                "/api/v1/reallocation/recommend",
                json=recommend_request(reallocation_snapshot(status=state)),
            )
        )
    assert result["proposedReassignment"] is None and result["simulation"] is None
    assert result["manualReviewRequired"]
    if state == "FAILED":
        assert "FAILED_REQUIRES_PHYSICAL_RETURN_WORKFLOW" in result["reasons"]


@pytest.mark.parametrize("status", ["PROPOSED", "REJECTED", "DELIVERED", "CANCELLED", "APPROVED"])
def test_in_transit_delivery_cannot_use_an_ineligible_linked_allocation(status):
    body = recommend_request()
    body["snapshot"]["allocations"][0]["status"] = status
    with TestClient(application()) as client:
        result = checked(client.post("/api/v1/reallocation/recommend", json=body))
    assert (
        "ALLOCATION_STATE_NOT_ELIGIBLE" in result["reasons"]
        and result["proposedReassignment"] is None
    )


@pytest.mark.parametrize(
    "field,value,code",
    [
        ("allocationVersion", 2, "STALE_ALLOCATION_VERSION"),
        ("requirementVersion", 3, "CAPTURED_REQUIREMENT_VERSION_MISMATCH"),
        ("destinationRevision", None, "MISSING_DELIVERY_VERSION_METADATA"),
        ("allocationVersion", None, "MISSING_DELIVERY_VERSION_METADATA"),
        ("custodyStatus", "AT_CENTRE", "CUSTODY_STATE_MISMATCH"),
        ("hasAssignedVolunteer", False, "ASSIGNMENT_STATE_MISMATCH"),
        ("quantity", 60, "ALLOCATION_DELIVERY_MISMATCH"),
    ],
)
def test_reviewed_delivery_integrity_and_versions(field, value, code):
    body = recommend_request()
    body["snapshot"]["deliveries"][0][field] = value
    with TestClient(application()) as client:
        result = checked(client.post("/api/v1/reallocation/recommend", json=body))
    assert code in result["reasons"] and result["recommendedShelterId"] is None


def test_own_commitment_is_excluded_once_and_other_incoming_is_credited_once():
    source = reallocation_snapshot((70, 70))
    add_commitment(source, target="SH-000")
    source["shelters"][0]["requirements"][0]["confirmedIncomingQuantity"] = 70
    with TestClient(application()) as client:
        result = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
    assert result["originalRequirement"]["incomingIncludingReviewed"] == 70
    assert result["originalRequirement"]["incomingExcludingReviewed"] == 20
    assert result["originalRequirement"]["netDemandExcludingReviewed"] == 50
    assert result["recommendationStatus"] == "RECONFIRM_CURRENT_DESTINATION"


def test_matching_incoming_attestation_is_not_added_to_allocation_and_delivery_quantities():
    source = reallocation_snapshot((0, 70))
    add_commitment(source)
    source["confirmedIncoming"] = [
        dict(
            allocationId=a["id"],
            organizationId=a["organizationId"],
            shelterId=a["shelterId"],
            collectionCentreId=a["collectionCentreId"],
            resourceType=a["resourceType"],
            quantity=a["quantity"],
            status=a["status"],
        )
        for a in source["allocations"]
    ]
    with TestClient(application()) as client:
        result = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
        assert result["rankedAlternatives"][0]["netDemandExcludingReviewed"] == 50
        assert result["rankedAlternatives"][0]["confirmedIncomingExcludingReviewed"] == 20
        source["confirmedIncoming"][1]["quantity"] = 21
        bad = checked(client.post("/api/v1/reallocation/recommend", json=recommend_request(source)))
    assert bad["proposedReassignment"] is None
    assert "INCOMING_ATTESTATION_MISMATCH" in bad["manualReviewCandidates"][0]["reasons"]


@pytest.mark.parametrize(
    "condition,code",
    [
        ("mismatch", "COMMITMENT_INCONSISTENT"),
        ("orphan", "ORPHAN_ACTIVE_DELIVERY"),
        ("duplicate_link", "COMMITMENT_INCONSISTENT"),
    ],
)
def test_inconsistent_target_work_is_reviewed_not_treated_as_free_demand(condition, code):
    source = reallocation_snapshot((0, 100))
    add_commitment(source)
    if condition == "mismatch":
        source["deliveries"][1]["quantity"] = 21
    elif condition == "orphan":
        source["allocations"].pop()
    else:
        duplicate = copy.deepcopy(source["deliveries"][1])
        duplicate["deliveryId"] = "DL-DUP"
        source["deliveries"].append(duplicate)
    with TestClient(application()) as client:
        result = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
    assert result["proposedReassignment"] is None
    assert code in result["manualReviewCandidates"][0]["reasons"]


def test_complete_snapshot_attestation_is_required_before_absent_commitments_mean_zero():
    source = reallocation_snapshot()
    source.pop("commitmentSnapshotComplete")
    with TestClient(application()) as client:
        result = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
    assert (
        "INCOMPLETE_COMMITMENT_SNAPSHOT" in result["reasons"]
        and result["proposedReassignment"] is None
    )


def test_partial_original_need_keeps_full_payload_for_explicit_simulation_only():
    source = reallocation_snapshot((20, 70))
    before = copy.deepcopy(source)
    with TestClient(application()) as client:
        recommendation = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
        assert recommendation["recommendationStatus"] == "MANUAL_REVIEW_REQUIRED"
        assert recommendation["proposedReassignment"] is None and recommendation["tradeOffs"]
        simulation = checked(
            client.post("/api/v1/reallocation/simulate", json=proposed_request(source))
        )
    assert simulation["valid"] and simulation["simulation"]["originalUnmetDemandIncrease"] == 20
    assert simulation["requiresAdminApproval"] and not simulation["grantsExecutionPermission"]
    assert source == before


@pytest.mark.parametrize(
    "field,value,code",
    [
        ("version", 2, "PROPOSAL_VERSION_MISMATCH"),
        ("destinationRevision", 2, "PROPOSAL_VERSION_MISMATCH"),
        ("allocationVersion", 2, "PROPOSAL_VERSION_MISMATCH"),
        ("requirementVersion", 2, "TARGET_REQUIREMENT_VERSION_MISMATCH"),
        ("shelterId", "UNKNOWN", "UNKNOWN_SHELTER"),
        ("shelterId", "SH-003", "INSUFFICIENT_WHOLE_BUNDLE_DEMAND"),
    ],
)
def test_proposed_reassignment_validation_does_not_grant_permission(field, value, code):
    body = proposed_request()
    body["proposedReassignment"][field] = value
    with TestClient(application()) as client:
        result = checked(client.post("/api/v1/reallocation/validate", json=body))
    assert not result["valid"] and code in result["reasons"]
    assert result["simulation"] is None and not result["grantsExecutionPermission"]


@pytest.mark.parametrize(
    "extra", ["quantity", "actorId", "inventoryVersion", "recommendationSource"]
)
def test_node_payload_rejects_unsupported_fields(extra):
    body = proposed_request()
    body["proposedReassignment"][extra] = 50
    with TestClient(application()) as client:
        checked(client.post("/api/v1/reallocation/validate", json=body), 422)


@pytest.mark.parametrize("quantity", [-1, 0, 1.5, True, "50", 2**53])
def test_invalid_physical_bundle_quantities_are_rejected(quantity):
    body = recommend_request()
    body["snapshot"]["deliveries"][0]["quantity"] = quantity
    with TestClient(application()) as client:
        checked(client.post("/api/v1/reallocation/recommend", json=body), 422)


@pytest.mark.parametrize(
    "field",
    ["shelters", "collectionCentres", "allocations", "deliveries", "inventory", "weatherSnapshots"],
)
def test_duplicate_snapshot_ids_are_rejected(field):
    body = recommend_request()
    body["snapshot"][field].append(copy.deepcopy(body["snapshot"][field][0]))
    with TestClient(application()) as client:
        checked(client.post("/api/v1/reallocation/recommend", json=body), 422)


def test_foreign_candidate_is_excluded_without_fetching_its_weather():
    calls = []

    def transport(request):
        calls.append(request)
        assert float(request.url.params["latitude"]) != 1.0
        return httpx.Response(200, json=synthetic_payload())

    source = reallocation_snapshot()
    source["shelters"][1].update(organizationId="FOREIGN", lat=1.0)
    source["weatherSnapshots"] = []
    source["weatherMode"] = "FETCH_ONCE"
    with TestClient(application(transport=httpx.MockTransport(transport))) as client:
        result = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
    assert len(calls) == 1
    assert result["excludedCandidates"][0]["reasons"] == ["CROSS_ORGANIZATION"]
    assert result["recommendedShelterId"] == "SH-002"


def test_frozen_weather_is_fetched_once_and_reused_across_batch():
    calls = []

    def transport(request):
        calls.append(request)
        return httpx.Response(200, json=synthetic_payload())

    source = reallocation_snapshot((0, 100, 100), (50, 50))
    source.update(weatherMode="FETCH_ONCE", weatherSnapshots=[])
    with TestClient(application(transport=httpx.MockTransport(transport))) as client:
        result = checked(
            client.post(
                "/api/v1/reallocation/batch",
                json=dict(snapshot=source, deliveryIds=["DL-001", "DL-000"]),
            )
        )
    assert len(calls) == 1
    assert (
        len({r["snapshotMetadata"]["weatherSnapshotVersion"] for r in result["recommendations"]})
        == 1
    )


def test_validation_never_requires_a_provider_call():
    def forbidden(request):
        raise AssertionError("Eligibility validation must not fetch weather")

    source = reallocation_snapshot()
    source.update(weatherMode="FETCH_ONCE", weatherSnapshots=[])
    with TestClient(application(transport=httpx.MockTransport(forbidden))) as client:
        result = checked(
            client.post("/api/v1/reallocation/validate", json=proposed_request(source))
        )
    assert result["valid"] and result["validatesSuppliedSnapshotOnly"]


@pytest.mark.parametrize("condition", ["missing", "stale", "incomplete", "missing_vulnerability"])
def test_missing_or_uncertain_risk_is_never_ranked_as_zero(condition):
    source = reallocation_snapshot((0, 70))
    if condition == "missing":
        source["weatherSnapshots"] = []
    elif condition == "stale":
        source["weatherSnapshots"][1]["weather"]["isStale"] = True
    elif condition == "incomplete":
        source["weatherSnapshots"][1]["weather"]["coverage"] = None
    else:
        source["shelters"][1]["vulnerablePopulation"] = None
    with TestClient(application()) as client:
        result = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
    assert not result["rankedAlternatives"] and result["manualReviewCandidates"]
    assert result["proposedReassignment"] is None
    if condition in {"missing", "incomplete", "missing_vulnerability"}:
        assert result["manualReviewCandidates"][0]["riskScore"] is None


def test_current_coordinates_and_explicit_reference_distance_policies():
    with TestClient(application()) as client:
        source = reallocation_snapshot()
        source["deliveries"][0]["currentCoordinates"] = dict(
            lat=28.6139, lng=77.209, observedAt=FIXTURE_TIME.isoformat(), accuracyMeters=10.0
        )
        fresh = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
        assert fresh["distanceOrigin"]["kind"] == "FRESH_DELIVERY_COORDINATES"
        assert fresh["rankedAlternatives"][0]["distanceKm"] == 0
        assert fresh["priorityBreakdown"]["proximityContribution"] == 20
        source["deliveries"][0]["currentCoordinates"]["observedAt"] = (
            FIXTURE_TIME - timedelta(seconds=301)
        ).isoformat()
        missing = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
        assert missing["distanceOrigin"]["kind"] == "UNAVAILABLE"
        source["deliveries"][0]["approximateReferenceLocation"] = dict(
            lat=28.6139, lng=77.209, label="Approximate pickup reference, not current position"
        )
        approximate = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
        assert approximate["distanceOrigin"]["kind"] == "APPROXIMATE_REFERENCE"
        assert (
            approximate["distanceOrigin"]["uncertain"] and approximate["distanceOrigin"]["warnings"]
        )


@pytest.mark.parametrize(
    "coords", [dict(lat=91.0, lng=0.0), dict(lat=0.0, lng=181.0), dict(lat=True, lng=0.0)]
)
def test_invalid_current_coordinates_are_explicit_422(coords):
    body = recommend_request()
    body["snapshot"]["deliveries"][0]["currentCoordinates"] = dict(
        **coords, observedAt=FIXTURE_TIME.isoformat()
    )
    with TestClient(application()) as client:
        checked(client.post("/api/v1/reallocation/recommend", json=body), 422)


def test_latest_destination_revision_observation_blocks_stale_recommendations():
    source = reallocation_snapshot()
    source["latestDeliveryVersions"] = [
        dict(
            deliveryId="DL-000",
            version=2,
            allocationVersion=2,
            destinationRevision=2,
            observedAt=FIXTURE_TIME.isoformat(),
        )
    ]
    with TestClient(application()) as client:
        result = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
    assert "STALE_DELIVERY_OR_DESTINATION_REVISION" in result["reasons"]
    assert result["proposedReassignment"] is None


def test_consistent_backend_dto_aliases_and_legacy_state_need_no_personal_identity():
    source = reallocation_snapshot(status="PENDING")
    delivery = source["deliveries"][0]
    delivery.update(
        id=delivery["deliveryId"],
        collectionCentreId=delivery["centreId"],
        status="Pending",
        hasAssignedVolunteer=False,
    )
    before = copy.deepcopy(source)
    with TestClient(application()) as client:
        assert checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )["proposedReassignment"]
        delivery["id"] = "CONFLICT"
        checked(client.post("/api/v1/reallocation/recommend", json=recommend_request(source)), 422)
        source = before
        source["deliveries"][0]["volunteerId"] = "PRIVATE-VOLUNTEER"
        response = client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        checked(response, 422)
        assert "PRIVATE-VOLUNTEER" not in response.text


@pytest.mark.parametrize(
    "config",
    [
        dict(maxDeliveries=1),
        dict(maxPairEvaluations=1),
        dict(maxShelters=1),
        dict(maxWorkRecords=1),
    ],
)
def test_configured_limits_are_enforced(config):
    source = reallocation_snapshot((0, 100), (50, 50))
    with TestClient(application(config=config)) as client:
        response = client.post(
            "/api/v1/reallocation/batch",
            json=dict(snapshot=source, deliveryIds=["DL-000", "DL-001"]),
        )
    checked(response, 422)
    assert response.json()["error"]["code"] == "INVALID_REALLOCATION_INPUT"


def test_no_aws_or_database_clients_are_created_and_inputs_unchanged(monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError("No AWS/database calls")

    monkeypatch.setattr(boto3, "client", forbidden)
    monkeypatch.setattr(boto3, "resource", forbidden)
    monkeypatch.setattr(boto3.session.Session, "client", forbidden)
    body = proposed_request()
    before = copy.deepcopy(body)
    with TestClient(application()) as client:
        result = checked(client.post("/api/v1/reallocation/simulate", json=body))
    assert result["simulation"]["inventoryUnchanged"] and body == before


def test_server_policy_weights_and_environment_validation(monkeypatch):
    monkeypatch.setenv(
        "REALLOCATION_CONFIG", '{"weights":{"risk":0.6,"demand":0.3,"proximity":0.1}}'
    )
    assert load_settings().reallocation_config.weights.risk == 0.6
    monkeypatch.setenv(
        "REALLOCATION_CONFIG", '{"weights":{"risk":-0.5,"demand":0.3,"proximity":0.2}}'
    )
    with pytest.raises(RuntimeError, match="reallocation_config"):
        load_settings()


def real_provider_boundary_snapshot():
    """Offline normalized-provider stand-in; this test never verifies live weather."""
    source = reallocation_snapshot()
    source["demonstrationOnly"] = False
    for field in ("shelters", "collectionCentres", "inventory", "deliveries"):
        for entity in source[field]:
            entity["isDemo"] = False
    for entry in source["weatherSnapshots"]:
        entry["weather"].update(source="OPEN_METEO", isSynthetic=False)
    return source


def test_non_demo_current_snapshot_remains_advisory_and_requires_approval():
    source = real_provider_boundary_snapshot()
    with TestClient(application()) as client:
        result = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
    assert result["recommendationStatus"] == "REASSIGNMENT_RECOMMENDED"
    assert not result["planningOnly"] and result["requiresAdminApproval"]
    assert not result["grantsExecutionPermission"]


@pytest.mark.parametrize(
    "offset,code", [(-901, "STALE_SOURCE_SNAPSHOT"), (31, "FUTURE_SOURCE_SNAPSHOT")]
)
def test_stale_and_future_real_snapshots_block_payloads(offset, code):
    source = real_provider_boundary_snapshot()
    source["snapshotGeneratedAt"] = (FIXTURE_TIME + timedelta(seconds=offset)).isoformat()
    with TestClient(application()) as client:
        result = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
    assert code in result["reasons"] and result["proposedReassignment"] is None


def test_unknown_and_missing_reviewed_delivery_allocation_are_structured_reviews():
    with TestClient(application()) as client:
        unknown = checked(
            client.post(
                "/api/v1/reallocation/recommend", json=recommend_request(delivery_id="UNKNOWN")
            )
        )
        assert unknown["recommendationStatus"] == "INSUFFICIENT_DATA" and unknown["reasons"] == [
            "UNKNOWN_DELIVERY"
        ]
        source = reallocation_snapshot()
        source["allocations"] = []
        missing = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
    assert (
        "MISSING_LINKED_ALLOCATION" in missing["reasons"]
        and missing["proposedReassignment"] is None
    )


@pytest.mark.parametrize("field", ["version", "destinationRevision"])
def test_backend_version_increment_overflow_is_reviewed(field):
    source = reallocation_snapshot()
    source["deliveries"][0][field] = 2**53 - 1
    with TestClient(application()) as client:
        result = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
    assert "VERSION_OVERFLOW" in result["reasons"] and result["proposedReassignment"] is None


def test_duplicate_reviewed_link_does_not_duplicate_incoming_quantity():
    source = reallocation_snapshot()
    duplicate = copy.deepcopy(source["deliveries"][0])
    duplicate["deliveryId"] = "DL-DUPLICATE"
    source["deliveries"].append(duplicate)
    with TestClient(application()) as client:
        result = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
    assert "AMBIGUOUS_LINKED_DELIVERIES" in result["reasons"]
    assert result["originalRequirement"]["incomingIncludingReviewed"] == 50


def test_missing_weather_provider_does_not_prevent_quantitative_read_only_simulation():
    source = reallocation_snapshot()
    source.update(weatherMode="FETCH_ONCE", weatherSnapshots=[])
    with TestClient(application()) as client:
        result = checked(
            client.post("/api/v1/reallocation/simulate", json=proposed_request(source))
        )
    assert result["valid"] and result["simulation"]["commitmentQuantityConserved"]
    assert any("WEATHER_DISABLED" in warning for warning in result["warnings"])
    assert all(row["riskScore"] is None for row in result["simulation"]["before"])


@pytest.mark.parametrize("reason", [" ", "x" * 1001, True])
def test_backend_reason_contract_is_strict(reason):
    body = proposed_request()
    body["proposedReassignment"]["reason"] = reason
    with TestClient(application()) as client:
        checked(client.post("/api/v1/reallocation/validate", json=body), 422)


def test_risk_snapshot_versions_are_checked_and_numeric_scores_recomputed():
    from scripts.allocation_fixture import fixture_request

    source = reallocation_snapshot((0, 70))
    risk = fixture_request((0, 70))["riskSnapshots"][1]
    risk["riskScore"] = 0.0
    source["riskSnapshots"] = [risk]
    source["weatherSnapshots"] = source["weatherSnapshots"][:1]
    with TestClient(application()) as client:
        result = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
        assert result["rankedAlternatives"][0]["riskScore"] > 0
        source["riskSnapshots"][0]["shelterVersion"] = 2
        bad = checked(client.post("/api/v1/reallocation/recommend", json=recommend_request(source)))
    assert "INCOMPATIBLE_RISK_SNAPSHOT" in bad["manualReviewCandidates"][0]["reasons"]


def test_old_incoming_destination_revision_cannot_attest_fresh_commitments():
    source = reallocation_snapshot()
    allocation = source["allocations"][0]
    source["confirmedIncoming"] = [
        dict(
            allocationId=allocation["id"],
            organizationId=allocation["organizationId"],
            shelterId="SH-000",
            collectionCentreId="CC-000",
            resourceType="BLANKET",
            quantity=50,
            status="IN_TRANSIT",
            deliveryId="DL-000",
            destinationRevision=2,
        )
    ]
    with TestClient(application()) as client:
        result = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
    assert result["proposedReassignment"] is None


def test_nonselected_resource_summary_conflict_prevents_trusting_a_risk_score():
    source = reallocation_snapshot((0, 70))
    source["shelters"][1]["requirements"][1]["confirmedIncomingQuantity"] = 1
    with TestClient(application()) as client:
        result = checked(
            client.post("/api/v1/reallocation/recommend", json=recommend_request(source))
        )
    assert "INCOMPATIBLE_RESOURCE_RISK_CONTEXT" in result["manualReviewCandidates"][0]["reasons"]


def test_duplicates_in_review_list_are_rejected_before_batch_processing():
    source = reallocation_snapshot()
    with TestClient(application()) as client:
        checked(
            client.post(
                "/api/v1/reallocation/batch",
                json=dict(snapshot=source, deliveryIds=["DL-000", "DL-000"]),
            ),
            422,
        )
