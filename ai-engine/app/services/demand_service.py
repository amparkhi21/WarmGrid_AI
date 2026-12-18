"""Demand orchestration is downstream of risk/current shortages; no circular feedback."""

from collections.abc import Sequence
from datetime import UTC

from app.algorithms.demand_estimation import aggregate_resources, estimate_demand
from app.core.demand_config import DemandConfig
from app.core.demand_errors import DemandInputError
from app.schemas.demand import (
    BatchDemandRequest,
    DemandBatchData,
    DemandEstimate,
    DemandIncoming,
    DemandRequestOptions,
    DemandSummaryData,
    ShelterDemandPlan,
    SingleDemandRequest,
    validate_plan,
)
from app.schemas.resources import ConfirmedIncomingResource, Shelter
from app.schemas.risk import BatchRiskRequest
from app.services.risk_service import RiskService
from app.utils.clock import Clock, SystemClock


class DemandService:
    def __init__(
        self, risk: RiskService, config: DemandConfig, *, clock: Clock | None = None
    ) -> None:
        self.risk = risk
        self.config = config
        self.clock = clock or SystemClock()

    async def _many(
        self,
        request: DemandRequestOptions,
        shelters: Sequence[Shelter],
        plans: Sequence[ShelterDemandPlan],
    ) -> list[DemandEstimate]:
        as_of = (request.as_of or self.clock.now()).astimezone(UTC)
        indexed = {plan.shelter_id: plan for plan in plans}
        try:
            for shelter in shelters:
                validate_plan(
                    indexed.get(shelter.id, ShelterDemandPlan(shelter_id=shelter.id)),
                    shelter,
                    request.forecast_hours,
                    as_of,
                )
        except ValueError:
            raise DemandInputError("Invalid demand projection timestamp or horizon") from None
        current: list[ConfirmedIncomingResource] | None = None
        grouped: dict[str, list[DemandIncoming]] = {}
        if request.confirmed_incoming is not None:
            current = [
                item for item in request.confirmed_incoming if not item.excluded_from_incoming
            ]
            for item in request.confirmed_incoming:
                grouped.setdefault(item.shelter_id, []).append(item)
        risk_result = await self.risk.batch(
            BatchRiskRequest(
                organization_id=request.organization_id,
                shelters=list(shelters),
                confirmed_incoming=current,
                hours=48 if request.forecast_hours == 48 else 24,
            )
        )
        return [
            estimate_demand(
                shelter,
                indexed.get(shelter.id, ShelterDemandPlan(shelter_id=shelter.id)),
                grouped.get(shelter.id, []) if request.confirmed_incoming is not None else None,
                risk,
                self.config,
                request.forecast_hours,
                as_of,
                self.clock.now(),
            )
            for shelter, risk in zip(shelters, risk_result.results, strict=True)
        ]

    async def estimate(self, request: SingleDemandRequest) -> DemandEstimate:
        return (await self._many(request, [request.shelter], [request.plan()]))[0]

    async def batch(self, request: BatchDemandRequest) -> DemandBatchData:
        results = await self._many(request, request.shelters, request.plans)
        estimated = sum(item.classification != "INSUFFICIENT_DATA" for item in results)
        return DemandBatchData(
            results=results,
            estimated_count=estimated,
            incomplete_count=len(results) - estimated,
            partial=0 < estimated < len(results),
        )

    async def summary(self, request: BatchDemandRequest) -> DemandSummaryData:
        batch = await self.batch(request)
        totals = aggregate_resources(batch.results)
        return DemandSummaryData(
            results=batch.results,
            totals=totals,
            forecast_hours=request.forecast_hours,
            manual_review_required=any(item.manual_review_required for item in batch.results)
            or any(item.issues for item in totals),
        )
