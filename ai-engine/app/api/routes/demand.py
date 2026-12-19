"""Read-only, scoped and bounded advisory demand APIs."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from starlette.exceptions import HTTPException

from app.core.demand_config import DemandConfig
from app.schemas.common import Success
from app.schemas.demand import (
    BatchDemandRequest,
    DemandBatchData,
    DemandEstimate,
    DemandSummaryData,
    ForecastDemandRequest,
    SingleDemandRequest,
)
from app.services.demand_service import DemandService

router = APIRouter(prefix="/api/v1/demand", tags=["Advisory resource demand"])


def get_demand_service(request: Request) -> DemandService:
    service: DemandService | None = request.app.state.demand_service
    if service is None:
        raise HTTPException(503)
    return service


@router.get("/config", response_model=Success[DemandConfig])
async def demand_config(request: Request) -> Success[DemandConfig]:
    return Success(
        message="Public prototype demand planning configuration",
        data=request.app.state.settings.demand_config,
    )


@router.post("/estimate", response_model=Success[DemandEstimate])
async def estimate(
    body: SingleDemandRequest, service: Annotated[DemandService, Depends(get_demand_service)]
) -> Success[DemandEstimate]:
    return Success(message="Advisory demand estimate calculated", data=await service.estimate(body))


@router.post("/forecast", response_model=Success[DemandEstimate])
async def forecast(
    body: ForecastDemandRequest, service: Annotated[DemandService, Depends(get_demand_service)]
) -> Success[DemandEstimate]:
    return Success(
        message="Advisory demand projection calculated", data=await service.estimate(body)
    )


@router.post("/batch", response_model=Success[DemandBatchData])
async def batch(
    body: BatchDemandRequest, service: Annotated[DemandService, Depends(get_demand_service)]
) -> Success[DemandBatchData]:
    return Success(message="Advisory demand batch processed", data=await service.batch(body))


@router.post("/summary", response_model=Success[DemandSummaryData])
async def summary(
    body: BatchDemandRequest, service: Annotated[DemandService, Depends(get_demand_service)]
) -> Success[DemandSummaryData]:
    return Success(
        message="Resource-wise demand summary calculated", data=await service.summary(body)
    )
