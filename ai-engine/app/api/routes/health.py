from fastapi import APIRouter, Request
from starlette.exceptions import HTTPException

from app.core.config import Settings
from app.schemas.common import Failure, Success
from app.schemas.health import Capability, HealthData, ReadyData
from app.services.weather_service import WeatherService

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
    service: WeatherService = request.app.state.weather_service
    capabilities["weatherIntelligence"] = Capability(
        configured=settings.weather_enabled,
        implemented=True,
        operational=service.provider_status == "available",
    )
    capabilities["riskAssessment"] = Capability(
        configured=True,
        implemented=True,
        operational=service.provider_status == "available",
    )
    capabilities["demandEstimation"] = Capability(
        configured=True,
        implemented=True,
        operational=True,
    )
    capabilities["allocationRecommendations"] = Capability(
        configured=True,
        implemented=True,
        operational=True,
    )
    for feature, configured in {
        "bedrockInference": settings.bedrock_enabled,
    }.items():
        capabilities[feature] = Capability(
            configured=configured, implemented=True, operational=False
        )
    capabilities["simulation"] = Capability(configured=True, implemented=True, operational=True)
    capabilities["reallocationRecommendations"] = Capability(
        configured=True, implemented=True, operational=True
    )
    return Success(
        message="WarmGrid AI Engine foundation is ready",
        data=ReadyData(
            version=settings.app_version,
            capabilities=capabilities,
            weather_provider_status=service.provider_status,
        ),
    )
