"""All twenty mandatory scenarios and reproducible conservation/property checks."""

import copy
import random
from datetime import timedelta

import pytest
from pydantic import ValidationError

from app.algorithms.allocation import allocate
from app.algorithms.distance import haversine_km, proximity_score
from app.algorithms.fair_share import fair_share_budgets
from app.algorithms.priority_queue import PriorityQueue, priority_breakdown
from app.core.allocation_config import AllocationConfig, PriorityWeights
from app.schemas.allocation import BatchAllocationRequest
from app.schemas.resources import ResourceType
from scripts.allocation_fixture import fixture_estimates, fixture_request
from scripts.weather_fixture import FIXTURE_TIME


def run(body, config=None, estimates=None, now=FIXTURE_TIME):
    request = BatchAllocationRequest.model_validate(body)
    return allocate(
        request, estimates or fixture_estimates(body), config or AllocationConfig(), now
    )


def invariants(result, request):
    keys = set()
    for line in result.recommendations:
        key = line.shelter_id, line.collection_centre_id, line.resource_type
        assert key not in keys
        keys.add(key)
        assert type(line.quantity) is int and line.quantity > 0
        assert line.quantity <= line.initial_plan_demand
        assert line.quantity <= line.available_source_stock
        assert line.fair_share_contribution + line.priority_allocation_contribution == line.quantity
        assert sum(s.quantity for s in line.steps) == line.quantity
        assert 0 <= line.priority_score <= 100
        assert line.inventory_version and line.requirement_version
        shelter = next(s for s in request.shelters if s.id == line.shelter_id)
        centre = next(c for c in request.collection_centres if c.id == line.collection_centre_id)
        assert shelter.status == centre.status == "ACTIVE" and shelter.people > 0
        assert shelter.organization_id == centre.organization_id == request.organization_id
    for row in result.unused_inventory:
        assert row.initial_available == row.recommended_allocation + row.remaining_available
        assert row.remaining_available >= 0 and row.recommended_allocation >= 0
        assert row.recommended_allocation == sum(
            line.quantity
            for line in result.recommendations
            if line.inventory_id == row.inventory_id
        )
        if not row.eligible:
            assert row.recommended_allocation == 0
    for row in result.unfulfilled_demand:
        if row.initial_net_demand is not None:
            assert row.initial_net_demand == row.recommended_allocation + row.remaining_net_demand
        assert row.recommended_allocation == sum(
            line.quantity
            for line in result.recommendations
            if line.shelter_id == row.shelter_id and line.resource_type == row.resource_type
        )
        if not row.eligible:
            assert row.recommended_allocation == 0
    for resource in request.resource_types:
        rows = [r for r in result.unfulfilled_demand if r.resource_type == resource]
        summary = next(r for r in result.resource_summaries if r.resource_type == resource)
        assert sum(r.recommended_allocation for r in rows) == summary.total_recommended_allocation


@pytest.mark.parametrize(
    ("demands", "supply", "allocated", "remaining", "stock"),
    [
        ((100, 80, 60), 150, 150, 90, 0),  # 01 limited
        ((100, 50), 300, 150, 0, 150),  # 02 surplus
        ((100, 100), 200, 200, 0, 0),  # 03 exact
        ((100, 80), 0, 0, 180, 0),  # 04 zero supply
        ((0, 0), 200, 0, 0, 200),  # 05 zero demand
    ],
)
def test_scenarios_01_through_05(demands, supply, allocated, remaining, stock):
    body = fixture_request(demands, (supply,))
    result = run(body)
    row = result.resource_summaries[0]
    assert (
        row.total_recommended_allocation,
        row.remaining_unmet_demand,
        row.remaining_inventory,
    ) == (allocated, remaining, stock)
    if remaining == 0:
        assert row.demand_coverage_percentage == 100
    invariants(result, BatchAllocationRequest.model_validate(body))


def test_scenario_06_critical_priority_after_fair_share():
    body = fixture_request((100, 100), (70,))
    estimates = fixture_estimates(body, temperatures=(15.0, -30.0))
    result = run(body, estimates=estimates)
    assert [r.recommended_allocation for r in result.unfulfilled_demand] == [20, 50]
    assert result.resource_summaries[0].critical_shelters_supported == ["SH-001"]


def test_scenario_07_equal_priority_ids_and_scenario_15_three_indivisible_units():
    body = fixture_request((100,) * 10, (3,))
    result = run(body)
    assert [r.recommended_allocation for r in result.unfulfilled_demand] == [1, 1, 1] + [0] * 7
    assert len(result.resource_summaries[0].minimum_targets_not_achieved) == 10
    assert result.resource_summaries[0].fair_share_allocated == 3


def test_scenarios_08_resources_09_centres_19_and_20_conservation():
    body = fixture_request((100, 80, 60), (70, 80, 30), tuple(ResourceType))
    result = run(body)
    invariants(result, BatchAllocationRequest.model_validate(body))
    assert [r.total_recommended_allocation for r in result.resource_summaries] == [180] * 6
    assert len({line.collection_centre_id for line in result.recommendations}) == 3


def test_scenario_10_proximity():
    body = fixture_request((100,), (100, 100))
    body["collectionCentres"][0]["lat"] = 10.0
    result = run(body)
    assert {r.collection_centre_id for r in result.recommendations} == {"CC-001"}
    assert result.recommendations[0].distance_km == 0


@pytest.mark.parametrize(
    ("entity", "status"),
    [("shelters", "INACTIVE"), ("collectionCentres", "INACTIVE"), ("inventory", "FROZEN")],
)
def test_scenarios_11_12_inactive_and_frozen(entity, status):
    body = fixture_request((100,), (100,))
    body[entity][0]["status"] = status
    result = run(body)
    assert not result.recommendations and result.manual_review


def test_scenario_13_incoming_net_demand():
    body = fixture_request((100,), (100,))
    body["shelters"][0]["received"] = 20
    body["shelters"][0]["requirements"][0]["availableQuantity"] = 20
    body["confirmedIncoming"] = [
        dict(
            allocationId="AL-1",
            organizationId="NGO-DEMO-001",
            shelterId="SH-000",
            collectionCentreId="CC-000",
            resourceType="BLANKET",
            quantity=50,
            status="APPROVED",
        )
    ]
    result = run(body)
    assert result.resource_summaries[0].total_recommended_allocation == 30
    assert result.recommendations[0].verified_net_demand == 30


def test_scenario_14_insufficient_risk_is_review_not_zero():
    body = fixture_request((100,), (100,))
    body["shelters"][0]["vulnerablePopulation"] = None
    result = run(body)
    assert not result.recommendations
    assert result.demand_context[0].risk_context.risk_score is None
    assert "INSUFFICIENT_OR_PROVISIONAL_RISK" in result.manual_review[0].reasons


def test_scenario_16_large_inventory_and_backend_splitting():
    body = fixture_request((2_000_001,), (3_000_000,))
    result = run(body)
    assert result.resource_summaries[0].total_recommended_allocation == 2_000_001
    assert result.allocation_steps == 2 and result.heap_pops == 2
    assert result.recommendations[0].backend_proposal_part_count == 3


def test_scenarios_17_determinism_18_order_independence_and_input_immutability():
    body = fixture_request((100, 80, 60), (50, 50, 50), tuple(ResourceType))
    before = copy.deepcopy(body)
    first = run(body)
    assert first == run(body) and body == before
    for field in ("shelters", "collectionCentres", "inventory", "riskSnapshots", "resourceTypes"):
        body[field].reverse()
    assert first == run(body)
    assert first.stale_heap_entries_skipped > 0


@pytest.mark.parametrize("seed", range(1000))
def test_randomized_invariants(seed):
    rng = random.Random(20261218 + seed)
    scale = 1_000_000 if seed % 4 == 0 else 20
    count, centres = rng.randint(1, 5), rng.randint(1, 4)
    resources = tuple(ResourceType)[: rng.randint(1, 6)]
    body = fixture_request(
        tuple(rng.randint(0, scale) for _ in range(count)),
        tuple(rng.randint(0, scale) for _ in range(centres)),
        resources,
    )
    for shelter in body["shelters"]:
        if rng.random() < 0.15:
            shelter["status"] = "INACTIVE"
        shelter["lat"] = rng.uniform(-80, 80)
    for centre in body["collectionCentres"]:
        if rng.random() < 0.15:
            centre["status"] = "INACTIVE"
        centre["lng"] = rng.uniform(-170, 170)
    for bucket in body["inventory"]:
        if rng.random() < 0.15:
            bucket["status"] = "FROZEN"
        bucket["reservedQuantity"] = 123
        bucket["inTransitQuantity"] = 234
        bucket["distributedQuantity"] = 345
        bucket["receivedQuantity"] = bucket["availableQuantity"] + 702
    request = BatchAllocationRequest.model_validate(body)
    estimates = fixture_estimates(body)
    config = AllocationConfig(fairness_target_ratio=rng.choice([0.0, 0.2, 0.5, 1.0]))
    result = allocate(request, estimates, config, FIXTURE_TIME)
    invariants(result, request)
    for field in ("shelters", "collectionCentres", "inventory"):
        rng.shuffle(body[field])
    shuffled = BatchAllocationRequest.model_validate(body)
    assert result == allocate(shuffled, list(reversed(estimates)), config, FIXTURE_TIME)


@pytest.mark.parametrize(
    "coords",
    [(None, 0, 0, 0), (91, 0, 0, 0), (0, -181, 0, 0), (0, 0, float("nan"), 0), (True, 0, 0, 0)],
)
def test_distance_rejects_invalid_coordinates(coords):
    with pytest.raises(ValueError):
        haversine_km(*coords)


def test_haversine_known_distances_and_normalization():
    assert haversine_km(0, 0, 0, 0) == 0
    assert haversine_km(0, 0, 0, 1) == pytest.approx(111.194927, abs=0.000001)
    assert haversine_km(90, 0, -90, 0) == pytest.approx(20015.086796, abs=0.000001)
    assert haversine_km(0, 179.9, 0, -179.9) < 23
    assert [proximity_score(d, 500) for d in (0, 250, 500, 1000)] == [100, 50, 0, 0]
    for distance, scale in ((-1, 500), (0, 0), (float("inf"), 10)):
        with pytest.raises(ValueError):
            proximity_score(distance, scale)


@pytest.mark.parametrize(
    "weights",
    [
        dict(risk=-0.1),
        dict(risk=0.7),
        dict(risk=float("nan")),
        dict(risk=True),
        dict(proximity=2.0),
    ],
)
def test_invalid_weights_rejected(weights):
    with pytest.raises(ValidationError):
        PriorityWeights(**weights)


def test_priority_formula_and_zero_requirement():
    config = AllocationConfig()
    row = priority_breakdown(80, 50, 100, 100, config)
    assert (row.risk_contribution, row.demand_contribution, row.proximity_contribution) == (
        48,
        12.5,
        12,
    )
    assert row.priority_score == 72.5
    assert priority_breakdown(80, 50, 0, 100, config).remaining_demand_score == 0
    assert priority_breakdown(100, 200, 100, 0, config).priority_score == 100
    with pytest.raises(ValueError):
        priority_breakdown(101, 1, 1, 0, config)


def test_fair_share_integer_apportionment_and_empty_inputs():
    assert fair_share_budgets({"C": 100, "B": 80, "A": 60}, 3, 0.2) == (
        {"A": 12, "B": 16, "C": 20},
        {"A": 1, "B": 1, "C": 1},
    )
    assert fair_share_budgets({"A": 1, "B": 1}, 1, 0.2)[1] == {"A": 1, "B": 0}
    assert fair_share_budgets({}, 0, 0.2) == ({}, {})
    with pytest.raises(ValueError):
        fair_share_budgets({"A": -1}, 1, 0.2)


@pytest.mark.parametrize(
    "offset,reason", [(901, "STALE_INPUT_SNAPSHOT"), (-31, "FUTURE_INPUT_SNAPSHOT")]
)
def test_snapshot_age_excludes_all_actionable_stock(offset, reason):
    body = fixture_request((100,), (100,))
    body["snapshotGeneratedAt"] = (FIXTURE_TIME - timedelta(seconds=offset)).isoformat()
    result = run(body)
    assert not result.recommendations and reason in result.manual_review[0].reasons


def test_raw_heap_precision_precedes_risk_and_demand_ties():
    heap = PriorityQueue()
    config = AllocationConfig()
    heap.push("A", "A", 0, 80, 50, 100, 1.001, config)
    heap.push("B", "A", 0, 80, 50, 100, 1.0, config)
    assert heap.pop().shelter_id == "B"


def test_missing_inventory_not_zero_and_demo_planning_label():
    body = fixture_request((100,), (100,), demo=True)
    body["inventory"] = []
    result = run(body)
    assert result.resource_summaries[0].total_available_supply is None
    assert result.snapshot_metadata.contains_demo_data and result.planning_only


def test_mismatched_demand_context_rejected():
    body = fixture_request()
    with pytest.raises(ValueError):
        allocate(BatchAllocationRequest.model_validate(body), [], AllocationConfig(), FIXTURE_TIME)


def test_different_resource_quantities_and_reserved_stock_never_substitute():
    resources = tuple(ResourceType)[:3]
    body = fixture_request((100,), (50,), resources)
    for index, bucket in enumerate(body["inventory"]):
        bucket.update(
            availableQuantity=index * 10, reservedQuantity=500, receivedQuantity=500 + index * 10
        )
    result = run(body)
    assert [r.total_recommended_allocation for r in result.resource_summaries] == [0, 10, 20]
    invariants(result, BatchAllocationRequest.model_validate(body))


def test_projected_aggregate_overflow_is_manual_review_not_unsafe_quantity():
    body = fixture_request((100, 100), (200,))
    body["demandMode"] = "PROJECTED"
    body["plans"] = [
        dict(
            shelterId=s["id"],
            futureRequirements=[
                dict(
                    resourceType="BLANKET",
                    requiredQuantity=2**53 - 1,
                    effectiveAt=(FIXTURE_TIME + timedelta(hours=1)).isoformat(),
                    authorizationReference="AUTH-1",
                    source="APPROVED_TEST_PLAN",
                )
            ],
        )
        for s in body["shelters"]
    ]
    result = run(body)
    assert not result.recommendations and result.resource_summaries[0].total_plan_demand is None
    assert "AGGREGATE_DEMAND_OVERFLOW" in result.manual_review[0].reasons
