"""Pure, deterministic allocation over copied, resource-specific integer ledgers."""

from datetime import datetime, timedelta

from app.algorithms.demand_estimation import safe_sum
from app.algorithms.distance import haversine_km
from app.algorithms.fair_share import fair_share_budgets
from app.algorithms.priority_queue import PriorityQueue
from app.core.allocation_config import BACKEND_PROPOSAL_LIMIT, AllocationConfig
from app.schemas.allocation import (
    AllocationRecommendation,
    AllocationRequest,
    AllocationResult,
    AllocationSnapshotMetadata,
    AllocationStep,
    DemandBalance,
    InventoryBalance,
    ManualReview,
    ResourceAllocationSummary,
)
from app.schemas.demand import DemandEstimate
from app.schemas.risk import DataQualityState
from app.utils.allocation_explanations import allocation_explanation


def enqueue_candidates(
    sid: str,
    heap: PriorityQueue,
    remaining: int,
    quota: int,
    stock: dict[str, int],
    generation: int,
    risk: float | None,
    requirement: int,
    distances: dict[tuple[str, str], float],
    config: AllocationConfig,
) -> None:
    if not remaining or not quota:
        return
    assert risk is not None
    for cid, available in stock.items():
        if available:
            heap.push(
                sid, cid, generation, risk, remaining, requirement, distances[sid, cid], config
            )


def snapshot_metadata(request: AllocationRequest, now: datetime) -> AllocationSnapshotMetadata:
    return AllocationSnapshotMetadata(
        organization_id=request.organization_id,
        snapshot_generated_at=request.snapshot_generated_at,
        snapshot_age_seconds=round((now - request.snapshot_generated_at).total_seconds(), 3),
        demand_mode=request.demand_mode,
        contains_demo_data=any(
            entity.is_demo
            for entity in [*request.shelters, *request.collection_centres, *request.inventory]
        ),
    )


def snapshot_reasons(
    request: AllocationRequest, config: AllocationConfig, now: datetime
) -> list[str]:
    age = (now - request.snapshot_generated_at).total_seconds()
    if age > config.max_snapshot_age_seconds:
        return ["STALE_INPUT_SNAPSHOT"]
    if age < -config.max_clock_skew_seconds:
        return ["FUTURE_INPUT_SNAPSHOT"]
    return []


def risk_reasons(
    estimate: DemandEstimate,
    config: AllocationConfig,
    now: datetime,
    *,
    _simulation_only: bool = False,
) -> list[str]:
    risk = estimate.risk_context
    synthetic_planning = (
        _simulation_only
        and risk.risk_score is not None
        and {issue.code for issue in risk.data_quality.issues} <= {"SYNTHETIC_WEATHER"}
    )
    issues: list[str] = []
    if (
        risk.risk_score is None
        or risk.classification is None
        or (risk.data_quality.state != DataQualityState.COMPLETE and not synthetic_planning)
        or (risk.provisional and not synthetic_planning)
    ):
        issues.append("INSUFFICIENT_OR_PROVISIONAL_RISK")
    age = (now - risk.calculated_at).total_seconds()
    if age > config.max_snapshot_age_seconds or age < -config.max_clock_skew_seconds:
        issues.append("RISK_TIMESTAMP_OUT_OF_RANGE")
    weather = risk.weather
    # Simulation weather capture follows the source read; preserve timestamps and
    # permit only the configured small skew. Operational allocation stays strict.
    latest_weather_time = now + timedelta(
        seconds=config.max_clock_skew_seconds if _simulation_only else 0
    )
    if weather is None:
        issues.append("MISSING_WEATHER_EVIDENCE")
    else:
        if weather.is_stale or (
            (weather.is_synthetic or weather.source != "OPEN_METEO") and not synthetic_planning
        ):
            issues.append("STALE_OR_SYNTHETIC_WEATHER")
        if (
            weather.expires_at <= now
            or weather.fetched_at > latest_weather_time
            or (now - weather.analyzed_at).total_seconds() > config.max_snapshot_age_seconds
            or weather.analyzed_at > latest_weather_time
            or weather.observed_at > latest_weather_time
            or (now - weather.observed_at).total_seconds() > 7200
        ):
            issues.append("WEATHER_TIMESTAMP_OUT_OF_RANGE")
        if (
            weather.coverage is None
            or not weather.coverage.complete
            or weather.window_start is None
            or weather.window_end is None
            or not -config.max_snapshot_age_seconds
            <= (weather.window_start - now).total_seconds()
            <= 3600
            or weather.window_end <= now
            or (weather.window_end - weather.window_start).total_seconds()
            != risk.forecast_hours * 3600
        ):
            issues.append("WEATHER_WINDOW_INCOMPLETE")
    return issues


def allocate(
    request: AllocationRequest,
    estimates: list[DemandEstimate],
    config: AllocationConfig,
    now: datetime,
    input_issues: dict[str, list[str]] | None = None,
    *,
    _simulation_only: bool = False,
) -> AllocationResult:
    """No I/O and no mutation of request/estimates; quantities never drive loop counts."""
    indexed = {estimate.shelter_id: estimate for estimate in estimates}
    if set(indexed) != {s.id for s in request.shelters} or len(indexed) != len(estimates):
        raise ValueError("Demand estimates must match the shelter snapshot exactly")
    shelters = {s.id: s for s in sorted(request.shelters, key=lambda s: s.id)}
    centres = {c.id: c for c in sorted(request.collection_centres, key=lambda c: c.id)}
    distances = {
        (sid, cid): haversine_km(s.lat, s.lng, c.lat, c.lng)
        for sid, s in shelters.items()
        for cid, c in centres.items()
    }
    common = snapshot_reasons(request, config, now)
    metadata = snapshot_metadata(request, now)
    metadata.contains_demo_data = metadata.contains_demo_data or any(
        estimate.risk_context.weather is not None
        and (
            estimate.risk_context.weather.is_synthetic
            or estimate.risk_context.weather.source == "SYNTHETIC_FIXTURE"
        )
        for estimate in estimates
    )
    planning = _simulation_only or request.demand_mode == "PROJECTED" or metadata.contains_demo_data
    warnings = list(config.assumptions)
    if _simulation_only:
        warnings.append(
            "SIMULATION_ONLY: hypothetical planning cannot create or approve proposals."
        )
    if planning:
        warnings.append("PLANNING_ONLY: projected demand or demo snapshots cannot be approved.")
    manual: list[ManualReview] = []
    if common:
        manual.append(
            ManualReview(entity_type="SNAPSHOT", entity_id=request.organization_id, reasons=common)
        )
    recommendations: list[AllocationRecommendation] = []
    demand_balances: list[DemandBalance] = []
    inventory_balances: list[InventoryBalance] = []
    summaries: list[ResourceAllocationSummary] = []
    step_count = pops = stale = 0
    for resource in request.selected_resources():
        rows = {
            sid: next(row for row in indexed[sid].resources if row.resource_type == resource)
            for sid in shelters
        }
        initial = {
            sid: (
                row.current_net_demand
                if request.demand_mode == "CURRENT"
                else row.weather_adjusted_net_demand
            )
            for sid, row in rows.items()
        }
        known_total = safe_sum([n for n in initial.values() if n is not None])
        overflow = ["AGGREGATE_DEMAND_OVERFLOW"] if known_total is None else []
        demands: dict[str, int] = {}
        reasons: dict[str, list[str]] = {}
        requirements: dict[str, int] = {}
        for sid, shelter in shelters.items():
            issues = [
                *common,
                *overflow,
                *(input_issues or {}).get(sid, []),
                *risk_reasons(indexed[sid], config, now, _simulation_only=_simulation_only),
            ]
            if shelter.status != "ACTIVE":
                issues.append("INACTIVE_SHELTER")
            if shelter.people == 0:
                issues.append("EMPTY_SHELTER")
            if shelter.version is None:
                issues.append("MISSING_SHELTER_VERSION")
            if shelter.requirement_version is None:
                issues.append("MISSING_REQUIREMENT_VERSION")
            requirement = (
                rows[sid].current_required
                if request.demand_mode == "CURRENT"
                else rows[sid].weather_adjusted_required
            )
            if initial[sid] is None or requirement is None:
                issues.append("UNVERIFIED_RESOURCE_DEMAND")
            reasons[sid] = sorted(set(issues))
            if issues:
                manual.append(
                    ManualReview(
                        entity_type="SHELTER",
                        entity_id=sid,
                        resource_type=resource,
                        reasons=reasons[sid],
                    )
                )
            else:
                amount = initial[sid]
                assert amount is not None and requirement is not None
                demands[sid] = amount
                requirements[sid] = requirement
        buckets = {
            i.collection_centre_id: i
            for i in sorted(request.inventory, key=lambda i: i.id)
            if i.resource_type == resource
        }
        stock: dict[str, int] = {}
        inventory_reasons: dict[str, list[str]] = {}
        missing = [
            f"{cid}_{resource.value}"
            for cid, c in centres.items()
            if c.status == "ACTIVE" and cid not in buckets
        ]
        for bucket_id in missing:
            manual.append(
                ManualReview(
                    entity_type="INVENTORY",
                    entity_id=bucket_id,
                    resource_type=resource,
                    reasons=["MISSING_INVENTORY_BUCKET"],
                )
            )
        for cid, bucket in buckets.items():
            issues = list(common)
            if centres[cid].status != "ACTIVE":
                issues.append("INACTIVE_CENTRE")
            if bucket.status != "ACTIVE":
                issues.append("FROZEN_INVENTORY")
            if bucket.version is None:
                issues.append("MISSING_INVENTORY_VERSION")
            inventory_reasons[cid] = sorted(issues)
            if issues:
                manual.append(
                    ManualReview(
                        entity_type="INVENTORY",
                        entity_id=bucket.id,
                        resource_type=resource,
                        reasons=sorted(issues),
                    )
                )
            else:
                stock[cid] = bucket.available_quantity
        original_demands, original_stock = demands.copy(), stock.copy()
        targets, budgets = fair_share_budgets(
            demands, sum(stock.values()), config.fairness_target_ratio
        )
        fair = dict.fromkeys(demands, 0)
        traces: dict[tuple[str, str], list[AllocationStep]] = {}
        for phase in ("FAIR_SHARE", "GREEDY_PRIORITY"):
            quota = budgets.copy() if phase == "FAIR_SHARE" else demands.copy()
            generations = dict.fromkeys(demands, 0)
            heap = PriorityQueue()

            for sid in demands:
                enqueue_candidates(
                    sid,
                    heap,
                    demands[sid],
                    quota[sid],
                    stock,
                    generations[sid],
                    indexed[sid].risk_context.risk_score,
                    requirements[sid],
                    distances,
                    config,
                )
            while heap:
                candidate = heap.pop()
                pops += 1
                sid, cid = candidate.shelter_id, candidate.centre_id
                if (
                    candidate.generation != generations[sid]
                    or not stock[cid]
                    or not demands[sid]
                    or not quota[sid]
                ):
                    stale += 1
                    continue
                quantity = min(stock[cid], demands[sid], quota[sid])
                stock[cid] -= quantity
                demands[sid] -= quantity
                quota[sid] -= quantity
                if phase == "FAIR_SHARE":
                    fair[sid] += quantity
                step_count += 1
                traces.setdefault((sid, cid), []).append(
                    AllocationStep(
                        sequence=step_count,
                        phase=phase,
                        quantity=quantity,
                        priority=candidate.priority,
                        remaining_source_inventory=stock[cid],
                        remaining_shelter_demand=demands[sid],
                    )
                )
                generations[sid] += 1
                enqueue_candidates(
                    sid,
                    heap,
                    demands[sid],
                    quota[sid],
                    stock,
                    generations[sid],
                    indexed[sid].risk_context.risk_score,
                    requirements[sid],
                    distances,
                    config,
                )
        for (sid, cid), steps in sorted(traces.items()):
            quantity = sum(step.quantity for step in steps)
            fair_quantity = sum(step.quantity for step in steps if step.phase == "FAIR_SHARE")
            bucket, shelter, risk = buckets[cid], shelters[sid], indexed[sid].risk_context
            assert bucket.version is not None and shelter.requirement_version is not None
            assert risk.risk_score is not None and risk.classification is not None
            line = AllocationRecommendation(
                shelter_id=sid,
                collection_centre_id=cid,
                inventory_id=bucket.id,
                resource_type=resource,
                quantity=quantity,
                risk_score=risk.risk_score,
                risk_classification=risk.classification,
                verified_net_demand=rows[sid].current_net_demand,
                initial_plan_demand=original_demands[sid],
                available_source_stock=original_stock[cid],
                distance_km=round(distances[sid, cid], 6),
                priority_score=steps[0].priority.priority_score,
                priority=steps[0].priority,
                fair_share_contribution=fair_quantity,
                priority_allocation_contribution=quantity - fair_quantity,
                remaining_source_inventory=stock[cid],
                remaining_shelter_demand=demands[sid],
                inventory_version=bucket.version,
                requirement_version=shelter.requirement_version,
                planning_only=planning,
                backend_proposal_part_count=(quantity + BACKEND_PROPOSAL_LIMIT - 1)
                // BACKEND_PROPOSAL_LIMIT,
                steps=steps,
                explanation="",
                algorithm_version=config.algorithm_version,
            )
            line.explanation = allocation_explanation(line)
            recommendations.append(line)
        resource_demands: list[DemandBalance] = []
        for sid in shelters:
            amount = original_demands.get(sid, 0) - demands.get(sid, 0)
            initial_amount = initial[sid]
            row = DemandBalance(
                shelter_id=sid,
                resource_type=resource,
                initial_net_demand=initial[sid],
                recommended_allocation=amount,
                remaining_net_demand=initial_amount - amount
                if initial_amount is not None
                else None,
                eligible=not reasons[sid],
                exclusion_reasons=reasons[sid],
                fairness_target=targets.get(sid, 0),
                fair_share_allocated=fair.get(sid, 0),
                minimum_target_achieved=not reasons[sid] and amount >= targets.get(sid, 0),
            )
            resource_demands.append(row)
        demand_balances.extend(resource_demands)
        for cid, bucket in buckets.items():
            amount = original_stock.get(cid, 0) - stock.get(cid, 0)
            inventory_balances.append(
                InventoryBalance(
                    inventory_id=bucket.id,
                    collection_centre_id=cid,
                    resource_type=resource,
                    inventory_version=bucket.version,
                    initial_available=bucket.available_quantity,
                    recommended_allocation=amount,
                    remaining_available=bucket.available_quantity - amount,
                    eligible=not inventory_reasons[cid],
                    exclusion_reasons=inventory_reasons[cid],
                )
            )
        allocated = sum(original_demands.values()) - sum(demands.values())
        known_stock = sum(bucket.available_quantity for bucket in buckets.values())
        total = known_total if all(n is not None for n in initial.values()) else None
        current = [row.current_net_demand for row in rows.values()]
        current_total = safe_sum([n for n in current if n is not None])
        if any(n is None for n in current):
            current_total = None
        summaries.append(
            ResourceAllocationSummary(
                resource_type=resource,
                demand_basis="CURRENT_VERIFIED"
                if request.demand_mode == "CURRENT"
                else "PROJECTED_PLANNING",
                total_plan_demand=total,
                total_available_supply=None if missing else known_stock,
                known_supply_subtotal=known_stock,
                eligible_supply=sum(original_stock.values()),
                missing_inventory_buckets=missing,
                total_verified_net_demand=current_total,
                known_net_demand_subtotal=known_total,
                eligible_net_demand=sum(original_demands.values()),
                total_recommended_allocation=allocated,
                remaining_inventory=known_stock - allocated,
                remaining_unmet_demand=total - allocated if total is not None else None,
                demand_coverage_percentage=None
                if total is None
                else (round(100 * allocated / total, 4) if total else 100.0),
                inventory_utilization_percentage=round(100 * allocated / known_stock, 4)
                if known_stock
                else 0.0,
                shelters_with_unmet_demand=[
                    r.shelter_id for r in resource_demands if r.remaining_net_demand
                ],
                critical_shelters_supported=[
                    r.shelter_id
                    for r in resource_demands
                    if r.recommended_allocation
                    and indexed[r.shelter_id].risk_context.classification == "CRITICAL"
                ],
                fairness_target_quantity=sum(targets.values()),
                fair_share_allocated=sum(fair.values()),
                minimum_targets_achieved=sum(r.minimum_target_achieved for r in resource_demands),
                minimum_targets_not_achieved=[
                    r.shelter_id
                    for r in resource_demands
                    if r.eligible and not r.minimum_target_achieved
                ],
                manual_review_shelters=[sid for sid in shelters if reasons[sid]],
            )
        )
        if summaries[-1].minimum_targets_not_achieved:
            warnings.append(f"{resource.value}: supply cannot reach all minimum coverage targets.")
        if missing:
            warnings.append(
                f"{resource.value}: missing inventory buckets; total supply is unknown."
            )
    return AllocationResult(
        recommendations=recommendations,
        resource_summaries=summaries,
        unfulfilled_demand=demand_balances,
        unused_inventory=inventory_balances,
        manual_review=manual,
        warnings=warnings,
        algorithm_version=config.algorithm_version,
        generated_at=now,
        snapshot_metadata=metadata,
        planning_only=planning,
        allocation_steps=step_count,
        heap_pops=pops,
        stale_heap_entries_skipped=stale,
        demand_context=[indexed[sid] for sid in shelters],
    )
