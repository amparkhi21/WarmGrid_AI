"""Compare like resource units; objective-specific preferences are conditional."""

from typing import Literal

from app.schemas.resources import ResourceType
from app.schemas.simulation import (
    AllocationChange,
    ComparisonObjective,
    MetricDelta,
    ObjectivePreference,
    ResourceDifference,
    ScenarioComparison,
    ScenarioOutcome,
    ShelterDifference,
    SimulationPoint,
)
from app.utils.simulation_explanations import resource_explanations
from app.utils.simulation_metrics import coverage, optional_total

RESOURCE_FIELDS = (
    "total_available_inventory",
    "eligible_available_inventory",
    "verified_current_required",
    "total_required_resources",
    "physical_shortage",
    "net_unmet_demand",
    "recommended_allocation",
    "remaining_unmet_demand",
    "unused_inventory",
    "eligible_unused_stock",
    "resource_coverage_percentage",
    "inventory_utilization_percentage",
    "critical_shelter_count",
    "high_risk_shelter_count",
    "unscored_shelter_count",
    "maximum_shelter_risk_score",
    "fair_share_target_quantity",
    "fair_share_allocated",
    "fair_share_target_coverage_percentage",
    "minimum_shelter_coverage_percentage",
    "critical_shelter_coverage_percentage",
    "shelters_with_unmet_demand",
    "shelters_requiring_manual_review",
)
SHELTER_FIELDS = (
    "verified_current_occupancy",
    "projected_occupancy",
    "projected_vulnerable_population",
    "verified_current_required",
    "projected_required",
    "physical_shortage",
    "eligible_incoming",
    "net_unmet_demand",
    "recommended_allocation",
    "remaining_net_demand",
    "coverage_percentage",
    "fairness_target",
    "fair_share_allocated",
    "risk_score",
)


def metric_delta(field: str, before: int | float | None, after: int | float | None) -> MetricDelta:
    unit: Literal["UNITS", "PEOPLE", "SHELTERS", "PERCENTAGE_POINTS", "SCORE_POINTS"] = (
        "PERCENTAGE_POINTS"
        if "percentage" in field
        else "SCORE_POINTS"
        if "risk_score" in field
        else "SHELTERS"
        if field.endswith("count") or field.startswith("shelters_")
        else "PEOPLE"
        if "occupancy" in field or "vulnerable_population" in field
        else "UNITS"
    )
    return MetricDelta(
        metric=field,
        before=before,
        after=after,
        delta=None if before is None or after is None else round(after - before, 4),
        unit=unit,
    )


def compare_points(before: SimulationPoint, after: SimulationPoint) -> ScenarioComparison:
    old_resources = {r.resource_type: r for r in before.resource_metrics}
    resources = []
    statements = []
    trade_offs = []
    for row in after.resource_metrics:
        old = old_resources[row.resource_type]
        deltas = []
        for field in RESOURCE_FIELDS:
            a, b = getattr(old, field), getattr(row, field)
            if isinstance(a, list):
                a = len(a)
            if isinstance(b, list):
                b = len(b)
            deltas.append(metric_delta(field, a, b))
        explanations = resource_explanations(old, row)
        statements.extend(explanations)
        demand_changed = old.net_unmet_demand != row.net_unmet_demand
        if demand_changed:
            trade_offs.append(
                f"{row.resource_type.value}: demand basis changed; supply outcomes are conditional "
                "on the scenario's population, requirement and incoming assumptions."
            )
        if old.critical_shelter_count != row.critical_shelter_count:
            trade_offs.append(
                f"{row.resource_type.value}: critical cohort changed; critical-coverage "
                "percentages use different scenario cohorts. "
                "Objective ranking fixes the baseline cohort."
            )
        resources.append(
            ResourceDifference(
                resource_type=row.resource_type,
                metrics=deltas,
                demand_changed=demand_changed,
                explanations=explanations,
            )
        )
    old_shelters = {(r.shelter_id, r.resource_type): r for r in before.shelter_metrics}
    shelters = []
    affected = set()
    for shelter_row in after.shelter_metrics:
        old_shelter = old_shelters[shelter_row.shelter_id, shelter_row.resource_type]
        deltas = [
            metric_delta(field, getattr(old_shelter, field), getattr(shelter_row, field))
            for field in SHELTER_FIELDS
        ]
        changed = (
            any(delta.before != delta.after for delta in deltas)
            or old_shelter.manual_review_required != shelter_row.manual_review_required
        )
        if changed:
            affected.add(shelter_row.shelter_id)
        shelters.append(
            ShelterDifference(
                shelter_id=shelter_row.shelter_id,
                resource_type=shelter_row.resource_type,
                metrics=deltas,
                changed=changed,
                before_manual_review_required=old_shelter.manual_review_required,
                after_manual_review_required=shelter_row.manual_review_required,
            )
        )

    def lines(point: SimulationPoint) -> dict[tuple[str, str, ResourceType], int]:
        return {
            (r.shelter_id, r.collection_centre_id, r.resource_type): r.quantity
            for r in point.allocation.recommendations
        }

    old_lines, new_lines = lines(before), lines(after)
    changes = [
        AllocationChange(
            shelter_id=sid,
            collection_centre_id=cid,
            resource_type=resource,
            before_quantity=old_lines.get((sid, cid, resource), 0),
            after_quantity=new_lines.get((sid, cid, resource), 0),
            delta_quantity=new_lines.get((sid, cid, resource), 0)
            - old_lines.get((sid, cid, resource), 0),
        )
        for sid, cid, resource in sorted(
            old_lines.keys() | new_lines.keys(),
            key=lambda k: (list(ResourceType).index(k[2]), k[0], k[1]),
        )
        if old_lines.get((sid, cid, resource), 0) != new_lines.get((sid, cid, resource), 0)
    ]
    if affected:
        statements.append(f"Affected shelter metrics: {', '.join(sorted(affected))}.")
    if before.manual_review_required or after.manual_review_required:
        trade_offs.append(
            "Manual review applies; hypothetical source data and policies "
            "do not establish real feasibility."
        )
    statements.append(
        "Risk is calculated before allocation. Recommendations are neither "
        "received stock nor completed deliveries."
    )
    return ScenarioComparison(
        resource_metrics=resources,
        shelter_metrics=shelters,
        allocation_changes=changes,
        explanations=statements,
        trade_offs=trade_offs,
        assumptions=after.assumptions,
        manual_review_required=after.manual_review_required,
    )


def objective_preference(
    baseline: SimulationPoint,
    outcomes: list[ScenarioOutcome],
    objective: ComparisonObjective,
    resource: ResourceType,
) -> ObjectivePreference:
    active = {s.id for s in baseline.planning_shelters if s.status == "ACTIVE" and s.people > 0}
    cohort = sorted(
        row.shelter_id
        for row in baseline.shelter_metrics
        if row.resource_type == resource
        and row.risk_classification == "CRITICAL"
        and row.shelter_id in active
    )
    candidates: list[tuple[float, str, int | float]] = []
    for outcome in outcomes:
        if outcome.status != "COMPLETED" or outcome.result is None:
            continue
        result = outcome.result
        metrics = next(row for row in result.resource_metrics if row.resource_type == resource)
        value: int | float | None
        if objective == ComparisonObjective.MINIMIZE_UNMET_DEMAND:
            value = metrics.remaining_unmet_demand
        elif objective == ComparisonObjective.IMPROVE_MINIMUM_SHELTER_COVERAGE:
            value = metrics.minimum_shelter_coverage_percentage
        else:
            rows = [
                row
                for row in result.shelter_metrics
                if row.resource_type == resource and row.shelter_id in cohort
            ]
            value = coverage(
                sum(row.recommended_allocation for row in rows),
                optional_total([row.net_unmet_demand for row in rows]),
            )
        if value is not None:
            candidates.append(
                (
                    float(value)
                    if objective == ComparisonObjective.MINIMIZE_UNMET_DEMAND
                    else -float(value),
                    outcome.definition.id,
                    value,
                )
            )
    candidates.sort(key=lambda item: (item[0], item[1]))
    return ObjectivePreference(
        objective=objective,
        resource_type=resource,
        preferred_scenario_id=candidates[0][1] if candidates else None,
        objective_value=candidates[0][2] if candidates else None,
        baseline_critical_shelter_ids=cohort,
        assumptions=[
            "Conditional preference among complete calculated scenarios, "
            "not a universally best scenario.",
            "Only the selected resource/objective is ranked; "
            "equal values use scenario ID ascending.",
            "Receipt, availability, population and requirement changes "
            "must be feasible as explicitly assumed.",
            "Critical coverage uses the fixed baseline critical cohort "
            "and scenario-specific demand; "
            "zero cohort demand gives 100%.",
            "Different demand bases and changed eligible cohorts are disclosed "
            "in each comparison's trade-offs.",
        ],
    )
