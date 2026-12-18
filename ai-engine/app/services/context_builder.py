"""Deterministic whitelisting of engine results into bounded, immutable evidence."""

import hashlib
import json
from dataclasses import dataclass
from datetime import datetime, timedelta

from app.core.bedrock_config import AIInputError, Feature
from app.core.config import Settings
from app.schemas.generative_ai import ActionCode, EvidenceFact, ExplanationContext
from app.schemas.reallocation import ReallocationBatchData
from app.schemas.resources import ResourceType
from app.schemas.risk import RiskAssessment
from app.schemas.simulation import SimulationCompareData
from app.schemas.weather import WeatherData


@dataclass(frozen=True)
class BuiltContext:
    facts_json: str
    prompt_json: str
    fingerprint: str
    notices: tuple[str, ...]
    omitted: int
    allowed_actions: dict[ActionCode, tuple[str, ...]]
    synthetic: bool

    def facts(self) -> list[EvidenceFact]:
        return [EvidenceFact.model_validate(f) for f in json.loads(self.facts_json)]


def canonical(value: object) -> str:
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False
    )


def check_scope(context: ExplanationContext) -> None:
    def walk(value: object) -> None:
        if isinstance(value, dict):
            if "organizationId" in value and value["organizationId"] != context.organization_id:
                raise AIInputError("Mixed organization context")
            for child in value.values():
                walk(child)
        elif isinstance(value, list):
            for child in value:
                walk(child)

    walk(context.model_dump(mode="json"))
    for rows, field in (
        (context.risks, "shelter_id"),
        (context.demands, "shelter_id"),
        (context.weather_snapshots, "shelter_id"),
    ):
        ids = [getattr(row, field) for row in rows]
        if len(ids) != len(set(ids)):
            raise AIInputError("Duplicate source subject")
    if any(d.shelter_id != d.risk_context.shelter_id for d in context.demands):
        raise AIInputError("Demand risk subject mismatch")


def build_context(
    source: ExplanationContext,
    feature: Feature,
    settings: Settings,
    now: datetime,
    *,
    subject_ids: set[str] | None = None,
    resource_filter: ResourceType | None = None,
) -> BuiltContext:
    check_scope(source)
    facts: list[EvidenceFact] = []
    notices = {"SOURCE_SNAPSHOT_ONLY", "NO_OPERATION_EXECUTED"}
    synthetic = source.synthetic
    actions: dict[ActionCode, list[str]] = {}
    removed = 0

    def add(
        subject: str,
        metric: str,
        value: int | float | str | None,
        unit: str,
        basis: str,
        path: str,
        stamp: datetime,
        action: ActionCode = "VERIFY_DATA",
        resource_type: ResourceType | None = None,
    ) -> None:
        nonlocal removed
        if subject_ids is not None and subject.casefold() not in subject_ids:
            return
        if resource_type is None and unit in ResourceType:
            resource_type = ResourceType(unit)
        if resource_filter is not None and resource_type != resource_filter:
            return
        if len(facts) >= 2000:
            removed += 1
            notices.add("TRUNCATED")
            return
        if value is None:
            notices.add("INCOMPLETE")
        if stamp > now + timedelta(seconds=30):
            notices.add("FUTURE_SOURCE")
        elif now - stamp > timedelta(minutes=15):
            notices.add("OLD_SOURCE")
        if basis in {"PROJECTED", "HYPOTHETICAL", "RECOMMENDED"}:
            notices.add(basis)
        fact = EvidenceFact.model_validate(
            dict(
                evidenceId=f"F{len(facts) + 1:04d}",
                subjectId=subject,
                metric=metric,
                value=value,
                unit=unit,
                basis=basis,
                sourcePath=path,
                asOf=stamp,
                resourceType=resource_type,
            )
        )
        facts.append(fact)
        actions.setdefault(action, []).append(fact.evidence_id)
        actions.setdefault("VERIFY_DATA", []).append(fact.evidence_id)

    def weather(sid: str, data: WeatherData | None, path: str) -> None:
        nonlocal synthetic
        if data is None:
            notices.add("INCOMPLETE")
            return
        synthetic |= data.is_synthetic or data.source == "SYNTHETIC_FIXTURE"
        if data.is_stale or data.expires_at < now:
            notices.add("STALE_WEATHER")
        if data.current_missing_values or (data.coverage and not data.coverage.complete):
            notices.add("INCOMPLETE")
        add(
            sid,
            "current_temperature",
            data.current_temperature,
            "°C",
            "CURRENT",
            path + ".currentTemperature",
            data.observed_at,
        )
        add(
            sid,
            "forecast_minimum_temperature",
            data.minimum_temperature,
            "°C",
            "PROJECTED",
            path + ".minimumTemperature",
            data.analyzed_at,
        )

    def risk(row: RiskAssessment, path: str) -> None:
        add(
            row.shelter_id,
            "risk_score",
            row.risk_score,
            "SCORE",
            "CURRENT",
            path + ".riskScore",
            row.calculated_at,
            "REVIEW_PRIORITY",
        )
        add(
            row.shelter_id,
            "risk_classification",
            row.classification,
            "CLASSIFICATION",
            "CURRENT",
            path + ".classification",
            row.calculated_at,
            "REVIEW_PRIORITY",
        )
        if row.manual_review_required or row.provisional or row.data_quality.state != "COMPLETE":
            notices.add("INCOMPLETE")
        if row.shelter_status != "ACTIVE" or row.is_empty:
            notices.add("INACTIVE_OR_EMPTY")
        for name in ("temperature", "shortage", "vulnerability", "occupancy"):
            component = getattr(row.components, name)
            add(
                row.shelter_id,
                name + "_contribution",
                component.weighted_contribution,
                "SCORE",
                "CURRENT",
                path + f".components.{name}.weightedContribution",
                row.calculated_at,
                "REVIEW_PRIORITY",
            )
        weather(row.shelter_id, row.weather, path + ".weather")

    include_all = feature in {"action-plan", "assistant"}
    if feature == "risk" or include_all:
        for index, assessment in sorted(
            enumerate(source.risks),
            key=lambda p: (p[1].risk_score is None, -(p[1].risk_score or 0), p[1].shelter_id),
        ):
            risk(assessment, f"risks[{index}]")
    if feature == "demand" or include_all:
        for index, demand in sorted(enumerate(source.demands), key=lambda p: p[1].shelter_id):
            if demand.manual_review_required or demand.data_quality.state in {
                "PARTIAL",
                "INSUFFICIENT_DATA",
            }:
                notices.add("INCOMPLETE")
            for ri, resource in enumerate(demand.resources):
                for metric in (
                    "current_net_demand",
                    "current_required",
                    "available_quantity",
                    "confirmed_incoming",
                    "physical_shortage",
                    "projected_required",
                    "projected_net_demand",
                    "additional_projected_demand",
                ):
                    basis = "PROJECTED" if "projected" in metric else "CURRENT"
                    add(
                        demand.shelter_id,
                        metric,
                        getattr(resource, metric),
                        resource.resource_type.value,
                        basis,
                        f"demands[{index}].resources[{ri}].{metric}",
                        demand.calculated_at,
                        "REVIEW_SHORTAGE",
                    )
            weather(
                demand.shelter_id,
                demand.risk_context.weather,
                f"demands[{index}].riskContext.weather",
            )
    allocation = source.allocation
    if allocation is not None and (feature == "allocation" or include_all):
        synthetic |= allocation.snapshot_metadata.contains_demo_data
        if allocation.manual_review:
            notices.add("INCOMPLETE")
        for i, line in enumerate(allocation.recommendations):
            for metric, unit in (
                ("quantity", line.resource_type.value),
                ("priority_score", "SCORE"),
                ("fair_share_contribution", line.resource_type.value),
                ("available_source_stock", line.resource_type.value),
                ("remaining_shelter_demand", line.resource_type.value),
            ):
                add(
                    line.shelter_id,
                    "allocation_" + metric,
                    getattr(line, metric),
                    unit,
                    "RECOMMENDED",
                    f"allocation.recommendations[{i}].{metric}",
                    allocation.generated_at,
                    "REVIEW_ALLOCATION",
                )
        for i, summary in enumerate(allocation.resource_summaries):
            for metric in (
                "total_recommended_allocation",
                "remaining_unmet_demand",
                "eligible_supply",
                "fair_share_allocated",
            ):
                add(
                    "RESOURCE_SUMMARY",
                    metric,
                    getattr(summary, metric),
                    summary.resource_type.value,
                    "RECOMMENDED",
                    f"allocation.resourceSummaries[{i}].{metric}",
                    allocation.generated_at,
                    "REVIEW_ALLOCATION",
                )
        for i, balance in enumerate(allocation.unfulfilled_demand):
            if not balance.eligible:
                notices.add("INCOMPLETE")
            for metric in (
                "initial_net_demand",
                "recommended_allocation",
                "remaining_net_demand",
                "fairness_target",
                "fair_share_allocated",
            ):
                add(
                    balance.shelter_id,
                    metric,
                    getattr(balance, metric),
                    balance.resource_type.value,
                    "RECOMMENDED",
                    f"allocation.unfulfilledDemand[{i}].{metric}",
                    allocation.generated_at,
                    "REVIEW_ALLOCATION",
                )
    simulation = source.simulation
    if simulation is not None and (feature == "simulation" or include_all):
        outcomes = (
            [(s.definition.id, s.comparison) for s in simulation.scenarios]
            if isinstance(simulation, SimulationCompareData)
            else [(simulation.definition.id, simulation.comparison)]
        )
        notices.add("HYPOTHETICAL")
        synthetic |= any(s.is_demo for s in simulation.baseline.source_snapshot.shelters)
        for sid, comparison in outcomes:
            if comparison is None:
                notices.add("INCOMPLETE")
                continue
            if comparison.manual_review_required:
                notices.add("INCOMPLETE")
            for ri, difference in enumerate(comparison.resource_metrics):
                for mi, change in sorted(
                    enumerate(difference.metrics),
                    key=lambda p: (p[1].metric != "resource_coverage_percentage", p[0]),
                ):
                    # Metric names are accepted only from the deterministic metric vocabulary.
                    if change.metric not in {
                        "resourceCoveragePercentage",
                        "resource_coverage_percentage",
                        "netUnmetDemand",
                        "net_unmet_demand",
                        "recommendedAllocation",
                        "recommended_allocation",
                        "remainingUnmetDemand",
                        "remaining_unmet_demand",
                        "unusedInventory",
                        "unused_inventory",
                        "physicalShortage",
                        "physical_shortage",
                    }:
                        continue
                    for side in ("before", "after", "delta"):
                        add(
                            sid,
                            "scenario_" + change.metric + "_" + side,
                            getattr(change, side),
                            ("PERCENTAGE_POINTS" if side == "delta" else "%")
                            if "coverage" in change.metric.lower()
                            else difference.resource_type.value,
                            "HYPOTHETICAL",
                            f"simulation.{sid}.resourceMetrics[{ri}].metrics[{mi}].{side}",
                            simulation.generated_at,
                            "REVIEW_SCENARIO",
                            difference.resource_type,
                        )
    reallocation = source.reallocation
    if reallocation is not None and (feature == "reallocation" or include_all):
        rows = (
            reallocation.recommendations
            if isinstance(reallocation, ReallocationBatchData)
            else [reallocation]
        )
        for i, delivery in enumerate(rows):
            synthetic |= delivery.snapshot_metadata.planning_only
            if delivery.recommendation_status in {"INSUFFICIENT_DATA", "MANUAL_REVIEW_REQUIRED"}:
                notices.add("INCOMPLETE")
            for metric, value, unit in (
                ("reallocation_status", delivery.recommendation_status.value, "CLASSIFICATION"),
                (
                    "whole_bundle_quantity",
                    delivery.quantity,
                    delivery.resource_type.value if delivery.resource_type else "UNITS",
                ),
                ("current_destination", delivery.current_shelter_id, "IDENTIFIER"),
                ("recommended_destination", delivery.recommended_shelter_id, "IDENTIFIER"),
            ):
                add(
                    delivery.delivery_id,
                    metric,
                    value,
                    unit,
                    "RECOMMENDED",
                    f"reallocation[{i}].{metric}",
                    delivery.generated_at,
                    "REVIEW_REASSIGNMENT",
                )
            for ci, candidate in enumerate(delivery.ranked_alternatives):
                add(
                    candidate.shelter_id,
                    "alternative_priority",
                    candidate.priority_score,
                    "SCORE",
                    "RECOMMENDED",
                    f"reallocation[{i}].rankedAlternatives[{ci}].priorityScore",
                    delivery.generated_at,
                    "REVIEW_REASSIGNMENT",
                )
                add(
                    candidate.shelter_id,
                    "alternative_net_demand",
                    candidate.net_demand_excluding_reviewed,
                    delivery.resource_type.value if delivery.resource_type else "UNITS",
                    "CURRENT",
                    f"reallocation[{i}].rankedAlternatives[{ci}].netDemandExcludingReviewed",
                    delivery.generated_at,
                    "REVIEW_REASSIGNMENT",
                )
                add(
                    candidate.shelter_id,
                    "alternative_eligibility",
                    candidate.eligibility,
                    "CLASSIFICATION",
                    "RECOMMENDED",
                    f"reallocation[{i}].rankedAlternatives[{ci}].eligibility",
                    delivery.generated_at,
                    "REVIEW_REASSIGNMENT",
                )
            if delivery.original_requirement is not None:
                add(
                    delivery.delivery_id,
                    "original_net_need",
                    delivery.original_requirement.net_demand_excluding_reviewed,
                    delivery.resource_type.value if delivery.resource_type else "UNITS",
                    "CURRENT",
                    f"reallocation[{i}].originalRequirement.netDemandExcludingReviewed",
                    delivery.generated_at,
                    "REVIEW_REASSIGNMENT",
                )
            notices.add("WHOLE_BUNDLE_ONLY")
    if feature == "risk" or include_all:
        known = {r.shelter_id for r in source.risks} | {d.shelter_id for d in source.demands}
        for i, snapshot in enumerate(source.weather_snapshots):
            if snapshot.shelter_id not in known:
                raise AIInputError("Weather subject has no authorized calculation context")
            weather(snapshot.shelter_id, snapshot.weather, f"weatherSnapshots[{i}].weather")
    if synthetic:
        notices.add("SYNTHETIC")
    if not facts:
        notices.add("MISSING_INPUTS")

    def payload(kept: list[EvidenceFact]) -> tuple[str, dict[ActionCode, tuple[str, ...]]]:
        ids = {f.evidence_id for f in kept}
        allowed = {
            a: tuple(dict.fromkeys(i for i in refs if i in ids)) for a, refs in actions.items()
        }
        allowed = {a: refs for a, refs in allowed.items() if refs}
        return canonical(
            dict(
                feature=feature,
                evidence=[f.model_dump(mode="json") for f in kept],
                allowedActions=allowed,
                notices=sorted(notices),
            )
        ), allowed

    # Remove whole lowest-priority rows; never shorten a number, ID, unit or timestamp.
    kept = list(facts)
    prompt, allowed = payload(kept)
    if len(prompt.encode("utf-8")) > settings.bedrock_max_context_bytes:
        notices.add("TRUNCATED")
        low, high = 0, len(facts)
        while low < high:
            middle = (low + high + 1) // 2
            trial, _ = payload(facts[:middle])
            if len(trial.encode("utf-8")) <= settings.bedrock_max_context_bytes:
                low = middle
            else:
                high = middle - 1
        kept = facts[:low]
        prompt, allowed = payload(kept)
    fact_json = canonical([f.model_dump(mode="json") for f in kept])
    return BuiltContext(
        fact_json,
        prompt,
        hashlib.sha256(prompt.encode()).hexdigest(),
        tuple(sorted(notices)),
        removed + len(facts) - len(kept),
        allowed,
        synthetic,
    )
