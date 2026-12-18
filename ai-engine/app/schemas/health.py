from typing import Literal

from app.schemas.common import ContractModel


class HealthData(ContractModel):
    service: Literal["warmgrid-ai-engine"] = "warmgrid-ai-engine"
    status: Literal["healthy"] = "healthy"
    version: str


class Capability(ContractModel):
    configured: bool
    implemented: bool
    operational: bool


class ReadyData(ContractModel):
    service: Literal["warmgrid-ai-engine"] = "warmgrid-ai-engine"
    status: Literal["ready"] = "ready"
    version: str
    scope: Literal["foundation"] = "foundation"
    dependencies_checked: Literal[False] = False
    capabilities: dict[str, Capability]
    weather_provider_status: str = "disabled"
