"""Apply typed hypothetical operations to independent copies, never caller models."""

from dataclasses import dataclass
from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal

from pydantic import ValidationError

from app.algorithms.demand_estimation import checked_quantity, projected_occupancy
from app.algorithms.risk_scoring import decimal_value
from app.core.simulation_config import SimulationConfig
from app.core.simulation_errors import ScenarioRejected
from app.schemas.allocation import BatchAllocationRequest
from app.schemas.demand import AuthorizedFutureRequirement, OccupancyProjection, ShelterDemandPlan
from app.schemas.resources import Shelter
from app.schemas.simulation import (
    AdditionalDonation,
    CentreUnavailable,
    InventoryAdjustment,
    InventoryReduction,
    OccupancyChange,
    RequirementChange,
    ScenarioDefinition,
    ScenarioIssue,
    ShelterWeatherSnapshot,
    TemperatureChange,
)

TEMPERATURE_FIELDS = (
    "current_temperature",
    "apparent_temperature",
    "minimum_temperature",
    "maximum_temperature",
    "average_temperature",
    "minimum_apparent_temperature",
)
ORDER = {
    name: index
    for index, name in enumerate(
        (
            "TEMPERATURE_CHANGE",
            "COLLECTION_CENTRE_UNAVAILABLE",
            "ADDITIONAL_DONATION",
            "INVENTORY_REDUCTION",
            "OCCUPANCY_CHANGE",
            "REQUIREMENT_CHANGE",
            "DELIVERY_DELAY",
        )
    )
}


@dataclass
class AppliedScenario:
    snapshot: BatchAllocationRequest
    weather: list[ShelterWeatherSnapshot]
    inventory_adjustments: list[InventoryAdjustment]
    vulnerability_overrides: dict[str, int]
    assumptions: list[str]


def changed_occupancy(baseline: int, change: OccupancyChange) -> int:
    if change.new_occupancy is not None:
        return change.new_occupancy
    if change.occupancy_delta is not None:
        return checked_quantity(baseline + change.occupancy_delta)
    assert change.occupancy_change_percent is not None
    value = Decimal(baseline) * (1 + decimal_value(change.occupancy_change_percent) / 100)
    return checked_quantity(int(value.to_integral_value(rounding=ROUND_HALF_UP)))


def projected_vulnerability(
    shelter: Shelter, population: int, override: int | None = None
) -> int | None:
    if override is not None:
        if override > population:
            raise ValueError("Vulnerable population exceeds hypothetical occupancy")
        return override
    if shelter.vulnerable_population is None:
        return None
    if shelter.people == 0:
        return 0 if population == 0 else None
    # Exact integer ceiling, avoiding drift from a floating point percentage.
    return min(
        population,
        (shelter.vulnerable_population * population + shelter.people - 1) // shelter.people,
    )


def scenario_issues(
    source: BatchAllocationRequest,
    weather: list[ShelterWeatherSnapshot],
    scenario: ScenarioDefinition,
    config: SimulationConfig,
) -> list[ScenarioIssue]:
    issues: list[ScenarioIssue] = []
    shelters = {s.id: s for s in source.shelters}
    centres = {c.id for c in source.collection_centres}
    buckets = {(b.collection_centre_id, b.resource_type): b for b in source.inventory}
    shipments = {s.allocation_id: s for s in source.confirmed_incoming or []}
    plans = {p.shelter_id: p for p in source.plans}
    seen: set[tuple[str, ...]] = set()
    temperatures: set[str] = set()
    if len(scenario.modifications) > config.max_modifications:
        issues.append(ScenarioIssue(code="MODIFICATION_LIMIT", message="Too many modifications"))
    for index, change in enumerate(scenario.modifications):
        codes: list[str] = []
        key: tuple[str, ...]
        if isinstance(change, TemperatureChange):
            targets = set(change.shelter_ids or shelters)
            key = (change.type, *sorted(targets))
            if not targets <= shelters.keys():
                codes.append("UNKNOWN_SHELTER")
            if targets & temperatures:
                codes.append("CONTRADICTORY_TEMPERATURE_CHANGES")
            temperatures |= targets
            if abs(change.temperature_delta_celsius) > config.max_temperature_delta_celsius:
                codes.append("TEMPERATURE_DELTA_LIMIT")
            for entry in weather:
                if (
                    entry.shelter_id in targets
                    and entry.weather is not None
                    and any(
                        value is not None
                        and not -150 <= value + change.temperature_delta_celsius <= 100
                        for field in TEMPERATURE_FIELDS
                        if (value := getattr(entry.weather, field)) is not None
                    )
                ):
                    codes.append("TEMPERATURE_OUT_OF_RANGE")
        elif isinstance(change, AdditionalDonation | InventoryReduction):
            key = ("INVENTORY", change.centre_id, change.resource_type.value)
            bucket = buckets.get((change.centre_id, change.resource_type))
            if change.centre_id not in centres:
                codes.append("UNKNOWN_CENTRE")
            if change.resource_type not in source.resource_types:
                codes.append("RESOURCE_NOT_SELECTED")
            if bucket is None:
                codes.append("MISSING_INVENTORY_BUCKET")
            elif isinstance(change, InventoryReduction):
                if change.quantity > bucket.available_quantity:
                    codes.append("REDUCTION_EXCEEDS_AVAILABLE")
            else:
                try:
                    checked_quantity(bucket.received_quantity + change.quantity)
                    checked_quantity(
                        sum(
                            b.available_quantity
                            for b in source.inventory
                            if b.resource_type == change.resource_type
                        )
                        + change.quantity
                    )
                except ValueError:
                    codes.append("INVENTORY_OVERFLOW")
        elif isinstance(change, OccupancyChange):
            key = (change.type, change.shelter_id)
            if change.shelter_id not in shelters:
                codes.append("UNKNOWN_SHELTER")
            else:
                shelter = shelters[change.shelter_id]
                plan = plans.get(shelter.id, ShelterDemandPlan(shelter_id=shelter.id))
                try:
                    population = changed_occupancy(projected_occupancy(shelter, plan), change)
                    projected_vulnerability(shelter, population, change.new_vulnerable_population)
                except ValueError:
                    codes.append("INVALID_PROJECTED_POPULATION")
        elif isinstance(change, RequirementChange):
            key = (change.type, change.shelter_id, change.resource_type.value)
            if change.shelter_id not in shelters:
                codes.append("UNKNOWN_SHELTER")
            if change.resource_type not in source.resource_types:
                codes.append("RESOURCE_NOT_SELECTED")
        elif isinstance(change, CentreUnavailable):
            key = (change.type, change.centre_id)
            if change.centre_id not in centres:
                codes.append("UNKNOWN_CENTRE")
        else:
            key = (change.type, change.allocation_id)
            shipment = shipments.get(change.allocation_id)
            if shipment is None:
                codes.append("UNKNOWN_SHIPMENT")
            elif shipment.excluded_from_incoming:
                codes.append("SHIPMENT_NOT_ACTIVE")
            elif shipment.expected_arrival_at is None:
                codes.append("MISSING_ORIGINAL_ARRIVAL")
            elif change.new_expected_arrival_at <= shipment.expected_arrival_at:
                codes.append("ARRIVAL_MUST_BE_DELAYED")
        if key in seen:
            codes.append("CONTRADICTORY_OR_DUPLICATE_CHANGE")
        seen.add(key)
        issues.extend(
            ScenarioIssue(
                code=code, message=code.replace("_", " ").lower(), modification_index=index
            )
            for code in sorted(set(codes))
        )
    return issues


def apply_scenario(
    source: BatchAllocationRequest,
    weather: list[ShelterWeatherSnapshot],
    scenario: ScenarioDefinition,
    config: SimulationConfig,
) -> AppliedScenario:
    issues = scenario_issues(source, weather, scenario, config)
    if issues:
        raise ScenarioRejected(issues)
    derived = source.model_copy(deep=True)
    derived_weather = [entry.model_copy(deep=True) for entry in weather]
    shelters = {s.id: s for s in derived.shelters}
    centres = {c.id: c for c in derived.collection_centres}
    buckets = {(b.collection_centre_id, b.resource_type): b for b in derived.inventory}
    plans = {p.shelter_id: p for p in derived.plans}
    shipments = {s.allocation_id: s for s in derived.confirmed_incoming or []}
    adjustments: list[InventoryAdjustment] = []
    overrides: dict[str, int] = {}
    assumptions: list[str] = []
    ordered = sorted(scenario.modifications, key=lambda m: (ORDER[m.type], m.model_dump_json()))
    for change in ordered:
        if isinstance(change, TemperatureChange):
            targets = set(change.shelter_ids or shelters)
            for entry in derived_weather:
                if entry.shelter_id in targets and entry.weather is not None:
                    for field in TEMPERATURE_FIELDS:
                        value = getattr(entry.weather, field)
                        if value is not None:
                            setattr(entry.weather, field, value + change.temperature_delta_celsius)
            assumptions.append(
                f"Temperature delta {change.temperature_delta_celsius:+g} Celsius for "
                f"{', '.join(sorted(targets))}; equal air/apparent shift, "
                "unchanged wind and temperature drop."
            )
        elif isinstance(change, CentreUnavailable):
            centres[change.centre_id].status = "INACTIVE"
            assumptions.append(
                f"{change.centre_id} supplies no new recommendations; existing commitments remain."
            )
        elif isinstance(change, AdditionalDonation | InventoryReduction):
            bucket = buckets[change.centre_id, change.resource_type]
            initial, received = bucket.available_quantity, bucket.received_quantity
            donation = change.quantity if isinstance(change, AdditionalDonation) else 0
            reduction = change.quantity if isinstance(change, InventoryReduction) else 0
            bucket.available_quantity += donation - reduction
            bucket.received_quantity += donation - reduction
            if bucket.total_received_quantity is not None:
                bucket.total_received_quantity = bucket.received_quantity
            if bucket.availability is not None:
                bucket.availability = "AVAILABLE" if bucket.available_quantity else "OUT_OF_STOCK"
            if bucket.low_stock is not None and bucket.low_stock_threshold is not None:
                bucket.low_stock = bucket.available_quantity <= bucket.low_stock_threshold
            adjustments.append(
                InventoryAdjustment(
                    inventory_id=bucket.id,
                    initial_available=initial,
                    hypothetical_received=donation,
                    unavailable_quantity=reduction,
                    simulated_available=bucket.available_quantity,
                    source_received=received,
                    simulated_accounted_received=bucket.received_quantity,
                )
            )
            assumptions.append(
                f"{bucket.id}: hypothetical receipt {donation}, unavailable {reduction}; "
                "reserved/in-transit/distributed stock and original version preserved. "
                "Simulated accounted receipt excludes unavailable stock; "
                "source receipt remains in the adjustment ledger."
            )
        elif isinstance(change, OccupancyChange):
            shelter = shelters[change.shelter_id]
            plan = plans.setdefault(shelter.id, ShelterDemandPlan(shelter_id=shelter.id))
            original = projected_occupancy(shelter, plan)
            population = changed_occupancy(original, change)
            plan.projection = OccupancyProjection(
                current_occupancy=shelter.people,
                projected_occupancy=population,
                forecast_hours=derived.forecast_hours,
                generated_at=derived.snapshot_generated_at,
                source="SIMULATION_ONLY_OCCUPANCY_CHANGE",
            )
            if change.new_vulnerable_population is not None:
                overrides[shelter.id] = change.new_vulnerable_population
            assumptions.append(
                f"{shelter.id}: projected occupancy {original} -> {population}, "
                "HALF_UP rounding; verified requirements retained "
                "and explicit resource policies applied."
            )
        elif isinstance(change, RequirementChange):
            plan = plans.setdefault(
                change.shelter_id, ShelterDemandPlan(shelter_id=change.shelter_id)
            )
            plan.future_requirements = [
                r for r in plan.future_requirements if r.resource_type != change.resource_type
            ]
            plan.future_requirements.append(
                AuthorizedFutureRequirement(
                    resource_type=change.resource_type,
                    required_quantity=change.new_required_quantity,
                    effective_at=derived.snapshot_generated_at + timedelta(microseconds=1),
                    authorization_reference="SIMULATION_ONLY",
                    source="HYPOTHETICAL_SIMULATION",
                )
            )
            assumptions.append(
                f"{change.shelter_id} {change.resource_type.value}: hypothetical projected "
                f"requirement {change.new_required_quantity}; "
                "current verified requirement unchanged. "
                "SIMULATION_ONLY is a planning marker, not real authorization."
            )
        else:
            shipments[change.allocation_id].expected_arrival_at = change.new_expected_arrival_at
            assumptions.append(
                f"{change.allocation_id}: assumed arrival "
                f"{change.new_expected_arrival_at.isoformat()}; "
                "current commitment retained, horizon eligibility recalculated once."
            )
    for plan in plans.values():
        plan.future_requirements.sort(
            key=lambda r: list(type(r.resource_type)).index(r.resource_type)
        )
    derived.plans = sorted(plans.values(), key=lambda p: p.shelter_id)
    # Re-run the existing scope, planning and aggregate-safe-integer validators.
    try:
        derived = BatchAllocationRequest.model_validate(derived.model_dump())
    except ValidationError:
        raise ScenarioRejected(
            [
                ScenarioIssue(
                    code="INVALID_COMBINED_RESULT",
                    message="Combined changes exceed safe aggregate or planning limits",
                )
            ]
        ) from None
    return AppliedScenario(derived, derived_weather, adjustments, overrides, assumptions)
