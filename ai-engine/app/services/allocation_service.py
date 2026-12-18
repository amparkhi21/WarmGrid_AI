"""Read-only allocation orchestration; no backend, database or persistence client."""

from app.algorithms.allocation import allocate
from app.algorithms.demand_estimation import estimate_demand
from app.algorithms.risk_scoring import assess_shelter
from app.core.allocation_config import AllocationConfig
from app.core.allocation_errors import AllocationInputError
from app.schemas.allocation import (
    AllocationRequest,
    AllocationResult,
    AllocationValidationResult,
    ProposalViolation,
    ValidateAllocationRequest,
)
from app.schemas.demand import DemandEstimate, ShelterDemandPlan
from app.schemas.resources import ResourceType
from app.schemas.risk import BatchRiskRequest
from app.services.demand_service import DemandService
from app.utils.clock import Clock, SystemClock


class AllocationService:
    def __init__(
        self, demand: DemandService, config: AllocationConfig, *, clock: Clock | None = None
    ) -> None:
        self.demand = demand
        self.config = config
        self.clock = clock or SystemClock()

    async def prepare(
        self, request: AllocationRequest
    ) -> tuple[list[DemandEstimate], dict[str, list[str]]]:
        if (
            len(request.shelters) > self.config.max_shelters
            or len(request.collection_centres) > self.config.max_centres
            or len(request.inventory) > self.config.max_inventory_buckets
            or (
                isinstance(request, ValidateAllocationRequest)
                and len(request.proposed_allocations) > self.config.max_proposed_lines
            )
        ):
            raise AllocationInputError
        now = self.clock.now()
        supplied = {risk.shelter_id: risk for risk in request.risk_snapshots}
        unsupplied = [s for s in request.shelters if s.id not in supplied]
        active_incoming = (
            None
            if request.confirmed_incoming is None
            else [item for item in request.confirmed_incoming if not item.excluded_from_incoming]
        )
        computed = {}
        if unsupplied:
            ids = {s.id for s in unsupplied}
            batch = await self.demand.risk.batch(
                BatchRiskRequest(
                    organization_id=request.organization_id,
                    shelters=unsupplied,
                    confirmed_incoming=None
                    if active_incoming is None
                    else [item for item in active_incoming if item.shelter_id in ids],
                    hours=request.forecast_hours,
                )
            )
            computed = {risk.shelter_id: risk for risk in batch.results}
        plans = {plan.shelter_id: plan for plan in request.plans}
        results: list[DemandEstimate] = []
        issues: dict[str, list[str]] = {}
        for shelter in sorted(request.shelters, key=lambda s: s.id):
            records = (
                None
                if request.confirmed_incoming is None
                else [item for item in request.confirmed_incoming if item.shelter_id == shelter.id]
            )
            if shelter.id in supplied:
                snapshot = supplied[shelter.id]
                totals: dict[ResourceType, int] | None = None
                if active_incoming is not None:
                    totals = {}
                    for item in active_incoming:
                        if item.shelter_id == shelter.id:
                            totals[item.resource_type] = (
                                totals.get(item.resource_type, 0) + item.quantity
                            )
                risk = assess_shelter(
                    shelter,
                    totals,
                    snapshot.weather,
                    self.demand.risk.config,
                    request.forecast_hours,
                    snapshot.calculated_at,
                )
                # Recompute scores, versions, shortages and classifications from current inputs.
                fields = (
                    "organization_id",
                    "shelter_id",
                    "shelter_status",
                    "shelter_version",
                    "requirement_version",
                    "risk_score",
                    "classification",
                    "risk_level",
                    "components",
                    "resource_shortages",
                    "occupancy",
                    "temperature_used",
                    "temperature_measurement_type",
                    "forecast_hours",
                    "data_quality",
                    "provisional",
                    "is_empty",
                    "eligible_for_ranking",
                    "algorithm_version",
                )
                if not self.config.allow_trusted_risk_snapshots:
                    issues.setdefault(shelter.id, []).append("TRUSTED_RISK_SNAPSHOTS_DISABLED")
                if any(getattr(snapshot, key) != getattr(risk, key) for key in fields):
                    issues.setdefault(shelter.id, []).append("RISK_SNAPSHOT_MISMATCH")
                if snapshot.weather is not None and (
                    snapshot.weather.latitude != shelter.lat
                    or snapshot.weather.longitude != shelter.lng
                ):
                    issues.setdefault(shelter.id, []).append("WEATHER_LOCATION_MISMATCH")
            else:
                risk = computed[shelter.id]
            results.append(
                estimate_demand(
                    shelter,
                    plans.get(shelter.id, ShelterDemandPlan(shelter_id=shelter.id)),
                    records,
                    risk,
                    self.demand.config,
                    request.forecast_hours if request.demand_mode == "PROJECTED" else 0,
                    request.snapshot_generated_at,
                    now,
                )
            )
        return results, issues

    async def recommend(self, request: AllocationRequest) -> AllocationResult:
        estimates, issues = await self.prepare(request)
        return allocate(request, estimates, self.config, self.clock.now(), issues)

    async def validate(self, request: ValidateAllocationRequest) -> AllocationValidationResult:
        # The same eligibility calculation applies, but proposed quantities are checked together.
        result = await self.recommend(request)
        demand = {(row.shelter_id, row.resource_type): row for row in result.unfulfilled_demand}
        stock = {
            (row.collection_centre_id, row.resource_type): row for row in result.unused_inventory
        }
        shelters = {s.id: s for s in request.shelters}
        total_demand: dict[tuple[str, ResourceType], int] = {}
        total_stock: dict[tuple[str, ResourceType], int] = {}
        violations: list[ProposalViolation] = []
        if result.planning_only:
            violations.append(
                ProposalViolation(
                    code="PLANNING_ONLY", message="Demo/projected plans cannot be approved"
                )
            )
        for proposal in request.proposed_allocations:
            dk = proposal.shelter_id, proposal.resource_type
            sk = proposal.collection_centre_id, proposal.resource_type
            total_demand[dk] = total_demand.get(dk, 0) + proposal.quantity
            total_stock[sk] = total_stock.get(sk, 0) + proposal.quantity
            codes = []
            if dk not in demand:
                codes.append("UNKNOWN_SHELTER_OR_RESOURCE")
            elif not demand[dk].eligible:
                codes.append("INELIGIBLE_SHELTER")
            if sk not in stock:
                codes.append("UNKNOWN_CENTRE_INVENTORY_OR_RESOURCE")
            elif not stock[sk].eligible:
                codes.append("INELIGIBLE_INVENTORY")
            if (
                proposal.shelter_id in shelters
                and proposal.requirement_version
                != shelters[proposal.shelter_id].requirement_version
            ):
                codes.append("REQUIREMENT_VERSION_MISMATCH")
            if sk in stock and proposal.inventory_version != stock[sk].inventory_version:
                codes.append("INVENTORY_VERSION_MISMATCH")
            violations.extend(
                ProposalViolation(
                    code=code,
                    message=code.replace("_", " ").lower(),
                    shelter_id=proposal.shelter_id,
                    collection_centre_id=proposal.collection_centre_id,
                    resource_type=proposal.resource_type,
                )
                for code in codes
            )
        for (sid, resource), amount in sorted(total_demand.items()):
            row = demand.get((sid, resource))
            if (
                row is not None
                and row.initial_net_demand is not None
                and amount > row.initial_net_demand
            ):
                violations.append(
                    ProposalViolation(
                        code="AGGREGATE_DEMAND_EXCEEDED",
                        message="Combined proposed lines exceed shelter net demand",
                        shelter_id=sid,
                        resource_type=resource,
                    )
                )
        for (cid, resource), amount in sorted(total_stock.items()):
            bucket = stock.get((cid, resource))
            if bucket is not None and amount > bucket.initial_available:
                violations.append(
                    ProposalViolation(
                        code="AGGREGATE_STOCK_EXCEEDED",
                        message="Combined proposed lines exceed available stock",
                        collection_centre_id=cid,
                        resource_type=resource,
                    )
                )
        return AllocationValidationResult(
            valid=not violations,
            violations=violations,
            warnings=result.warnings,
            snapshot_metadata=result.snapshot_metadata,
        )
