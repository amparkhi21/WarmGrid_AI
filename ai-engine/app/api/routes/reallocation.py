"""Read-only whole-bundle advice, separate from backend reassignment execution."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from starlette.exceptions import HTTPException

from app.schemas.common import Success
from app.schemas.reallocation import (
    ProposedReallocationRequest,
    ReallocationBatchData,
    ReallocationBatchRequest,
    ReallocationPublicConfig,
    ReallocationRecommendation,
    ReallocationRequest,
    ReallocationValidationData,
)
from app.services.reallocation_service import ReallocationService

router = APIRouter(prefix="/api/v1/reallocation", tags=["Whole-bundle destination advice"])


def get_reallocation_service(request: Request) -> ReallocationService:
    service: ReallocationService | None = request.app.state.reallocation_service
    if service is None:
        raise HTTPException(503)
    return service


@router.get("/config", response_model=Success[ReallocationPublicConfig])
async def config(
    service: Annotated[ReallocationService, Depends(get_reallocation_service)],
) -> Success[ReallocationPublicConfig]:
    return Success(message="Public advisory reallocation policy", data=service.public_config())


@router.post("/recommend", response_model=Success[ReallocationRecommendation])
async def recommend(
    body: ReallocationRequest,
    service: Annotated[ReallocationService, Depends(get_reallocation_service)],
) -> Success[ReallocationRecommendation]:
    return Success(
        message="Whole-bundle recommendation calculated", data=await service.recommend(body)
    )


@router.post("/batch", response_model=Success[ReallocationBatchData])
async def batch(
    body: ReallocationBatchRequest,
    service: Annotated[ReallocationService, Depends(get_reallocation_service)],
) -> Success[ReallocationBatchData]:
    return Success(
        message="Whole-bundle batch recommendations calculated", data=await service.batch(body)
    )


@router.post("/validate", response_model=Success[ReallocationValidationData])
async def validate(
    body: ProposedReallocationRequest,
    service: Annotated[ReallocationService, Depends(get_reallocation_service)],
) -> Success[ReallocationValidationData]:
    return Success(
        message="Destination checked against supplied snapshots", data=await service.validate(body)
    )


@router.post("/simulate", response_model=Success[ReallocationValidationData])
async def simulate(
    body: ProposedReallocationRequest,
    service: Annotated[ReallocationService, Depends(get_reallocation_service)],
) -> Success[ReallocationValidationData]:
    return Success(
        message="Hypothetical commitment transfer evaluated",
        data=await service.validate(body, simulate=True),
    )
