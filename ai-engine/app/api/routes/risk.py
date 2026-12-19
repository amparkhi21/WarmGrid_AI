"""Advisory risk endpoints. Configuration is read-only and owned by the server."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from starlette.exceptions import HTTPException

from app.core.risk_config import RiskConfig
from app.schemas.common import Success
from app.schemas.risk import (
    BatchRiskRequest,
    RiskAssessment,
    RiskBatchData,
    RiskRankingData,
    SingleRiskRequest,
)
from app.services.risk_service import RiskService

router = APIRouter(prefix="/api/v1/risk", tags=["Advisory winter risk"])


def get_risk_service(request: Request) -> RiskService:
    service: RiskService | None = request.app.state.risk_service
    if service is None:
        raise HTTPException(503)
    return service


@router.get("/config", response_model=Success[RiskConfig])
async def risk_config(request: Request) -> Success[RiskConfig]:
    return Success(
        message="Prototype risk scoring configuration", data=request.app.state.settings.risk_config
    )


@router.post("/assess", response_model=Success[RiskAssessment])
async def assess(
    body: SingleRiskRequest,
    service: Annotated[RiskService, Depends(get_risk_service)],
) -> Success[RiskAssessment]:
    return Success(message="Advisory risk assessment calculated", data=await service.assess(body))


@router.post("/batch", response_model=Success[RiskBatchData])
async def batch(
    body: BatchRiskRequest,
    service: Annotated[RiskService, Depends(get_risk_service)],
) -> Success[RiskBatchData]:
    return Success(message="Advisory risk batch processed", data=await service.batch(body))


@router.post("/rank", response_model=Success[RiskRankingData])
async def rank(
    body: BatchRiskRequest,
    service: Annotated[RiskService, Depends(get_risk_service)],
) -> Success[RiskRankingData]:
    return Success(message="Advisory risk ranking calculated", data=await service.rank(body))
