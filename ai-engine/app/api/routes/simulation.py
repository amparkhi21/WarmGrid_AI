"""Hypothetical planning APIs; no backend approval, deliveries or persistence."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from starlette.exceptions import HTTPException

from app.schemas.common import Success
from app.schemas.simulation import (
    SimulationCompareData,
    SimulationCompareRequest,
    SimulationPublicConfig,
    SimulationRunData,
    SimulationRunRequest,
    SimulationValidationData,
)
from app.services.simulation_service import SimulationService

router = APIRouter(prefix="/api/v1/simulation", tags=["Hypothetical scenario planning"])


def get_simulation_service(request: Request) -> SimulationService:
    service: SimulationService | None = request.app.state.simulation_service
    if service is None:
        raise HTTPException(503)
    return service


@router.get("/config", response_model=Success[SimulationPublicConfig])
async def config(
    service: Annotated[SimulationService, Depends(get_simulation_service)],
) -> Success[SimulationPublicConfig]:
    return Success(message="Public simulation planning capabilities", data=service.public_config())


@router.post("/run", response_model=Success[SimulationRunData])
async def run(
    body: SimulationRunRequest,
    service: Annotated[SimulationService, Depends(get_simulation_service)],
) -> Success[SimulationRunData]:
    return Success(message="Hypothetical scenario calculated", data=await service.run(body))


@router.post("/compare", response_model=Success[SimulationCompareData])
async def compare(
    body: SimulationCompareRequest,
    service: Annotated[SimulationService, Depends(get_simulation_service)],
) -> Success[SimulationCompareData]:
    return Success(message="Hypothetical scenarios compared", data=await service.compare(body))


@router.post("/validate", response_model=Success[SimulationValidationData])
async def validate(
    body: SimulationRunRequest,
    service: Annotated[SimulationService, Depends(get_simulation_service)],
) -> Success[SimulationValidationData]:
    return Success(message="Scenario checked without allocation", data=service.validate(body))
