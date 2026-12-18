"""Pure scenario pipeline and byte-frozen, content-addressed baseline snapshots."""

import hashlib
import json
from dataclasses import dataclass
from datetime import datetime

from pydantic import TypeAdapter

from app.algorithms.allocation import allocate
from app.algorithms.demand_estimation import estimate_demand
from app.algorithms.risk_scoring import assess_shelter
from app.algorithms.scenario_modifications import (
    AppliedScenario,
    apply_scenario,
    projected_vulnerability,
)
from app.core.allocation_config import AllocationConfig
from app.core.demand_config import DemandConfig
from app.core.risk_config import RiskConfig
from app.core.simulation_config import SimulationConfig
from app.schemas.allocation import BatchAllocationRequest
from app.schemas.demand import DemandEstimate, DemandIncoming, ShelterDemandPlan
from app.schemas.resources import ResourceRequirement, ResourceType, Shelter
from app.schemas.risk import DataQuality, DataQualityState, QualityIssue, RiskAssessment
from app.schemas.simulation import (
    DeliveryDelay,
    OccupancyChange,
    RequirementChange,
    ScenarioDefinition,
    ShelterWeatherSnapshot,
    SimulationPoint,
    TemperatureChange,
)
from app.schemas.weather import WeatherData
from app.utils.simulation_metrics import simulation_metrics, verify_conservation

WEATHER_ADAPTER = TypeAdapter(list[ShelterWeatherSnapshot])


def canonical_json(value: object) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")


def fingerprint(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


@dataclass(frozen=True)
class SimulationPolicies:
    simulation: SimulationConfig
    risk: RiskConfig
    demand: DemandConfig
    allocation: AllocationConfig

    def frozen_configuration(self) -> bytes:
        return canonical_json(
            {
                "simulation": self.simulation.model_dump(mode="json"),
                "risk": self.risk.model_dump(mode="json"),
                "demand": self.demand.model_dump(mode="json"),
                "allocation": self.allocation.model_dump(mode="json"),
            }
        )


@dataclass(frozen=True)
class FrozenSimulationBaseline:
    """Only immutable primitives/bytes, including baseline calculations and policy."""

    source_json: bytes
    weather_json: bytes
    result_json: bytes
    configuration_json: bytes
    snapshot_version: str
    weather_snapshot_version: str
    configuration_version: str

    def source(self) -> BatchAllocationRequest:
        return BatchAllocationRequest.model_validate_json(self.source_json)

    def weather(self) -> list[ShelterWeatherSnapshot]:
        return WEATHER_ADAPTER.validate_json(self.weather_json)

    def result(self) -> SimulationPoint:
        return SimulationPoint.model_validate_json(self.result_json)


def canonical_source(source: BatchAllocationRequest) -> BatchAllocationRequest:
    result = source.model_copy(deep=True)
    result.shelters.sort(key=lambda s: s.id)
    for shelter in result.shelters:
        shelter.requirements.sort(key=lambda r: list(ResourceType).index(r.resource_type))
    result.collection_centres.sort(key=lambda c: c.id)
    result.inventory.sort(key=lambda b: b.id)
    if result.confirmed_incoming is not None:
        result.confirmed_incoming.sort(key=lambda i: i.allocation_id)
    result.plans.sort(key=lambda p: p.shelter_id)
    for plan in result.plans:
        plan.future_requirements.sort(key=lambda r: list(ResourceType).index(r.resource_type))
    result.resource_types = list(result.selected_resources())
    # Cached scores are context only. Simulation always recomputes risk from frozen weather.
    result.risk_snapshots = []
    return result


def planning_shelter(shelter: Shelter, estimate: DemandEstimate, override: int | None) -> Shelter:
    population = estimate.projected_occupancy
    requirements = [
        ResourceRequirement(
            resource_type=row.resource_type,
            required_quantity=row.weather_adjusted_required,
            available_quantity=row.projected_available,
        )
        for row in estimate.resources
        if row.weather_adjusted_required is not None and row.projected_available is not None
    ]
    blanket = next(row for row in estimate.resources if row.resource_type == ResourceType.BLANKET)
    return Shelter.model_validate(
        shelter.model_copy(
            deep=True,
            update=dict(
                people=population,
                current_occupancy=population,
                vulnerable_population=projected_vulnerability(shelter, population, override),
                needed=blanket.weather_adjusted_required
                if blanket.weather_adjusted_required is not None
                else shelter.needed,
                received=blanket.projected_available
                if blanket.projected_available is not None
                else shelter.received,
                requirements=requirements,
                over_capacity=population > shelter.max_capacity
                if shelter.max_capacity is not None
                else None,
            ),
        ).model_dump()
    )


def calculate_shelter(
    source: BatchAllocationRequest,
    shelter: Shelter,
    records: list[DemandIncoming] | None,
    weather: WeatherData | None,
    plan: ShelterDemandPlan,
    override: int | None,
    policies: SimulationPolicies,
) -> tuple[RiskAssessment, DemandEstimate, Shelter]:
    reference = source.snapshot_generated_at
    totals = (
        None
        if records is None
        else {
            resource: sum(
                r.quantity
                for r in records
                if r.resource_type == resource and not r.excluded_from_incoming
            )
            for resource in ResourceType
        }
    )
    current = assess_shelter(
        shelter, totals, weather, policies.risk, source.forecast_hours, reference
    )
    estimate = estimate_demand(
        shelter,
        plan,
        records,
        current,
        policies.demand,
        source.forecast_hours,
        reference,
        reference,
    )
    projected = planning_shelter(shelter, estimate, override)
    future_incoming = {
        row.resource_type: row.eligible_incoming_quantity for row in estimate.resources
    }
    future = assess_shelter(
        projected,
        {resource: value for resource, value in future_incoming.items() if value is not None},
        weather,
        policies.risk,
        source.forecast_hours,
        reference,
    )
    if any(
        row.weather_adjusted_required is None
        or row.eligible_incoming_quantity is None
        or row.projected_available is None
        for row in estimate.resources
    ):
        future.risk_score = future.classification = future.risk_level = None
        future.provisional = future.manual_review_required = True
        future.eligible_for_ranking = False
        future.data_quality = DataQuality(
            state=DataQualityState.INSUFFICIENT_DATA,
            issues=[
                *future.data_quality.issues,
                QualityIssue(
                    code="INCOMPLETE_PLANNING_RISK_INPUTS",
                    message="Incomplete planning quantities prevent projected risk scoring",
                ),
            ],
        )
    estimate.risk_context = future
    return current, estimate, projected


def calculate_point(
    applied: AppliedScenario,
    scenario_id: str,
    policies: SimulationPolicies,
    snapshot_version: str,
    weather_version: str,
    generated_at: datetime,
    *,
    cached: SimulationPoint | None = None,
    affected: set[str] | None = None,
) -> SimulationPoint:
    source = canonical_source(applied.snapshot)
    reference = source.snapshot_generated_at
    weather = {entry.shelter_id: entry.weather for entry in applied.weather}
    plans = {plan.shelter_id: plan for plan in source.plans}
    grouped: dict[str, list[DemandIncoming]] = {}
    if source.confirmed_incoming is not None:
        for item in source.confirmed_incoming:
            grouped.setdefault(item.shelter_id, []).append(item)
    current_risks: list[RiskAssessment] = []
    estimates: list[DemandEstimate] = []
    planned: list[Shelter] = []
    input_issues: dict[str, list[str]] = {}
    warnings: list[str] = []
    recalculate = {s.id for s in source.shelters} if cached is None else (affected or set())
    cached_risks = (
        {} if cached is None else {r.shelter_id: r for r in cached.current_state_risk_assessments}
    )
    cached_estimates = (
        {} if cached is None else {e.shelter_id: e for e in cached.allocation.demand_context}
    )
    cached_shelters = {} if cached is None else {s.id: s for s in cached.planning_shelters}
    for shelter in source.shelters:
        records = grouped.get(shelter.id, []) if source.confirmed_incoming is not None else None
        if shelter.id in recalculate:
            current, estimate, projected = calculate_shelter(
                source,
                shelter,
                records,
                weather.get(shelter.id),
                plans.get(shelter.id, ShelterDemandPlan(shelter_id=shelter.id)),
                applied.vulnerability_overrides.get(shelter.id),
                policies,
            )
        else:
            current = cached_risks[shelter.id].model_copy(deep=True)
            estimate = cached_estimates[shelter.id].model_copy(deep=True)
            projected = cached_shelters[shelter.id].model_copy(deep=True)
        current_risks.append(current)
        planned.append(projected)
        if any(
            issue.code == "INCOMPLETE_PLANNING_RISK_INPUTS"
            for issue in estimate.risk_context.data_quality.issues
        ):
            input_issues.setdefault(shelter.id, []).append("INCOMPLETE_PLANNING_RISK_INPUTS")
        estimates.append(estimate)
        if estimate.projected_occupancy != shelter.people:
            for resource in source.selected_resources():
                policy = policies.demand.for_resource(resource)
                plan = plans.get(shelter.id)
                if policy.per_person is None and not (
                    plan and any(r.resource_type == resource for r in plan.future_requirements)
                ):
                    warnings.append(
                        f"{shelter.id} {resource.value}: occupancy changed without a per-person "
                        "policy; verified requirement retained, no new demand rate invented."
                    )
    # Scope/stock were validated above and each planning shelter is individually validated.
    # Prepared projected quantities are not new verified input requirements. The allocator
    # reports aggregate projected overflow as unknown/manual review, as in Phase 05.
    allocation_input = source.model_copy(deep=True, update={"shelters": planned, "plans": []})
    result = allocate(
        allocation_input,
        estimates,
        policies.allocation,
        reference,
        input_issues,
        _simulation_only=True,
    )
    verify_conservation(result)
    resource_metrics, shelter_metrics = simulation_metrics(source, planned, result)
    stale_source = (
        generated_at - reference
    ).total_seconds() > policies.allocation.max_snapshot_age_seconds
    stale_weather = sorted(
        sid
        for sid, value in weather.items()
        if value is not None and (value.is_stale or generated_at >= value.expires_at)
    )
    if stale_source or stale_weather:
        warnings.append(
            "Historical/stale source data: calculated at the frozen snapshot time, "
            "not current operational conditions. Manual review required."
        )
    if any(value is None for value in weather.values()):
        warnings.append(
            "Missing weather: known demand/stock metrics retained; unknown risk is not zero."
        )
    if any(
        value and (value.is_synthetic or value.source == "SYNTHETIC_FIXTURE")
        for value in weather.values()
    ):
        warnings.append(
            "Synthetic weather supports hypothetical planning only; provenance retained."
        )
    manual = (
        stale_source
        or bool(stale_weather)
        or any(row.manual_review_required for row in shelter_metrics)
    )
    derived_version = fingerprint(
        canonical_json(
            {
                "source": source.model_dump(mode="json"),
                "weather": [
                    entry.model_dump(mode="json")
                    for entry in sorted(applied.weather, key=lambda w: w.shelter_id)
                ],
                "vulnerabilityOverrides": applied.vulnerability_overrides,
            }
        )
    )
    return SimulationPoint(
        scenario_id=scenario_id,
        source_snapshot=source,
        planning_shelters=planned,
        weather_snapshots=sorted(applied.weather, key=lambda w: w.shelter_id),
        current_state_risk_assessments=current_risks,
        allocation=result,
        resource_metrics=resource_metrics,
        shelter_metrics=shelter_metrics,
        inventory_adjustments=applied.inventory_adjustments,
        recalculated_shelter_ids=sorted(recalculate),
        reused_shelter_ids=sorted(s.id for s in source.shelters if s.id not in recalculate),
        warnings=warnings,
        assumptions=[*policies.simulation.assumptions, *applied.assumptions],
        manual_review_required=manual,
        source_snapshot_stale_at_execution=stale_source,
        weather_stale_at_execution_shelter_ids=stale_weather,
        snapshot_version=snapshot_version,
        weather_snapshot_version=weather_version,
        derived_snapshot_version=derived_version,
    )


def freeze_baseline(
    source: BatchAllocationRequest,
    weather: list[ShelterWeatherSnapshot],
    policies: SimulationPolicies,
    generated_at: datetime,
) -> FrozenSimulationBaseline:
    source_json = canonical_json(canonical_source(source).model_dump(mode="json"))
    weather_json = canonical_json(
        [w.model_dump(mode="json") for w in sorted(weather, key=lambda w: w.shelter_id)]
    )
    configuration_json = policies.frozen_configuration()
    snapshot_version = fingerprint(source_json + weather_json + configuration_json)
    weather_version = fingerprint(weather_json)
    # Decode before calculating: even baseline calculations cannot mutate the stored source.
    point = calculate_point(
        AppliedScenario(
            BatchAllocationRequest.model_validate_json(source_json),
            WEATHER_ADAPTER.validate_json(weather_json),
            [],
            {},
            [],
        ),
        "BASELINE",
        policies,
        snapshot_version,
        weather_version,
        generated_at,
    )
    return FrozenSimulationBaseline(
        source_json,
        weather_json,
        point.model_dump_json().encode(),
        configuration_json,
        snapshot_version,
        weather_version,
        fingerprint(configuration_json),
    )


def simulate(
    frozen: FrozenSimulationBaseline,
    scenario: ScenarioDefinition,
    policies: SimulationPolicies,
    generated_at: datetime,
) -> SimulationPoint:
    if frozen.configuration_json != policies.frozen_configuration():
        raise ValueError("Simulation policy differs from the frozen baseline")
    applied = apply_scenario(frozen.source(), frozen.weather(), scenario, policies.simulation)
    affected: set[str] = set()
    shipments = {r.allocation_id: r.shelter_id for r in applied.snapshot.confirmed_incoming or []}
    for change in scenario.modifications:
        if isinstance(change, TemperatureChange):
            affected.update(change.shelter_ids or [s.id for s in applied.snapshot.shelters])
        elif isinstance(change, OccupancyChange | RequirementChange):
            affected.add(change.shelter_id)
        elif isinstance(change, DeliveryDelay):
            affected.add(shipments[change.allocation_id])
    return calculate_point(
        applied,
        scenario.id,
        policies,
        frozen.snapshot_version,
        frozen.weather_snapshot_version,
        generated_at,
        cached=frozen.result(),
        affected=affected,
    )
