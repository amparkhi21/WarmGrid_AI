"""Resource-specific reporting over existing demand/allocation results."""

from app.algorithms.demand_estimation import physical_shortage, safe_sum
from app.schemas.allocation import AllocationResult, BatchAllocationRequest
from app.schemas.resources import Shelter
from app.schemas.simulation import SimulationResourceMetrics, SimulationShelterMetrics


def optional_total(values: list[int | None]) -> int | None:
    return (
        None
        if any(value is None for value in values)
        else safe_sum([v for v in values if v is not None])
    )


def coverage(allocated: int, demand: int | None) -> float | None:
    return None if demand is None else round(100 * allocated / demand, 4) if demand else 100.0


def verify_conservation(result: AllocationResult) -> None:
    keys = [
        (line.shelter_id, line.collection_centre_id, line.resource_type)
        for line in result.recommendations
    ]
    if len(set(keys)) != len(keys):
        raise RuntimeError("Duplicate simulated recommendation")
    for row in result.unused_inventory:
        allocated = sum(
            line.quantity
            for line in result.recommendations
            if line.inventory_id == row.inventory_id
        )
        if (
            row.initial_available != allocated + row.remaining_available
            or row.remaining_available < 0
            or row.recommended_allocation != allocated
            or (not row.eligible and allocated)
        ):
            raise RuntimeError("Simulated inventory conservation failed")
    for demand_row in result.unfulfilled_demand:
        allocated = sum(
            line.quantity
            for line in result.recommendations
            if line.shelter_id == demand_row.shelter_id
            and line.resource_type == demand_row.resource_type
        )
        if (
            demand_row.recommended_allocation != allocated
            or (not demand_row.eligible and allocated)
            or (
                demand_row.initial_net_demand is not None
                and (
                    demand_row.remaining_net_demand is None
                    or demand_row.remaining_net_demand < 0
                    or demand_row.initial_net_demand != allocated + demand_row.remaining_net_demand
                )
            )
        ):
            raise RuntimeError("Simulated demand conservation failed")


def simulation_metrics(
    source: BatchAllocationRequest, planning: list[Shelter], result: AllocationResult
) -> tuple[list[SimulationResourceMetrics], list[SimulationShelterMetrics]]:
    shelters = {s.id: s for s in source.shelters}
    planned = {s.id: s for s in planning}
    estimates = {e.shelter_id: e for e in result.demand_context}
    balances = {(r.shelter_id, r.resource_type): r for r in result.unfulfilled_demand}
    shelter_metrics = []
    for sid in sorted(shelters):
        estimate = estimates[sid]
        risk = estimate.risk_context
        for resource in source.selected_resources():
            row = next(r for r in estimate.resources if r.resource_type == resource)
            balance = balances[sid, resource]
            shelter_metrics.append(
                SimulationShelterMetrics(
                    shelter_id=sid,
                    resource_type=resource,
                    verified_current_occupancy=shelters[sid].people,
                    projected_occupancy=estimate.projected_occupancy,
                    projected_vulnerable_population=planned[sid].vulnerable_population,
                    verified_current_required=row.current_required,
                    projected_required=row.weather_adjusted_required,
                    physical_shortage=None
                    if row.weather_adjusted_required is None or row.projected_available is None
                    else physical_shortage(row.weather_adjusted_required, row.projected_available),
                    eligible_incoming=row.eligible_incoming_quantity,
                    net_unmet_demand=balance.initial_net_demand,
                    recommended_allocation=balance.recommended_allocation,
                    remaining_net_demand=balance.remaining_net_demand,
                    coverage_percentage=coverage(
                        balance.recommended_allocation, balance.initial_net_demand
                    ),
                    fairness_target=balance.fairness_target,
                    fair_share_allocated=balance.fair_share_allocated,
                    minimum_target_achieved=balance.minimum_target_achieved,
                    risk_score=risk.risk_score,
                    risk_classification=risk.classification,
                    manual_review_required=estimate.manual_review_required
                    or risk.manual_review_required
                    or not balance.eligible,
                )
            )
    resources = []
    active = [
        estimates[sid].risk_context
        for sid in sorted(shelters)
        if planned[sid].status == "ACTIVE" and planned[sid].people > 0
    ]
    scores = [r.risk_score for r in active if r.risk_score is not None]
    for summary in result.resource_summaries:
        rows = [row for row in shelter_metrics if row.resource_type == summary.resource_type]
        minimum_rows = [
            row
            for row in rows
            if planned[row.shelter_id].status == "ACTIVE" and planned[row.shelter_id].people > 0
        ]
        critical_rows = [r for r in minimum_rows if r.risk_classification == "CRITICAL"]
        critical_demand = optional_total([r.net_unmet_demand for r in critical_rows])
        minimum = (
            None
            if any(r.coverage_percentage is None for r in minimum_rows)
            else min(
                (r.coverage_percentage for r in minimum_rows if r.coverage_percentage is not None),
                default=100.0,
            )
        )
        eligible_unused = sum(
            r.remaining_available
            for r in result.unused_inventory
            if r.resource_type == summary.resource_type and r.eligible
        )
        resources.append(
            SimulationResourceMetrics(
                resource_type=summary.resource_type,
                total_available_inventory=summary.total_available_supply,
                eligible_available_inventory=summary.eligible_supply,
                verified_current_required=optional_total(
                    [r.verified_current_required for r in rows]
                ),
                total_required_resources=optional_total([r.projected_required for r in rows]),
                physical_shortage=optional_total([r.physical_shortage for r in rows]),
                net_unmet_demand=summary.total_plan_demand,
                recommended_allocation=summary.total_recommended_allocation,
                remaining_unmet_demand=summary.remaining_unmet_demand,
                unused_inventory=summary.remaining_inventory,
                eligible_unused_stock=eligible_unused,
                resource_coverage_percentage=summary.demand_coverage_percentage,
                inventory_utilization_percentage=summary.inventory_utilization_percentage,
                critical_shelter_count=sum(r.classification == "CRITICAL" for r in active),
                high_risk_shelter_count=sum(r.classification == "HIGH" for r in active),
                unscored_shelter_count=sum(r.risk_score is None for r in active),
                maximum_shelter_risk_score=max(scores)
                if len(scores) == len(active) and scores
                else None,
                shelters_with_unmet_demand=summary.shelters_with_unmet_demand,
                shelters_requiring_manual_review=[
                    r.shelter_id for r in rows if r.manual_review_required
                ],
                fair_share_target_quantity=summary.fairness_target_quantity,
                fair_share_allocated=summary.fair_share_allocated,
                fair_share_target_coverage_percentage=coverage(
                    summary.fair_share_allocated, summary.fairness_target_quantity
                )
                or 0.0,
                minimum_shelter_coverage_percentage=minimum,
                critical_shelter_coverage_percentage=coverage(
                    sum(r.recommended_allocation for r in critical_rows), critical_demand
                ),
            )
        )
    return resources, shelter_metrics
