"""Pure resource-specific planning; verified current calculations come from risk utilities."""

from datetime import datetime, timedelta
from decimal import ROUND_CEILING, Decimal

from app.algorithms.risk_scoring import decimal_value
from app.core.demand_config import DemandConfig, DemandSeverityThresholds
from app.schemas.common import MAX_SAFE_INTEGER
from app.schemas.demand import (
    DemandClassification,
    DemandEstimate,
    DemandHours,
    DemandIncoming,
    DemandQuality,
    DemandQualityState,
    IncomingTiming,
    ResourceDemand,
    ResourceDemandTotal,
    ShelterDemandPlan,
    ShortageSeverity,
)
from app.schemas.resources import ResourceType, Shelter
from app.schemas.risk import QualityIssue, ResourceShortage, RiskAssessment
from app.utils.demand_explanations import resource_explanation


def checked_quantity(value: int) -> int:
    if type(value) is not int or not 0 <= value <= MAX_SAFE_INTEGER:
        raise ValueError("Quantity must be a non-negative safe integer")
    return value


def physical_shortage(required: int, available: int) -> int:
    return max(0, checked_quantity(required) - checked_quantity(available))


def net_demand(required: int, available: int, incoming: int) -> int:
    return max(0, physical_shortage(required, available) - checked_quantity(incoming))


def ceiling_quantity(population: int, rate: float) -> int:
    checked_quantity(population)
    ratio = decimal_value(rate)
    if ratio < 0:
        raise ValueError("Planning rate cannot be negative")
    return checked_quantity(
        int((Decimal(population) * ratio).to_integral_value(rounding=ROUND_CEILING))
    )


def projected_occupancy(shelter: Shelter, plan: ShelterDemandPlan) -> int:
    projection = plan.projection
    if projection is None:
        return shelter.people
    if projection.projected_occupancy is not None:
        return projection.projected_occupancy
    return checked_quantity(
        shelter.people + (projection.expected_arrivals or 0) - (projection.expected_departures or 0)
    )


def classification(current: int | None, projected: int | None, hours: int) -> DemandClassification:
    if current is None or projected is None:
        return "INSUFFICIENT_DATA"
    if current > 0:
        return "CURRENT_AND_PROJECTED_SHORTAGE" if hours and projected > 0 else "CURRENT_SHORTAGE"
    return "PROJECTED_SHORTAGE" if projected > 0 else "NO_SHORTAGE"


def severity(
    required: int | None, demand: int | None, thresholds: DemandSeverityThresholds
) -> ShortageSeverity:
    if required is None or demand is None:
        return "UNKNOWN"
    if demand == 0:
        return "NONE"
    ratio = Decimal(demand) / required
    if ratio >= decimal_value(thresholds.critical):
        return "CRITICAL"
    if ratio >= decimal_value(thresholds.high):
        return "HIGH"
    if ratio >= decimal_value(thresholds.moderate):
        return "MODERATE"
    return "LOW"


def safe_sum(values: list[int]) -> int | None:
    result = sum(values)
    return result if result <= MAX_SAFE_INTEGER else None


def incoming_timing(
    records: list[DemandIncoming] | None,
    row: ResourceShortage,
    hours: DemandHours,
    as_of: datetime,
) -> IncomingTiming:
    if records is None:
        return IncomingTiming(
            eligible_quantity=row.confirmed_incoming_quantity if hours == 0 else 0,
            unknown_arrival_quantity=row.confirmed_incoming_quantity,
            late_arrival_quantity=0,
            overdue_quantity=0,
            excluded_quantity=0,
            conservative=bool(hours) and row.confirmed_incoming_quantity != 0,
        )
    eligible, unknown, late, overdue, excluded = [], [], [], [], []
    end = as_of + timedelta(hours=hours)
    for record in records:
        if record.excluded_from_incoming:
            excluded.append(record.quantity)
        elif hours == 0:
            eligible.append(record.quantity)
            if record.expected_arrival_at is None:
                unknown.append(record.quantity)
        elif record.expected_arrival_at is None:
            unknown.append(record.quantity)
        elif record.expected_arrival_at < as_of:
            overdue.append(record.quantity)
        elif record.expected_arrival_at <= end:
            eligible.append(record.quantity)
        else:
            late.append(record.quantity)
    return IncomingTiming(
        eligible_quantity=safe_sum(eligible),
        unknown_arrival_quantity=safe_sum(unknown),
        late_arrival_quantity=safe_sum(late),
        overdue_quantity=safe_sum(overdue),
        excluded_quantity=safe_sum(excluded),
        conservative=bool(hours and (unknown or late or overdue)),
    )


def weather_buffer(
    row: ResourceDemand,
    risk: RiskAssessment,
    config: DemandConfig,
    hours: DemandHours,
    as_of: datetime,
) -> None:
    policy = config.for_resource(row.resource_type).weather_buffer
    row.weather_adjusted_required = row.projected_required
    row.weather_adjusted_net_demand = row.projected_net_demand
    if hours == 0 or not policy.enabled or policy.ratio == 0:
        return
    weather = risk.weather
    checks: list[tuple[str, bool | None]] = []
    if (
        weather is not None
        and abs((weather.analyzed_at - as_of).total_seconds())
        <= config.weather_reference_tolerance_seconds
    ):
        if policy.cold_threshold_c is not None:
            checks.append(
                (
                    "COLD",
                    None
                    if risk.temperature_used is None
                    else risk.temperature_used <= policy.cold_threshold_c,
                )
            )
        if policy.wind_threshold_kph is not None:
            checks.append(
                (
                    "WIND",
                    None
                    if weather.maximum_wind_speed is None
                    else weather.maximum_wind_speed >= policy.wind_threshold_kph,
                )
            )
        if policy.drop_threshold_c is not None:
            checks.append(
                (
                    "TEMPERATURE_DROP",
                    None
                    if weather.temperature_drop is None
                    else weather.temperature_drop >= policy.drop_threshold_c,
                )
            )
    row.weather_triggers = [name for name, met in checks if met is True]
    if not row.weather_triggers and (not checks or any(met is None for _, met in checks)):
        row.weather_buffer_status = "UNAVAILABLE"
        row.weather_buffer_quantity = row.weather_adjusted_required = (
            row.weather_adjusted_net_demand
        ) = None
        row.issues.append("WEATHER_BUFFER_UNAVAILABLE")
        return
    if not row.weather_triggers:
        row.weather_buffer_status = "NOT_TRIGGERED"
        return
    if (
        row.projected_required is None
        or row.projected_available is None
        or row.eligible_incoming_quantity is None
    ):
        row.weather_buffer_status = "UNAVAILABLE"
        row.weather_buffer_quantity = row.weather_adjusted_required = (
            row.weather_adjusted_net_demand
        ) = None
        row.issues.append("WEATHER_BUFFER_INPUT_MISSING")
        return
    try:
        amount = ceiling_quantity(row.projected_required, policy.ratio)
        adjusted = checked_quantity(row.projected_required + amount)
        row.weather_buffer_quantity, row.weather_adjusted_required = amount, adjusted
        row.weather_adjusted_net_demand = net_demand(
            adjusted, row.projected_available, row.eligible_incoming_quantity
        )
        row.weather_buffer_status = "APPLIED"
        row.weather_buffer_provisional = bool(
            weather and (weather.is_stale or weather.is_synthetic)
        )
        if row.weather_buffer_provisional:
            row.issues.append("PROVISIONAL_WEATHER_BUFFER")
    except ValueError:
        row.weather_buffer_status = "UNAVAILABLE"
        row.weather_buffer_quantity = row.weather_adjusted_required = (
            row.weather_adjusted_net_demand
        ) = None
        row.issues.append("WEATHER_BUFFER_QUANTITY_OVERFLOW")


def estimate_resource(
    current: ResourceShortage,
    plan: ShelterDemandPlan,
    population: int,
    records: list[DemandIncoming] | None,
    risk: RiskAssessment,
    config: DemandConfig,
    hours: DemandHours,
    as_of: datetime,
    occupancy_changed: bool,
) -> ResourceDemand:
    policy = config.for_resource(current.resource_type)
    timing = incoming_timing(records, current, hours, as_of)
    row = ResourceDemand(
        resource_type=current.resource_type,
        current_required=current.required_quantity,
        available_quantity=current.available_quantity,
        confirmed_incoming=current.confirmed_incoming_quantity,
        physical_shortage=current.physical_shortage,
        current_net_demand=current.net_unmet_demand,
        surplus_quantity=max(0, current.available_quantity - current.required_quantity)
        if current.available_quantity is not None and current.required_quantity is not None
        else None,
        projected_required=current.required_quantity,
        projected_available=current.available_quantity,
        projected_physical_shortage=None,
        eligible_incoming_quantity=timing.eligible_quantity,
        projected_net_demand=None,
        additional_projected_demand=None,
        requirement_projection_source="CURRENT_SNAPSHOT"
        if hours == 0
        else "VERIFIED_REQUIREMENTS_BASELINE",
        incoming_timing=timing,
        classification="INSUFFICIENT_DATA",
        current_severity="UNKNOWN",
        projected_severity="UNKNOWN",
        per_person_policy=policy.per_person,
        issues=list(current.issues),
    )
    update = next(
        (item for item in plan.future_requirements if item.resource_type == current.resource_type),
        None,
    )
    if hours:
        if update is not None:
            row.projected_required = update.required_quantity
            row.requirement_projection_source = "AUTHORIZED_UPDATE"
            row.authorization_reference = update.authorization_reference
            row.authorization_source = update.source
            row.requirement_effective_at = update.effective_at
        elif current.required_quantity is None:
            row.requirement_projection_source = "MISSING"
        elif policy.per_person is not None:
            try:
                row.policy_suggested_required = ceiling_quantity(population, policy.per_person)
                row.projected_required = max(
                    current.required_quantity, row.policy_suggested_required
                )
                row.requirement_projection_source = "PER_PERSON_POLICY"
            except ValueError:
                row.projected_required = None
                row.issues.append("PROJECTED_REQUIREMENT_OVERFLOW")
        elif occupancy_changed and current.required_quantity > 0:
            row.issues.append("OCCUPANCY_CHANGED_WITHOUT_RESOURCE_POLICY")
    if row.projected_required is not None and row.projected_available is not None:
        row.projected_physical_shortage = physical_shortage(
            row.projected_required, row.projected_available
        )
        if hours == 0:
            row.projected_net_demand = row.current_net_demand
        elif timing.eligible_quantity is not None:
            row.projected_net_demand = net_demand(
                row.projected_required, row.projected_available, timing.eligible_quantity
            )
    if timing.conservative and row.projected_physical_shortage:
        row.issues.append("CONSERVATIVE_INCOMING_TIMING")
    if row.projected_net_demand is not None and row.current_net_demand is not None:
        row.additional_projected_demand = max(0, row.projected_net_demand - row.current_net_demand)
    row.classification = classification(row.current_net_demand, row.projected_net_demand, hours)
    row.current_severity = severity(row.current_required, row.current_net_demand, config.severity)
    row.projected_severity = severity(
        row.projected_required, row.projected_net_demand, config.severity
    )
    weather_buffer(row, risk, config, hours, as_of)
    row.explanation = resource_explanation(row, hours)
    return row


def estimate_demand(
    shelter: Shelter,
    plan: ShelterDemandPlan,
    incoming: list[DemandIncoming] | None,
    risk: RiskAssessment,
    config: DemandConfig,
    hours: DemandHours,
    as_of: datetime,
    calculated_at: datetime,
) -> DemandEstimate:
    population = projected_occupancy(shelter, plan)
    indexed: dict[ResourceType, list[DemandIncoming]] = {}
    if incoming is not None:
        for item in incoming:
            indexed.setdefault(item.resource_type, []).append(item)
    resources = [
        estimate_resource(
            current,
            plan,
            population,
            indexed.get(current.resource_type, []) if incoming is not None else None,
            risk,
            config,
            hours,
            as_of,
            population != shelter.people,
        )
        for current in risk.resource_shortages
    ]
    complete = all(
        row.current_net_demand is not None and row.projected_net_demand is not None
        for row in resources
    )
    known = any(
        row.current_net_demand is not None or row.projected_net_demand is not None
        for row in resources
    )
    issues = [
        QualityIssue(
            code=code, message=f"{row.resource_type.value}: {code.lower().replace('_', ' ')}"
        )
        for row in resources
        for code in row.issues
    ]
    state = (
        DemandQualityState.VERIFIED
        if hours == 0
        else (
            DemandQualityState.PROJECTED
            if plan.projection is not None or plan.future_requirements
            else DemandQualityState.BASELINE_SCENARIO
        )
    )
    if not known:
        state = DemandQualityState.INSUFFICIENT_DATA
    elif not complete or issues:
        state = DemandQualityState.PARTIAL
    current_positive = any(row.current_net_demand for row in resources)
    projected_positive = any(row.projected_net_demand for row in resources)
    overall: DemandClassification = (
        classification(int(current_positive), int(projected_positive), hours)
        if complete
        else "INSUFFICIENT_DATA"
    )
    assumptions = [
        "Available stock held constant; incoming is credited separately, never added to stock.",
        "Per-resource totals are independent and are never summed across resource types.",
    ]
    if hours and plan.projection is None:
        assumptions.append(
            "No future occupancy evidence: current occupancy is a labelled baseline, "
            "not a trend forecast."
        )
    if plan.projection is not None and plan.projection.projected_occupancy is None:
        assumptions.append(
            "Unspecified flow fields in an explicit arrivals/departures plan are zero deltas."
        )
    if hours:
        assumptions.append(
            "Verified requirements are retained unless an authorized future update replaces them."
        )
    factors = [
        f"{row.resource_type.value}: current {row.current_net_demand}, "
        f"projected {row.projected_net_demand}, additional {row.additional_projected_demand}"
        for row in resources
        if row.current_net_demand or row.projected_net_demand
    ]
    return DemandEstimate(
        shelter_id=shelter.id,
        organization_id=shelter.organization_id,
        shelter_status=shelter.status,
        current_occupancy=shelter.people,
        projected_occupancy=population,
        is_over_capacity=population > shelter.max_capacity
        if shelter.max_capacity is not None
        else None,
        projection_source="CURRENT_SNAPSHOT"
        if hours == 0
        else ("EXPLICIT_INPUT" if plan.projection else "BASELINE_SCENARIO"),
        projection=plan.projection,
        forecast_hours=hours,
        as_of=as_of,
        horizon_end=as_of + timedelta(hours=hours),
        calculated_at=calculated_at,
        resources=resources,
        classification=overall,
        risk_context=risk,
        important_shortage_factors=factors,
        data_quality=DemandQuality(state=state, issues=issues, assumptions=assumptions),
        manual_review_required=bool(issues)
        or bool(hours)
        or risk.manual_review_required
        or shelter.status == "INACTIVE"
        or shelter.people == 0,
        algorithm_version=config.algorithm_version,
    )


def aggregate_resources(results: list[DemandEstimate]) -> list[ResourceDemandTotal]:
    totals = []
    for resource in ResourceType:
        rows = [
            (
                result.shelter_id,
                next(row for row in result.resources if row.resource_type == resource),
            )
            for result in results
        ]
        issues: list[str] = []

        def total(
            field: str,
            *,
            known_only: bool = False,
            selected_rows: tuple[tuple[str, ResourceDemand], ...] = tuple(rows),
            selected_issues: list[str] = issues,
        ) -> int | None:
            values: list[int | None] = [getattr(row, field) for _, row in selected_rows]
            valid = [value for value in values if value is not None]
            if not valid or (not known_only and len(valid) != len(values)):
                return None
            value = safe_sum(valid)
            if value is None and "AGGREGATE_QUANTITY_OVERFLOW" not in selected_issues:
                selected_issues.append("AGGREGATE_QUANTITY_OVERFLOW")
            return value

        totals.append(
            ResourceDemandTotal(
                resource_type=resource,
                physical_shortage=total("physical_shortage"),
                current_net_demand=total("current_net_demand"),
                surplus_quantity=total("surplus_quantity"),
                projected_net_demand=total("projected_net_demand"),
                additional_projected_demand=total("additional_projected_demand"),
                known_current_net_demand_subtotal=total("current_net_demand", known_only=True),
                known_projected_net_demand_subtotal=total("projected_net_demand", known_only=True),
                missing_current_shelters=[
                    identifier for identifier, row in rows if row.current_net_demand is None
                ],
                missing_projected_shelters=[
                    identifier for identifier, row in rows if row.projected_net_demand is None
                ],
                issues=issues,
            )
        )
    return totals
