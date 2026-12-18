"""Twenty required scenarios and 500 reproducible commitment/custody invariants."""

import copy
import random
from dataclasses import FrozenInstanceError

import pytest

from app.algorithms.reallocation import (
    ReallocationEngine,
    ReallocationPolicies,
    freeze_reallocation,
)
from app.core.demand_config import DemandConfig
from app.core.reallocation_config import ReallocationConfig
from app.core.risk_config import RiskConfig
from app.schemas.reallocation import BackendReassignmentPayload, ReallocationSnapshot
from app.schemas.resources import ResourceType
from scripts.reallocation_fixture import proposal, reallocation_snapshot
from scripts.weather_fixture import FIXTURE_TIME


def engine(source=None, config=None):
    snapshot = ReallocationSnapshot.model_validate(source or reallocation_snapshot())
    policies = ReallocationPolicies(config or ReallocationConfig(), RiskConfig(), DemandConfig())
    frozen = freeze_reallocation(snapshot, snapshot.weather_snapshots, policies, FIXTURE_TIME)
    return ReallocationEngine(frozen, policies, FIXTURE_TIME)


def test_scenario_01_cancellation_recommends_valid_whole_bundle():
    result = engine(reallocation_snapshot((0, 70))).recommend("DL-000")
    assert result.recommendation_status == "REASSIGNMENT_RECOMMENDED"
    assert result.recommended_shelter_id == "SH-001" and result.quantity == 50
    assert result.original_requirement.net_demand_excluding_reviewed == 0
    assert result.ranked_alternatives[0].net_demand_excluding_reviewed == 70
    assert (
        result.simulation.target_commitment_added
        == result.simulation.source_commitment_released
        == 50
    )
    assert set(result.proposed_reassignment.model_dump()) == {
        "version",
        "destinationRevision",
        "allocationVersion",
        "shelterId",
        "requirementVersion",
        "reason",
    }
    assert (
        result.requires_admin_approval
        and result.recommendation_only
        and not result.grants_execution_permission
    )


def test_scenario_02_insufficient_single_target_cannot_accept_bundle():
    result = engine(reallocation_snapshot((0, 30))).recommend("DL-000")
    assert result.recommendation_status == "NO_ELIGIBLE_DESTINATION"
    assert result.excluded_candidates[0].reasons == ["INSUFFICIENT_WHOLE_BUNDLE_DEMAND"]
    assert result.proposed_reassignment is None


def test_scenarios_03_04_weighted_ranking_and_deterministic_id_ties():
    source = reallocation_snapshot()
    first = engine(source).recommend("DL-000")
    assert [c.shelter_id for c in first.ranked_alternatives] == ["SH-001", "SH-002"]
    assert first.ranked_alternatives[0].priority_score == 75.75
    assert first.priority_breakdown.proximity_contribution == 0
    source["weatherSnapshots"][2]["weather"]["minimumApparentTemperature"] = -30.0
    result = engine(source).recommend("DL-000")
    assert result.recommended_shelter_id == "SH-002"
    assert result.ranked_alternatives[0].risk_score > result.ranked_alternatives[1].risk_score
    assert result == engine(source).recommend("DL-000")


@pytest.mark.parametrize(
    "field,value,reason",
    [
        ("status", "INACTIVE", "INACTIVE_SHELTER"),
        ("organizationId", "FOREIGN", "CROSS_ORGANIZATION"),
    ],
)
def test_scenarios_05_06_inactive_and_foreign_candidates_are_excluded(field, value, reason):
    source = reallocation_snapshot((0, 70))
    source["shelters"][1][field] = value
    result = engine(source).recommend("DL-000")
    assert result.recommended_shelter_id is None
    assert result.excluded_candidates[0].reasons == [reason]


@pytest.mark.parametrize("state", ["DELIVERED", "CANCELLED", "RETURNED", "FAILED"])
def test_scenarios_07_08_terminal_delivery_and_failed_return_workflow(state):
    result = engine(reallocation_snapshot(status=state)).recommend("DL-000")
    assert result.proposed_reassignment is None and result.manual_review_required
    assert (
        "FAILED_REQUIRES_PHYSICAL_RETURN_WORKFLOW" in result.reasons
        if state == "FAILED"
        else "DELIVERY_STATE_NOT_ELIGIBLE" in result.reasons
    )


def test_scenario_09_partial_original_need_requires_explicit_human_tradeoff():
    result = engine(reallocation_snapshot((20, 70))).recommend("DL-000")
    assert result.recommendation_status == "MANUAL_REVIEW_REQUIRED"
    assert result.original_requirement.net_demand_excluding_reviewed == 20
    assert result.proposed_reassignment is None and result.trade_offs
    simulated = engine(reallocation_snapshot((20, 70))).validate(
        "DL-000", BackendReassignmentPayload.model_validate(proposal()), simulate=True
    )
    assert simulated.valid and simulated.simulation.original_unmet_demand_increase == 20
    assert any("20" in warning for warning in simulated.warnings)


def test_scenario_10_full_original_need_kept_when_revision_unchanged():
    source = reallocation_snapshot((100, 70))
    source["deliveries"][0]["requirementVersion"] = source["allocations"][0][
        "requirementVersion"
    ] = 2
    result = engine(source).recommend("DL-000")
    assert result.recommendation_status == "KEEP_CURRENT_DESTINATION"
    assert result.recommended_shelter_id == "SH-000" and result.proposed_reassignment is None
    assert result.original_requirement.net_demand_excluding_reviewed == 100


def test_scenario_11_competing_deliveries_share_one_temporary_commitment_ledger():
    source = reallocation_snapshot((0, 60), (50, 50))
    result = engine(source).batch(["DL-001", "DL-000"])
    assert result.processing_order == ["DL-000", "DL-001"]
    assert result.recommendations[0].recommended_shelter_id == "SH-001"
    assert result.recommendations[1].recommended_shelter_id is None
    assert sum(c.quantity for c in result.simulated_commitments if c.shelter_id == "SH-001") == 50
    assert sum(c.quantity for c in result.simulated_commitments) == 100


def test_scenario_12_two_partial_targets_never_split_a_bundle():
    result = engine(reallocation_snapshot((0, 25, 25))).recommend("DL-000")
    assert result.recommendation_status == "NO_ELIGIBLE_DESTINATION"
    assert not result.ranked_alternatives and result.manual_review_required
    assert result.proposed_reassignment is None


def test_scenario_13_missing_current_coordinates_are_not_zero_distance():
    result = engine().recommend("DL-000")
    assert result.distance_origin.kind == "UNAVAILABLE" and result.distance_origin.lat is None
    assert all(
        c.distance_km is None and c.priority_breakdown.proximity_contribution == 0
        for c in result.ranked_alternatives
    )


def test_scenario_14_missing_risk_is_manual_not_low_priority():
    source = reallocation_snapshot((0, 70))
    source["weatherSnapshots"] = []
    result = engine(source).recommend("DL-000")
    assert result.recommendation_status == "INSUFFICIENT_DATA"
    assert result.manual_review_candidates[0].risk_score is None
    assert not result.ranked_alternatives and result.proposed_reassignment is None


def test_scenario_15_newer_destination_revision_blocks_old_snapshot():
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
    result = engine(source).recommend("DL-000")
    assert "STALE_DELIVERY_OR_DESTINATION_REVISION" in result.reasons
    assert result.proposed_reassignment is None


def test_scenario_16_resources_are_not_substituted():
    source = reallocation_snapshot((0, 0))
    source["shelters"][1]["requirements"][1]["requiredQuantity"] = 100
    result = engine(source).recommend("DL-000")
    assert result.recommended_shelter_id is None
    assert result.excluded_candidates[0].net_demand_excluding_reviewed == 0


def test_scenarios_17_18_19_inventory_commitment_conservation_and_immutable_baseline():
    source = reallocation_snapshot((0, 70))
    before = copy.deepcopy(source)
    current = engine(source)
    frozen_bytes = (
        current.frozen.source_json,
        current.frozen.weather_json,
        current.frozen.configuration_json,
    )
    result = current.recommend("DL-000")
    sim = result.simulation
    assert sim.inventory_fingerprint_before == sim.inventory_fingerprint_after
    assert sim.inventory_unchanged and sim.custody_unchanged and sim.pickup_unchanged
    assert sim.delivery_status_before == sim.delivery_status_after == "IN_TRANSIT"
    assert sim.source_commitment_released == sim.target_commitment_added == 50
    assert source == before and frozen_bytes == (
        current.frozen.source_json,
        current.frozen.weather_json,
        current.frozen.configuration_json,
    )
    assert current.ledger.records["AL-000"].shelter_id == "SH-000"
    with pytest.raises(FrozenInstanceError):
        current.frozen.source_json = b"modified"


def test_scenario_20_same_shelter_reconfirmation_matches_backend_contract():
    result = engine(reallocation_snapshot((100, 70))).recommend("DL-000")
    assert result.recommendation_status == "RECONFIRM_CURRENT_DESTINATION"
    assert result.proposed_reassignment.shelter_id == "SH-000"
    assert result.proposed_reassignment.requirement_version == 2
    assert result.original_requirement.requirement_changed
    assert (
        result.simulation.source_commitment_released
        == result.simulation.target_commitment_added
        == 0
    )
    assert result.simulation.before == result.simulation.after


@pytest.mark.parametrize("seed", range(500))
def test_randomized_whole_bundle_commitment_invariants(seed):
    rng = random.Random(270718 + seed)
    quantity_scale = 1_000_000 if seed % 5 == 0 else 100
    quantities = tuple(rng.randint(1, quantity_scale) for _ in range(rng.randint(1, 5)))
    demands = (0,) + tuple(rng.randint(0, quantity_scale * 2) for _ in range(rng.randint(1, 5)))
    resource = rng.choice(tuple(ResourceType))
    source = reallocation_snapshot(
        demands,
        quantities,
        status=rng.choice(("PENDING", "CLAIMED", "PICKED_UP", "IN_TRANSIT")),
        resource=resource,
    )
    for shelter in source["shelters"][1:]:
        if rng.random() < 0.15:
            shelter["status"] = "INACTIVE"
        if rng.random() < 0.1:
            shelter["organizationId"] = "FOREIGN"
    before = copy.deepcopy(source)
    current = engine(source)
    ids = [d["deliveryId"] for d in source["deliveries"]]
    result = current.batch(list(reversed(ids)))
    assert (
        len(result.recommendations)
        == len({r.delivery_id for r in result.recommendations})
        == len(ids)
    )
    original_quantities = {d["deliveryId"]: d["quantity"] for d in source["deliveries"]}
    for rec in result.recommendations:
        assert rec.quantity == original_quantities[rec.delivery_id]
        assert rec.resource_type == resource and not rec.grants_execution_permission
        if rec.recommendation_status == "REASSIGNMENT_RECOMMENDED":
            candidate = next(
                c for c in rec.ranked_alternatives if c.shelter_id == rec.recommended_shelter_id
            )
            target = next(s for s in source["shelters"] if s["id"] == rec.recommended_shelter_id)
            assert candidate.net_demand_excluding_reviewed >= rec.quantity
            assert candidate.remaining_demand_after_bundle >= 0
            assert (
                target["organizationId"] == source["organizationId"]
                and target["status"] == "ACTIVE"
            )
            assert (
                rec.simulation.source_commitment_released
                == rec.simulation.target_commitment_added
                == rec.quantity
            )
            assert (
                rec.simulation.inventory_fingerprint_before
                == rec.simulation.inventory_fingerprint_after
            )
    for shelter in source["shelters"][1:]:
        allocated = sum(
            c.quantity for c in result.simulated_commitments if c.shelter_id == shelter["id"]
        )
        requirement = next(
            r for r in shelter["requirements"] if r["resourceType"] == resource.value
        )["requiredQuantity"]
        assert allocated <= requirement
    assert sum(c.quantity for c in result.simulated_commitments) == sum(quantities)
    assert current.source.inventory == current.frozen.source().inventory
    assert source == before
    assert result == engine(source).batch(ids)


def test_requirement_revision_uses_backend_legacy_shelter_version_fallback():
    source = reallocation_snapshot((100, 70))
    source["shelters"][0]["requirementVersion"] = None
    result = engine(source).recommend("DL-000")
    assert result.recommendation_status == "RECONFIRM_CURRENT_DESTINATION"
    assert result.proposed_reassignment.requirement_version == source["shelters"][0]["version"] == 2


def test_existing_in_transit_bundle_does_not_need_new_available_warehouse_stock():
    source = reallocation_snapshot()
    source["collectionCentres"][0]["status"] = "INACTIVE"
    source["inventory"][0].update(
        availableQuantity=0, inTransitQuantity=50, receivedQuantity=50, status="FROZEN"
    )
    result = engine(source).recommend("DL-000")
    assert result.recommendation_status == "REASSIGNMENT_RECOMMENDED"
    assert result.simulation.inventory_unchanged


def test_zero_need_at_inactive_original_can_be_rerouted_to_active_target():
    source = reallocation_snapshot((0, 70))
    source["shelters"][0]["status"] = "INACTIVE"
    result = engine(source).recommend("DL-000")
    assert result.recommendation_status == "REASSIGNMENT_RECOMMENDED"


def test_current_position_precedes_centre_distance_for_in_transit_delivery():
    source = reallocation_snapshot((0, 100, 100))
    source["shelters"][2]["lat"] = 29.0
    source["weatherSnapshots"][2]["weather"]["latitude"] = 29.0
    source["deliveries"][0]["currentCoordinates"] = dict(
        lat=29.0, lng=77.209, observedAt=FIXTURE_TIME.isoformat(), accuracyMeters=10.0
    )
    result = engine(source).recommend("DL-000")
    assert result.recommended_shelter_id == "SH-002"
    assert result.ranked_alternatives[0].distance_km == 0


def test_duplicate_direct_batch_calls_are_rejected_without_mutating_ledger():
    current = engine()
    before = current.ledger.ordered_records()
    with pytest.raises(ValueError, match="Duplicate"):
        current.batch(["DL-000", "DL-000"])
    assert current.ledger.ordered_records() == before


def test_input_order_does_not_change_frozen_identity_or_batch_results():
    source = reallocation_snapshot((0, 70, 100), (50, 50))
    initial = engine(source)
    first = initial.batch(["DL-000", "DL-001"])
    for field in (
        "shelters",
        "collectionCentres",
        "inventory",
        "allocations",
        "deliveries",
        "weatherSnapshots",
    ):
        source[field].reverse()
    for shelter in source["shelters"]:
        shelter["requirements"].reverse()
    reordered = engine(source)
    assert initial.frozen.snapshot_version == reordered.frozen.snapshot_version
    assert first == reordered.batch(["DL-001", "DL-000"])
