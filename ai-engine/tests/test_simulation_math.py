"""Twenty mandatory mathematical scenarios and 500 deterministic invariant cases."""

import copy
import random
from dataclasses import FrozenInstanceError
from datetime import timedelta

import pytest
from pydantic import ValidationError

from app.algorithms.scenario_modifications import changed_occupancy, projected_vulnerability
from app.algorithms.simulation import SimulationPolicies, freeze_baseline, simulate
from app.core.allocation_config import AllocationConfig
from app.core.demand_config import DemandConfig
from app.core.risk_config import RiskConfig
from app.core.simulation_config import SimulationConfig
from app.core.simulation_errors import ScenarioRejected
from app.schemas.resources import ResourceType
from app.schemas.simulation import OccupancyChange, ScenarioDefinition, SimulationBaselineInput
from app.utils.scenario_comparison import compare_points
from app.utils.simulation_metrics import verify_conservation
from scripts.simulation_fixture import scenario, simulation_baseline
from scripts.weather_fixture import FIXTURE_TIME


def policies(per_person=None, **simulation):
    demand = (
        DemandConfig()
        if per_person is None
        else DemandConfig.model_validate(
            {"policies": [{"resourceType": "BLANKET", "perPerson": per_person}]}
        )
    )
    return SimulationPolicies(
        SimulationConfig(**simulation), RiskConfig(), demand, AllocationConfig()
    )


def frozen(body=None, policy=None):
    baseline = SimulationBaselineInput.model_validate(body or simulation_baseline())
    return freeze_baseline(
        baseline.allocation_input(), baseline.weather_snapshots, policy or policies(), FIXTURE_TIME
    )


def run(definition=None, body=None, policy=None):
    policy = policy or policies()
    base = frozen(body, policy)
    return base, simulate(
        base, ScenarioDefinition.model_validate(definition or scenario()), policy, FIXTURE_TIME
    )


def invariants(point):
    verify_conservation(point.allocation)
    assert point.simulation_only and point.planning_only and point.allocation.planning_only
    for metrics in point.resource_metrics:
        assert (
            metrics.eligible_available_inventory
            == metrics.recommended_allocation + metrics.eligible_unused_stock
        )
        if metrics.net_unmet_demand is not None:
            assert (
                metrics.net_unmet_demand
                == metrics.recommended_allocation + metrics.remaining_unmet_demand
            )
    for line in point.allocation.recommendations:
        assert type(line.quantity) is int and line.quantity > 0 and line.planning_only
    for bucket in point.source_snapshot.inventory:
        assert bucket.received_quantity == (
            bucket.available_quantity
            + bucket.reserved_quantity
            + bucket.in_transit_quantity
            + bucket.distributed_quantity
        )
    for adjustment in point.inventory_adjustments:
        assert adjustment.source_received + adjustment.hypothetical_received == (
            adjustment.simulated_accounted_received + adjustment.unavailable_quantity
        )


def test_scenario_01_additional_donation_exact_mathematical_example():
    base, after = run()
    old, new = base.result().resource_metrics[0], after.resource_metrics[0]
    assert (
        old.net_unmet_demand,
        old.recommended_allocation,
        old.remaining_unmet_demand,
        old.resource_coverage_percentage,
    ) == (240, 150, 90, 62.5)
    assert (
        new.total_available_inventory,
        new.recommended_allocation,
        new.remaining_unmet_demand,
        new.unused_inventory,
        new.resource_coverage_percentage,
    ) == (250, 240, 0, 10, 100)
    comparison = compare_points(base.result(), after)
    change = next(
        m
        for m in comparison.resource_metrics[0].metrics
        if m.metric == "resource_coverage_percentage"
    )
    assert change.delta == 37.5 and change.unit == "PERCENTAGE_POINTS"
    assert "37.5 percentage points" in comparison.explanations[0]
    # Centre receipt does not represent shelter receipt or reduce its pre-allocation risk.
    assert [r.risk_context.risk_score for r in base.result().allocation.demand_context] == [
        r.risk_context.risk_score for r in after.allocation.demand_context
    ]
    invariants(after)


def test_scenario_02_inventory_reduction_preserves_nonavailable_stock():
    body = simulation_baseline((100,), (100,))
    body["inventory"][0].update(
        reservedQuantity=10,
        inTransitQuantity=20,
        distributedQuantity=30,
        receivedQuantity=160,
        totalReceivedQuantity=160,
    )
    _, after = run(scenario("INVENTORY_REDUCTION"), body)
    assert after.resource_metrics[0].remaining_unmet_demand == 40
    bucket = after.source_snapshot.inventory[0]
    assert (bucket.reserved_quantity, bucket.in_transit_quantity, bucket.distributed_quantity) == (
        10,
        20,
        30,
    )
    assert after.inventory_adjustments[0].source_received == 160
    invariants(after)


@pytest.mark.parametrize("delta", [-5.0, 5.0, -30.0, 30.0])
def test_scenarios_03_04_temperature_cold_severity_monotonic_and_bounded(delta):
    base, after = run(scenario("TEMPERATURE_CHANGE", temperatureDeltaCelsius=delta))
    for old, new in zip(
        base.result().allocation.demand_context, after.allocation.demand_context, strict=True
    ):
        a, b = (
            old.risk_context.components.temperature.score,
            new.risk_context.components.temperature.score,
        )
        assert 0 <= b <= 100
        assert b >= a if delta < 0 else b <= a
    old_weather, new_weather = base.weather()[0].weather, after.weather_snapshots[0].weather
    assert (
        new_weather.minimum_apparent_temperature == old_weather.minimum_apparent_temperature + delta
    )
    assert new_weather.current_temperature == old_weather.current_temperature + delta
    assert new_weather.temperature_drop == old_weather.temperature_drop
    assert new_weather.source == "SYNTHETIC_FIXTURE" and new_weather.is_synthetic
    assert after.weather_snapshot_version == base.weather_snapshot_version


def test_scenario_05_occupancy_increase_uses_explicit_policy_and_valid_vulnerability():
    base, after = run(
        scenario("OCCUPANCY_CHANGE"), simulation_baseline((100,), (200,)), policies(1.0)
    )
    row = after.shelter_metrics[0]
    assert (row.verified_current_occupancy, row.projected_occupancy) == (100, 130)
    assert (row.verified_current_required, row.projected_required, row.net_unmet_demand) == (
        100,
        130,
        130,
    )
    assert row.projected_vulnerable_population == 98
    assert base.result().shelter_metrics[0].projected_required == 100


def test_scenario_06_occupancy_decrease_never_silently_removes_verified_requirements():
    _, after = run(
        scenario("OCCUPANCY_CHANGE", occupancyChangePercent=-30.0),
        simulation_baseline((100,), (100,)),
        policies(1.0),
    )
    assert after.shelter_metrics[0].projected_occupancy == 70
    assert after.shelter_metrics[0].projected_required == 100
    assert after.shelter_metrics[0].verified_current_required == 100


def test_scenario_07_centre_unavailable_leaves_stock_and_commitments_intact():
    body = simulation_baseline((100,), (60, 40))
    body["confirmedIncoming"] = [
        dict(
            allocationId="AL-DEMO-1",
            organizationId=body["organizationId"],
            shelterId="SH-000",
            collectionCentreId="CC-000",
            resourceType="BLANKET",
            quantity=20,
            status="IN_TRANSIT",
            expectedArrivalAt=(FIXTURE_TIME + timedelta(hours=12)).isoformat(),
        )
    ]
    _, after = run(scenario("COLLECTION_CENTRE_UNAVAILABLE"), body)
    assert {r.collection_centre_id for r in after.allocation.recommendations} == {"CC-001"}
    assert after.source_snapshot.inventory[0].available_quantity == 60
    assert after.shelter_metrics[0].eligible_incoming == 20
    assert after.resource_metrics[0].total_available_inventory == 100
    assert after.resource_metrics[0].eligible_available_inventory == 40
    invariants(after)


@pytest.mark.parametrize("hours,eligible,net", [(24, 0, 100), (48, 50, 50)])
def test_scenario_08_delayed_incoming_uses_shared_horizon_once(hours, eligible, net):
    body = simulation_baseline((100,), (100,), hours=hours)
    body["confirmedIncoming"] = [
        dict(
            allocationId="AL-DEMO-1",
            organizationId=body["organizationId"],
            shelterId="SH-000",
            collectionCentreId="CC-000",
            resourceType="BLANKET",
            quantity=50,
            status="APPROVED",
            expectedArrivalAt=(FIXTURE_TIME + timedelta(hours=12)).isoformat(),
        )
    ]
    base, after = run(scenario("DELIVERY_DELAY"), body)
    assert base.result().shelter_metrics[0].eligible_incoming == 50
    assert after.shelter_metrics[0].eligible_incoming == eligible
    assert after.shelter_metrics[0].net_unmet_demand == net
    assert after.allocation.demand_context[0].resources[0].current_net_demand == 50


def test_scenario_09_explicit_requirement_change_preserves_verified_baseline():
    _, after = run(
        scenario("REQUIREMENT_CHANGE", newRequiredQuantity=100), simulation_baseline((50,), (100,))
    )
    row = after.shelter_metrics[0]
    assert row.verified_current_required == 50 and row.projected_required == 100
    assert row.physical_shortage == row.net_unmet_demand == 100
    assert after.source_snapshot.shelters[0].needed == 50


def test_scenario_10_blanket_donation_cannot_reduce_jacket_shortage():
    base, after = run(
        body=simulation_baseline(resources=(ResourceType.BLANKET, ResourceType.JACKET))
    )
    assert after.resource_metrics[0].remaining_unmet_demand == 0
    assert after.resource_metrics[1] == base.result().resource_metrics[1]


@pytest.mark.parametrize(
    "demand,stock,donation,allocation,unused,cover",
    [(100, 50, 50, 100, 0, 100), (100, 0, 0, 0, 0, 0), (0, 100, 0, 0, 100, 100)],
)
def test_scenarios_11_12_13_exact_zero_stock_zero_demand(
    demand, stock, donation, allocation, unused, cover
):
    _, after = run(scenario(quantity=donation), simulation_baseline((demand,), (stock,)))
    metrics = after.resource_metrics[0]
    assert (
        metrics.recommended_allocation,
        metrics.unused_inventory,
        metrics.resource_coverage_percentage,
    ) == (allocation, unused, cover)
    invariants(after)


def test_scenario_14_combined_weather_population_and_donation_and_ordering():
    changes = [
        scenario("TEMPERATURE_CHANGE")["modifications"][0],
        scenario("OCCUPANCY_CHANGE")["modifications"][0],
        scenario()["modifications"][0],
    ]
    definition = dict(
        id="COMBINED",
        name="Synthetic combined plan",
        type="COMBINED_SCENARIO",
        modifications=changes,
    )
    base, after = run(definition, simulation_baseline((100,), (100,)), policies(1.0))
    assert after.shelter_metrics[0].projected_occupancy == 130
    assert after.resource_metrics[0].net_unmet_demand == 130
    assert after.resource_metrics[0].total_available_inventory == 200
    assert after.resource_metrics[0].recommended_allocation == 130
    assert after.weather_snapshots[0].weather.minimum_apparent_temperature == -7.5
    definition["modifications"].reverse()
    assert (
        simulate(base, ScenarioDefinition.model_validate(definition), policies(1.0), FIXTURE_TIME)
        == after
    )


def test_scenarios_15_16_17_baseline_immutability_isolation_five_scenarios_and_determinism():
    body = simulation_baseline()
    before = copy.deepcopy(body)
    policy = policies()
    base = frozen(body, policy)
    frozen_bytes = (base.source_json, base.weather_json, base.result_json, base.configuration_json)
    results = [
        simulate(
            base,
            ScenarioDefinition.model_validate(scenario(quantity=i * 25, scenario_id=f"S-{i}")),
            policy,
            FIXTURE_TIME,
        )
        for i in range(5)
    ]
    assert [r.resource_metrics[0].total_available_inventory for r in results] == [
        150,
        175,
        200,
        225,
        250,
    ]
    results[0].source_snapshot.inventory[0].available_quantity = 9999
    assert results[1].source_snapshot.inventory[0].available_quantity == 175
    assert base.result().resource_metrics[0].total_available_inventory == 150
    with pytest.raises(ScenarioRejected):
        simulate(
            base,
            ScenarioDefinition.model_validate(scenario("INVENTORY_REDUCTION", quantity=151)),
            policy,
            FIXTURE_TIME,
        )
    assert body == before and frozen_bytes == (
        base.source_json,
        base.weather_json,
        base.result_json,
        base.configuration_json,
    )
    assert results[4] == simulate(
        base,
        ScenarioDefinition.model_validate(scenario(quantity=100, scenario_id="S-4")),
        policy,
        FIXTURE_TIME,
    )
    with pytest.raises(FrozenInstanceError):
        base.source_json = b"mutated"


def test_scenario_18_reduction_exceeding_available_is_rejected():
    base = frozen(simulation_baseline((100,), (100,)))
    with pytest.raises(ScenarioRejected) as error:
        simulate(
            base,
            ScenarioDefinition.model_validate(scenario("INVENTORY_REDUCTION", quantity=101)),
            policies(),
            FIXTURE_TIME,
        )
    assert error.value.issues[0].code == "REDUCTION_EXCEEDS_AVAILABLE"


def test_scenario_19_missing_weather_retains_accurate_partial_demand():
    body = simulation_baseline((100,), (100,))
    body["weatherSnapshots"][0]["weather"] = None
    base, after = run(body=body)
    assert base.result().resource_metrics[0].net_unmet_demand == 100
    assert after.resource_metrics[0].net_unmet_demand == 100
    assert after.resource_metrics[0].recommended_allocation == 0
    assert after.resource_metrics[0].maximum_shelter_risk_score is None
    assert after.manual_review_required and after.allocation.manual_review


def test_scenario_20_conservation_per_source_and_destination():
    _, after = run(body=simulation_baseline((100, 80, 60), (70, 80), tuple(ResourceType)))
    invariants(after)
    assert len(after.allocation.recommendations) > 6


@pytest.mark.parametrize("seed", range(500))
def test_reproducible_randomized_simulation_invariants(seed):
    rng = random.Random(260618 + seed)
    quantity = 1_000_000 if seed % 5 == 0 else 100
    demands = tuple(rng.randint(0, quantity) for _ in range(rng.randint(1, 3)))
    supplies = tuple(rng.randint(0, quantity) for _ in range(rng.randint(1, 3)))
    resources = tuple(ResourceType)[: rng.randint(1, 3)]
    body = simulation_baseline(demands, supplies, resources, hours=rng.choice((24, 48)))
    for shelter in body["shelters"]:
        if rng.random() < 0.15:
            shelter["status"] = "INACTIVE"
    for centre in body["collectionCentres"]:
        if rng.random() < 0.15:
            centre["status"] = "INACTIVE"
    for bucket in body["inventory"]:
        if rng.random() < 0.15:
            bucket["status"] = "FROZEN"
        bucket.update(
            reservedQuantity=10,
            inTransitQuantity=20,
            distributedQuantity=30,
            receivedQuantity=bucket["availableQuantity"] + 60,
        )
    changes = [
        scenario(quantity=rng.randint(0, quantity))["modifications"][0],
        scenario("TEMPERATURE_CHANGE", temperatureDeltaCelsius=rng.uniform(-20, 20))[
            "modifications"
        ][0],
        scenario("OCCUPANCY_CHANGE", occupancyChangePercent=rng.uniform(-100, 100))[
            "modifications"
        ][0],
    ]
    definition = ScenarioDefinition.model_validate(
        dict(
            id=f"R-{seed}",
            name="Synthetic seeded plan",
            type="COMBINED_SCENARIO",
            modifications=changes,
        )
    )
    policy = policies(1.0)
    before = copy.deepcopy(body)
    base = frozen(body, policy)
    original_bytes = (base.source_json, base.weather_json, base.result_json)
    result = simulate(base, definition, policy, FIXTURE_TIME)
    invariants(base.result())
    invariants(result)
    assert result == simulate(base, definition, policy, FIXTURE_TIME)
    assert original_bytes == (base.source_json, base.weather_json, base.result_json)
    assert body == before
    assert result.weather_snapshot_version == base.weather_snapshot_version
    for shelter in result.planning_shelters:
        assert shelter.people >= 0
        assert (
            shelter.vulnerable_population is None
            or 0 <= shelter.vulnerable_population <= shelter.people
        )


def test_population_rounding_absolute_delta_and_unknown_vulnerability():
    assert changed_occupancy(2, OccupancyChange(shelter_id="S", occupancy_change_percent=25.0)) == 3
    assert changed_occupancy(10, OccupancyChange(shelter_id="S", occupancy_delta=-3)) == 7
    assert changed_occupancy(10, OccupancyChange(shelter_id="S", new_occupancy=0)) == 0
    shelter = SimulationBaselineInput.model_validate(simulation_baseline((0,), (0,))).shelters[0]
    shelter.people = shelter.current_occupancy = 0
    assert projected_vulnerability(shelter, 0) == 0
    assert projected_vulnerability(shelter, 10) is None
    with pytest.raises(ValueError):
        projected_vulnerability(shelter, 10, 11)
    with pytest.raises(ValidationError):
        OccupancyChange(shelter_id="S", new_occupancy=10, occupancy_delta=1)


def test_policy_changes_cannot_reuse_a_frozen_baseline():
    base = frozen()
    with pytest.raises(ValueError):
        simulate(base, ScenarioDefinition.model_validate(scenario()), policies(1.0), FIXTURE_TIME)


def test_conservation_guard_rejects_corruption():
    _, result = run()
    result.allocation.recommendations[0].quantity += 1
    with pytest.raises(RuntimeError, match="inventory conservation"):
        verify_conservation(result.allocation)


@pytest.mark.parametrize(
    "kind", ["ADDITIONAL_DONATION", "INVENTORY_REDUCTION", "COLLECTION_CENTRE_UNAVAILABLE"]
)
def test_stock_changes_reuse_frozen_risk_and_demand_without_recalculation(monkeypatch, kind):
    base = frozen()

    def forbidden(*args, **kwargs):
        raise AssertionError("Unaffected frozen shelter calculations must be reused")

    monkeypatch.setattr("app.algorithms.simulation.calculate_shelter", forbidden)
    result = simulate(
        base, ScenarioDefinition.model_validate(scenario(kind)), policies(), FIXTURE_TIME
    )
    assert result.recalculated_shelter_ids == [] and result.reused_shelter_ids == [
        "SH-000",
        "SH-001",
        "SH-002",
    ]
    invariants(result)


def test_targeted_temperature_recalculates_only_affected_shelter():
    base, after = run(scenario("TEMPERATURE_CHANGE", shelterIds=["SH-001"]))
    assert after.recalculated_shelter_ids == ["SH-001"] and after.reused_shelter_ids == [
        "SH-000",
        "SH-002",
    ]
    assert after.weather_snapshots[0] == base.weather()[0]
    assert (
        after.allocation.demand_context[0].risk_context
        == base.result().allocation.demand_context[0].risk_context
    )


def test_projected_aggregate_overflow_is_partial_and_never_unsafe_json():
    changes = [
        scenario("REQUIREMENT_CHANGE", shelterId=sid, newRequiredQuantity=2**53 - 1)[
            "modifications"
        ][0]
        for sid in ("SH-000", "SH-001")
    ]
    definition = dict(
        id="LARGE",
        name="Large hypothetical requirements",
        type="COMBINED_SCENARIO",
        modifications=changes,
    )
    _, after = run(definition, simulation_baseline((100, 100), (200,)))
    assert after.resource_metrics[0].net_unmet_demand is None
    assert after.resource_metrics[0].recommended_allocation == 0
    assert after.resource_metrics[0].total_required_resources is None
    assert after.manual_review_required
    invariants(after)


def test_unknown_projection_inputs_do_not_get_a_guessed_planning_risk():
    body = simulation_baseline((100,), (100,))
    body["shelters"][0]["requirements"] = body["shelters"][0]["requirements"][:1]
    _, after = run(body=body)
    assert after.allocation.demand_context[0].risk_context.risk_score is None
    assert any(
        issue.code == "INCOMPLETE_PLANNING_RISK_INPUTS"
        for issue in after.allocation.demand_context[0].risk_context.data_quality.issues
    )
    assert not after.allocation.recommendations


@pytest.mark.parametrize("corruption", ["duplicate", "demand"])
def test_conservation_guard_checks_duplicate_lines_and_destination_balances(corruption):
    _, result = run()
    if corruption == "duplicate":
        result.allocation.recommendations.append(result.allocation.recommendations[0])
    else:
        result.allocation.unfulfilled_demand[0].remaining_net_demand += 1
    with pytest.raises(RuntimeError):
        verify_conservation(result.allocation)
