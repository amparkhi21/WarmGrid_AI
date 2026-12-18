"""Immutable, explicit prototype planning policies; no implicit per-person needs."""

from typing import Annotated, Final, Literal, Self

from pydantic import ConfigDict, Field, StrictBool, model_validator

from app.schemas.common import ContractModel
from app.schemas.resources import ResourceType

DEMAND_VERSION: Final = "resource-demand-v1.0.0"


class FrozenDemandModel(ContractModel):
    model_config = ConfigDict(frozen=True)


class WeatherBufferPolicy(FrozenDemandModel):
    enabled: StrictBool = False
    ratio: Annotated[float, Field(strict=True, ge=0, le=2)] = 0.0
    cold_threshold_c: Annotated[float, Field(strict=True, ge=-150, le=100)] | None = 0.0
    wind_threshold_kph: Annotated[float, Field(strict=True, ge=0, le=500)] | None = None
    drop_threshold_c: Annotated[float, Field(strict=True, ge=0, le=150)] | None = None

    @model_validator(mode="after")
    def has_trigger(self) -> Self:
        if (
            self.enabled
            and self.ratio > 0
            and all(
                value is None
                for value in (
                    self.cold_threshold_c,
                    self.wind_threshold_kph,
                    self.drop_threshold_c,
                )
            )
        ):
            raise ValueError("An enabled nonzero buffer needs an explicit weather trigger")
        return self


class ResourcePlanningPolicy(FrozenDemandModel):
    resource_type: ResourceType
    per_person: Annotated[float, Field(strict=True, ge=0, le=1000)] | None = None
    weather_buffer: WeatherBufferPolicy = Field(default_factory=WeatherBufferPolicy)


class DemandSeverityThresholds(FrozenDemandModel):
    moderate: Annotated[float, Field(strict=True, gt=0, le=1)] = 0.25
    high: Annotated[float, Field(strict=True, gt=0, le=1)] = 0.5
    critical: Annotated[float, Field(strict=True, gt=0, le=1)] = 0.8

    @model_validator(mode="after")
    def ordered(self) -> Self:
        if not self.moderate < self.high < self.critical:
            raise ValueError("Shortage ratio thresholds must increase strictly")
        return self


class DemandConfig(FrozenDemandModel):
    algorithm_version: Literal["resource-demand-v1.0.0"] = DEMAND_VERSION
    policies: tuple[ResourcePlanningPolicy, ...] = Field(default=(), max_length=6)
    severity: DemandSeverityThresholds = Field(default_factory=DemandSeverityThresholds)
    weather_reference_tolerance_seconds: int = Field(default=3600, ge=1, le=86400)
    assumptions: tuple[str, ...] = (
        "No per-person requirement is assumed for unconfigured resource types.",
        "Verified requirements are preserved unless an authorized future update is supplied.",
        "Available shelter stock is held constant; incoming is never added to it again.",
        "Untimed, overdue and late incoming is excluded from future conservative coverage.",
        "Weather buffers default to zero and are unvalidated prototype planning assumptions.",
        "Risk is contextual and never multiplies resource requirements.",
    )

    @model_validator(mode="after")
    def unique_policies(self) -> Self:
        if len({policy.resource_type for policy in self.policies}) != len(self.policies):
            raise ValueError("Duplicate resource planning policies")
        return self

    def for_resource(self, resource: ResourceType) -> ResourcePlanningPolicy:
        return next(
            (policy for policy in self.policies if policy.resource_type == resource),
            ResourcePlanningPolicy(resource_type=resource),
        )
