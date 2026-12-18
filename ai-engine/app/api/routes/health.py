from fastapi import APIRouter, Request
from starlette.exceptions import HTTPException

from app.core.config import Settings
from app.schemas.common import Failure, Success
from app.schemas.health import Capability, HealthData, ReadyData

router = APIRouter(tags=["Service diagnostics"])


@router.get("/", response_model=Success[HealthData])
@router.get("/api/v1/health", response_model=Success[HealthData])
async def health(request: Request) -> Success[HealthData]:
    settings: Settings = request.app.state.settings
    return Success(
        message=f"{settings.app_name} is running", data=HealthData(version=settings.app_version)
    )


@router.get("/api/v1/ready", response_model=Success[ReadyData], responses={503: {"model": Failure}})
async def ready(request: Request) -> Success[ReadyData]:
    if not request.app.state.ready:
        raise HTTPException(503)
    settings: Settings = request.app.state.settings
    capabilities = {
        "httpFoundation": Capability(configured=True, implemented=True, operational=True),
        "sharedContracts": Capability(configured=True, implemented=True, operational=True),
    }
    for feature, configured in {
        "weatherIntelligence": settings.weather_enabled,
        "bedrockInference": settings.bedrock_enabled,
        "riskAssessment": False,
        "demandEstimation": False,
        "allocationRecommendations": False,
        "simulation": False,
    }.items():
        capabilities[feature] = Capability(
            configured=configured, implemented=False, operational=False
        )
    return Success(
        message="WarmGrid AI Engine foundation is ready",
        data=ReadyData(version=settings.app_version, capabilities=capabilities),
    )
