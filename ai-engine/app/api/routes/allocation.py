"""Advisory allocation APIs, separate from the Node proposal/approval workflow."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from starlette.exceptions import HTTPException

from app.core.allocation_config import AllocationConfig
from app.schemas.allocation import (
    AllocationResult,
    AllocationValidationResult,
    BatchAllocationRequest,
    SingleAllocationRequest,
    ValidateAllocationRequest,
)
from app.schemas.common import Success
from app.services.allocation_service import AllocationService

router = APIRouter(prefix="/api/v1/allocation", tags=["Advisory allocation"])


def get_allocation_service(request: Request) -> AllocationService:
    service: AllocationService | None = request.app.state.allocation_service
    if service is None:
        raise HTTPException(503)
    return service


@router.get("/config", response_model=Success[AllocationConfig])
async def allocation_config(request: Request) -> Success[AllocationConfig]:
    return Success(
        message="Public prototype allocation policy",
        data=request.app.state.settings.allocation_config,
    )


@router.post("/recommend", response_model=Success[AllocationResult])
async def recommend(
    body: SingleAllocationRequest,
    service: Annotated[AllocationService, Depends(get_allocation_service)],
) -> Success[AllocationResult]:
    return Success(
        message="Advisory allocation recommendation calculated", data=await service.recommend(body)
    )


@router.post("/batch", response_model=Success[AllocationResult])
async def batch(
    body: BatchAllocationRequest,
    service: Annotated[AllocationService, Depends(get_allocation_service)],
) -> Success[AllocationResult]:
    return Success(
        message="Advisory allocation batch calculated", data=await service.recommend(body)
    )


@router.post("/validate", response_model=Success[AllocationValidationResult])
async def validate(
    body: ValidateAllocationRequest,
    service: Annotated[AllocationService, Depends(get_allocation_service)],
) -> Success[AllocationValidationResult]:
    return Success(
        message="Proposals checked against supplied snapshots", data=await service.validate(body)
    )
