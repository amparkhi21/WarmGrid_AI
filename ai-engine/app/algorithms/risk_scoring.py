"""Pure deterministic risk mathematics. No network, persistence or allocation."""

from collections.abc import Mapping
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal

from app.core.risk_config import (
    ComponentName,
    RiskConfig,
    RiskThresholds,
    RiskWeights,
    TemperatureBoundaries,
)
from app.core.weather_errors import WeatherErrorCode
from app.schemas.common import MAX_SAFE_INTEGER
from app.schemas.resources import ResourceRequirement, ResourceType, RiskLevel, Shelter
from app.schemas.risk import (
    ComponentResult,
    DataQuality,
    DataQualityState,
    ExcludedAssessment,
    OccupancyContext,
    QualityIssue,
    RankedAssessment,
    ResourceShortage,
    RiskAssessment,
    RiskComponents,
    RiskFactor,
    RiskRankingData,
)
from app.schemas.weather import ForecastHours, WeatherData
from app.utils.risk_explanations import ACTIONS, assessment_explanation

type Number = Decimal | float | int

CLASSIFICATIONS: dict[RiskLevel, Literal["LOW", "MODERATE", "HIGH", "CRITICAL"]] = {
    RiskLevel.LOW: "LOW",
    RiskLevel.MODERATE: "MODERATE",
    RiskLevel.HIGH: "HIGH",
    RiskLevel.CRITICAL: "CRITICAL",
}


def decimal_value(value: Number) -> Decimal:
    if isinstance(value, bool):
        raise ValueError("Scoring values must be finite numbers")
    result = Decimal(str(value))
    if not result.is_finite():
        raise ValueError("Scoring values must be finite numbers")
    return result


def clamp_score(value: Number) -> Decimal:
    return max(Decimal(0), min(Decimal(100), decimal_value(value)))


def displayed(value: Number) -> float:
    return float(decimal_value(value).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def temperature_score(value: Number, boundaries: TemperatureBoundaries) -> Decimal:
    warm, cold = decimal_value(boundaries.warm_boundary), decimal_value(boundaries.cold_boundary)
    return clamp_score(100 * (warm - decimal_value(value)) / (warm - cold))


def validate_population(value: int) -> None:
    if type(value) is not int or not 0 <= value <= MAX_SAFE_INTEGER:
        raise ValueError("Population must be a non-negative safe integer")


def vulnerability_score(occupancy: int, vulnerable: int) -> Decimal:
    validate_population(occupancy)
    validate_population(vulnerable)
    if vulnerable > occupancy:
        raise ValueError("Vulnerable count exceeds occupancy")
    return Decimal(100) * vulnerable / occupancy if occupancy else Decimal(0)


def occupancy_percentage(occupancy: int, capacity: int) -> Decimal:
    validate_population(occupancy)
    validate_population(capacity)
    if capacity == 0:
        raise ValueError("Capacity must be positive")
    return Decimal(100) * occupancy / capacity


def occupancy_score(occupancy: int, capacity: int) -> Decimal:
    return clamp_score(occupancy_percentage(occupancy, capacity))


def weighted_risk_score(scores: Mapping[ComponentName, Number], weights: RiskWeights) -> Decimal:
    total = Decimal(0)
    for component, weight in weights.as_mapping().items():
        value = decimal_value(scores[component])
        if not 0 <= value <= 100:
            raise ValueError("Component score is outside 0..100")
        total += value * decimal_value(weight)
    return clamp_score(total)


def classify_score(score: Number, thresholds: RiskThresholds) -> RiskLevel:
    # Classification uses the same two-decimal HALF_UP value shown to callers.
    value = decimal_value(displayed(clamp_score(score)))
    if value >= decimal_value(thresholds.critical):
        return RiskLevel.CRITICAL
    if value >= decimal_value(thresholds.high):
        return RiskLevel.HIGH
    if value >= decimal_value(thresholds.moderate):
        return RiskLevel.MODERATE
    return RiskLevel.LOW


def resource_shortages(
    shelter: Shelter,
    incoming: Mapping[ResourceType, int] | None,
    config: RiskConfig,
) -> tuple[Decimal | None, list[ResourceShortage], list[QualityIssue]]:
    requirements = {item.resource_type: item for item in shelter.requirements}
    rows: list[ResourceShortage] = []
    issues: list[QualityIssue] = []
    ratios: dict[ResourceType, Decimal] = {}
    for resource in ResourceType:
        requirement = requirements.get(resource)
        source: Literal["EXPLICIT", "LEGACY_BLANKET_ALIASES", "MISSING"] = "EXPLICIT"
        if requirement is None and resource == ResourceType.BLANKET:
            requirement = ResourceRequirement(
                resource_type=resource,
                required_quantity=shelter.needed,
                available_quantity=shelter.received,
            )
            source = "LEGACY_BLANKET_ALIASES"
        row = ResourceShortage(
            resource_type=resource,
            requirement_source=source if requirement else "MISSING",
            configured_weight=config.resource_weights.for_resource(resource),
        )
        if requirement is None:
            row.issues.append("MISSING_RESOURCE_REQUIREMENT")
        else:
            row.required_quantity, row.available_quantity = (
                requirement.required_quantity,
                requirement.available_quantity,
            )
            physical = max(0, requirement.required_quantity - requirement.available_quantity)
            row.physical_shortage = physical
            confirmed: int | None = None
            if incoming is not None:
                confirmed = incoming.get(resource, 0)
                row.incoming_source = "ALLOCATION_PROVENANCE"
                if not 0 <= confirmed <= MAX_SAFE_INTEGER:
                    row.issues.append("INCOMING_TOTAL_OVERFLOW")
                    confirmed = None
                elif requirement.confirmed_incoming_quantity is not None and (
                    confirmed != requirement.confirmed_incoming_quantity
                ):
                    row.issues.append("INCOMING_SUMMARY_MISMATCH")
            elif requirement.confirmed_incoming_quantity is not None:
                confirmed = requirement.confirmed_incoming_quantity
                row.incoming_source = "BACKEND_SUMMARY"
            elif physical == 0:
                row.incoming_source = "NOT_REQUIRED"
            else:
                row.issues.append("MISSING_CONFIRMED_INCOMING")
            row.confirmed_incoming_quantity = confirmed
            if (
                requirement.physical_shortage is not None
                and requirement.physical_shortage != physical
            ):
                row.issues.append("PHYSICAL_SHORTAGE_MISMATCH")
            net = (
                max(0, physical - confirmed)
                if confirmed is not None
                else (0 if physical == 0 else None)
            )
            if (
                requirement.net_unmet_demand is not None
                and net is not None
                and requirement.net_unmet_demand != net
            ):
                row.issues.append("NET_DEMAND_MISMATCH")
            if not row.issues and net is not None:
                row.net_unmet_demand = net
                ratio = (
                    Decimal(net) / requirement.required_quantity
                    if requirement.required_quantity
                    else Decimal(0)
                )
                row.shortage_ratio, row.shortage_score = float(ratio), displayed(100 * ratio)
                ratios[resource] = ratio
        for code in row.issues:
            issues.append(
                QualityIssue(
                    code=code, message=f"{resource.value}: {code.lower().replace('_', ' ')}"
                )
            )
        rows.append(row)
    if issues:
        return None, rows, issues
    applicable = [row for row in rows if row.required_quantity and row.configured_weight > 0]
    if not any(row.required_quantity for row in rows):
        return Decimal(0), rows, issues
    denominator = sum((decimal_value(row.configured_weight) for row in applicable), Decimal(0))
    if not denominator:
        issues.append(
            QualityIssue(
                code="NO_APPLICABLE_RESOURCE_WEIGHT",
                message="Positive requirements have no configured weight",
            )
        )
        return None, rows, issues
    result = Decimal(0)
    for row in applicable:
        normalized = decimal_value(row.configured_weight) / denominator
        row.normalized_weight = float(normalized)
        row.included_in_weighted_mean = True
        result += ratios[row.resource_type] * normalized * 100
    return clamp_score(result), rows, issues


def assess_shelter(
    shelter: Shelter,
    incoming: Mapping[ResourceType, int] | None,
    weather: WeatherData | None,
    config: RiskConfig,
    hours: ForecastHours,
    calculated_at: datetime,
    weather_error: WeatherErrorCode | None = None,
) -> RiskAssessment:
    shortage, rows, issues = resource_shortages(shelter, incoming, config)
    scores: dict[ComponentName, Decimal | None] = {
        "temperature": None,
        "shortage": shortage,
        "vulnerability": None,
        "occupancy": None,
    }
    used: float | None = None
    measurement: Literal["MINIMUM_FORECAST_APPARENT", "MINIMUM_FORECAST_AIR"] | None = None
    if weather is not None:
        coverage = weather.coverage
        valid_window = (
            weather.forecast_hours == hours
            and coverage is not None
            and coverage.expected_hours == hours
            and weather.window_start is not None
            and weather.window_end is not None
            and (weather.window_end - weather.window_start).total_seconds() == hours * 3600
        )
        apparent_coverage = coverage.metrics.get("apparentTemperature") if coverage else None
        air_coverage = coverage.metrics.get("temperature") if coverage else None
        if (
            valid_window
            and apparent_coverage
            and apparent_coverage.complete
            and weather.minimum_apparent_temperature is not None
        ):
            used, measurement = weather.minimum_apparent_temperature, "MINIMUM_FORECAST_APPARENT"
        elif (
            valid_window
            and air_coverage
            and air_coverage.complete
            and weather.minimum_temperature is not None
        ):
            used, measurement = weather.minimum_temperature, "MINIMUM_FORECAST_AIR"
            issues.append(
                QualityIssue(
                    code="APPARENT_TEMPERATURE_FALLBACK",
                    message=(
                        "Using complete minimum air temperature; apparent minimum is unavailable"
                    ),
                )
            )
        if used is not None:
            scores["temperature"] = temperature_score(used, config.temperature)
    if used is None:
        issues.append(
            QualityIssue(
                code=weather_error or "MISSING_FORECAST_TEMPERATURE",
                message="No usable forecast minimum temperature; manual review required",
            )
        )
    if shelter.vulnerable_population is not None:
        scores["vulnerability"] = vulnerability_score(shelter.people, shelter.vulnerable_population)
    else:
        issues.append(
            QualityIssue(
                code="MISSING_VULNERABLE_POPULATION",
                message="Aggregate vulnerable population is unknown",
            )
        )
    percentage = None
    if shelter.max_capacity is not None:
        percentage = occupancy_percentage(shelter.people, shelter.max_capacity)
        scores["occupancy"] = clamp_score(percentage)
    else:
        issues.append(QualityIssue(code="MISSING_CAPACITY", message="Shelter capacity is unknown"))
    stale = weather is not None and (weather.is_stale or weather.expires_at <= calculated_at)
    synthetic = weather is not None and (
        weather.is_synthetic or weather.source == "SYNTHETIC_FIXTURE"
    )
    if stale:
        issues.append(
            QualityIssue(
                code="STALE_WEATHER",
                message="Stale weather produces a provisional score requiring manual review",
            )
        )
    if synthetic:
        issues.append(
            QualityIssue(
                code="SYNTHETIC_WEATHER",
                message="Synthetic demonstration; excluded from operational rankings",
            )
        )
    if weather is not None and weather.coverage is not None and not weather.coverage.complete:
        issues.append(
            QualityIssue(
                code="PARTIAL_WEATHER_COVERAGE",
                message="Some forecast metrics are incomplete; inspect per-metric coverage",
            )
        )
    descriptions: dict[ComponentName, str] = {
        "temperature": (
            f"{measurement or 'No forecast minimum'}: "
            f"{used if used is not None else 'unknown'} Celsius"
        ),
        "shortage": (
            "Resource information incomplete; no shortage score"
            if shortage is None
            else (
                "; ".join(
                    f"{row.resource_type.value} net unmet "
                    f"{row.net_unmet_demand}/{row.required_quantity}"
                    for row in rows
                    if row.required_quantity
                )
                or "No positive verified resource requirements"
            )
        ),
        "vulnerability": (
            f"Aggregate vulnerable count {shelter.vulnerable_population}; "
            f"occupancy {shelter.people}"
        ),
        "occupancy": (
            f"Occupancy {shelter.people}; capacity {shelter.max_capacity}; "
            f"percentage {displayed(percentage) if percentage is not None else 'unknown'}"
        ),
    }
    components: dict[ComponentName, ComponentResult] = {}
    factors: list[RiskFactor] = []
    weights = config.weights.as_mapping()
    for name, weight in weights.items():
        value = scores[name]
        contribution = value * decimal_value(weight) if value is not None else None
        components[name] = ComponentResult(
            score=displayed(value) if value is not None else None,
            weight=weight,
            weighted_contribution=displayed(contribution) if contribution is not None else None,
            explanation=descriptions[name],
        )
        if contribution is not None and contribution > 0:
            factors.append(
                RiskFactor(
                    component=name,
                    weighted_contribution=displayed(contribution),
                    explanation=descriptions[name],
                )
            )
    factors.sort(
        key=lambda factor: (-factor.weighted_contribution, list(weights).index(factor.component))
    )
    valid_scores = {name: value for name, value in scores.items() if value is not None}
    complete = len(valid_scores) == 4
    final = weighted_risk_score(valid_scores, config.weights) if complete else None
    level = classify_score(final, config.thresholds) if final is not None else None
    state = DataQualityState.COMPLETE
    if not valid_scores:
        state = DataQualityState.INSUFFICIENT_DATA
    elif not complete or synthetic:
        state = DataQualityState.PARTIAL
    elif stale:
        state = DataQualityState.STALE
    # Fallbacks and incomplete non-scoring metrics are visible and require review too.
    manual = (
        bool(issues)
        or not complete
        or shelter.people == 0
        or shelter.status == "INACTIVE"
        or level in {RiskLevel.HIGH, RiskLevel.CRITICAL}
    )
    provisional = stale or synthetic or bool(issues)
    score = displayed(final) if final is not None else None
    return RiskAssessment(
        shelter_id=shelter.id,
        organization_id=shelter.organization_id,
        shelter_name=shelter.name,
        shelter_status=shelter.status,
        shelter_version=shelter.version,
        requirement_version=shelter.requirement_version,
        risk_score=score,
        classification=CLASSIFICATIONS[level] if level is not None else None,
        risk_level=level,
        components=RiskComponents(**components),
        resource_shortages=rows,
        occupancy=OccupancyContext(
            current_occupancy=shelter.people,
            capacity=shelter.max_capacity,
            occupancy_percentage=displayed(percentage) if percentage is not None else None,
            is_over_capacity=shelter.people > shelter.max_capacity
            if shelter.max_capacity
            else None,
            excess_population=max(0, shelter.people - shelter.max_capacity)
            if shelter.max_capacity
            else None,
        ),
        weather=weather,
        temperature_used=used,
        temperature_measurement_type=measurement,
        forecast_hours=hours,
        data_quality=DataQuality(state=state, issues=issues),
        primary_risk_factors=factors,
        recommended_action=ACTIONS[level]
        if level
        else "Manual NGO review: complete missing inputs",
        explanation=assessment_explanation(
            shelter.name,
            score,
            level,
            factors,
            stale=stale,
            synthetic=synthetic,
            empty=shelter.people == 0,
            inactive=shelter.status == "INACTIVE",
        ),
        manual_review_required=manual,
        provisional=provisional,
        is_empty=shelter.people == 0,
        eligible_for_ranking=complete
        and not synthetic
        and shelter.people > 0
        and shelter.status == "ACTIVE",
        algorithm_version=config.algorithm_version,
        calculated_at=calculated_at,
    )


def rank_assessments(assessments: list[RiskAssessment], config: RiskConfig) -> RiskRankingData:
    eligible = [item for item in assessments if item.eligible_for_ranking]
    eligible.sort(
        key=lambda item: (
            -float(item.risk_score or 0),
            -float(item.components.shortage.score or 0),
            -float(item.components.vulnerability.score or 0),
            item.shelter_id,
        )
    )
    ranked = [
        RankedAssessment(
            position=index + 1,
            assessment=item,
            ranking_explanation=(
                f"Position {index + 1}: score {item.risk_score:.2f}, "
                f"shortage {item.components.shortage.score:.2f}, "
                f"vulnerability {item.components.vulnerability.score:.2f}; "
                "final ties use shelter ID ascending."
                + (" Provisional: manual review required." if item.provisional else "")
            ),
        )
        for index, item in enumerate(eligible)
    ]
    manual = sorted(
        (
            item
            for item in assessments
            if item.risk_score is None
            or (
                item.data_quality.state
                in {DataQualityState.PARTIAL, DataQualityState.INSUFFICIENT_DATA}
            )
        ),
        key=lambda item: item.shelter_id,
    )
    manual_ids = {item.shelter_id for item in manual}
    excluded = [
        ExcludedAssessment(
            assessment=item,
            reason="INACTIVE_SHELTER" if item.shelter_status == "INACTIVE" else "EMPTY_SHELTER",
        )
        for item in sorted(assessments, key=lambda item: item.shelter_id)
        if item.shelter_id not in manual_ids
        and (item.shelter_status == "INACTIVE" or item.is_empty)
    ]
    return RiskRankingData(
        ranked=ranked,
        manual_review=manual,
        excluded=excluded,
        algorithm_version=config.algorithm_version,
    )
