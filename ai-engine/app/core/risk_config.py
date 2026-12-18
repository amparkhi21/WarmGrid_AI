"""Immutable server-owned prototype assumptions; never accepted in risk requests."""

import math
from typing import Annotated, Final, Literal, Self

from pydantic import ConfigDict, Field, model_validator

from app.schemas.common import ContractModel
from app.schemas.resources import ResourceType

ALGORITHM_VERSION: Final = "winter-risk-v1.0.0"
type ComponentName = Literal["temperature", "shortage", "vulnerability", "occupancy"]
type Weight = Annotated[float, Field(strict=True, ge=0, le=1)]
type ResourceWeight = Annotated[float, Field(strict=True, ge=0, le=1_000_000)]


class FrozenRiskModel(ContractModel):
    model_config = ConfigDict(frozen=True)


class RiskWeights(FrozenRiskModel):
    temperature: Weight = 0.35
    shortage: Weight = 0.35
    vulnerability: Weight = 0.20
    occupancy: Weight = 0.10

    def as_mapping(self) -> dict[ComponentName, float]:
        return {
            "temperature": self.temperature,
            "shortage": self.shortage,
            "vulnerability": self.vulnerability,
            "occupancy": self.occupancy,
        }

    @model_validator(mode="after")
    def sum_to_one(self) -> Self:
        if not math.isclose(math.fsum(self.as_mapping().values()), 1, rel_tol=0, abs_tol=1e-9):
            raise ValueError("Risk weights must sum to one within 1e-9")
        return self


class TemperatureBoundaries(FrozenRiskModel):
    warm_boundary: Annotated[float, Field(strict=True, ge=-150, le=100)] = 20.0
    cold_boundary: Annotated[float, Field(strict=True, ge=-150, le=100)] = -5.0

    @model_validator(mode="after")
    def ordered(self) -> Self:
        if self.warm_boundary <= self.cold_boundary:
            raise ValueError("Warm boundary must exceed cold boundary")
        return self


class RiskThresholds(FrozenRiskModel):
    moderate: Annotated[float, Field(strict=True, gt=0, le=100)] = 30.0
    high: Annotated[float, Field(strict=True, gt=0, le=100)] = 60.0
    critical: Annotated[float, Field(strict=True, gt=0, le=100)] = 80.0

    @model_validator(mode="after")
    def ordered(self) -> Self:
        if not self.moderate < self.high < self.critical:
            raise ValueError("Risk thresholds must be strictly increasing")
        return self


class ResourceWeights(FrozenRiskModel):
    blanket: ResourceWeight = Field(default=1.0, alias="BLANKET")
    jacket: ResourceWeight = Field(default=1.0, alias="JACKET")
    sweater: ResourceWeight = Field(default=1.0, alias="SWEATER")
    gloves: ResourceWeight = Field(default=1.0, alias="GLOVES")
    socks: ResourceWeight = Field(default=1.0, alias="SOCKS")
    other: ResourceWeight = Field(default=1.0, alias="OTHER")

    def for_resource(self, resource: ResourceType) -> float:
        return float(getattr(self, resource.value.lower()))

    @model_validator(mode="after")
    def nonzero(self) -> Self:
        if not any(self.for_resource(resource) > 0 for resource in ResourceType):
            raise ValueError("At least one resource weight must be positive")
        return self


class RiskConfig(FrozenRiskModel):
    algorithm_version: Literal["winter-risk-v1.0.0"] = ALGORITHM_VERSION
    weights: RiskWeights = Field(default_factory=RiskWeights)
    temperature: TemperatureBoundaries = Field(default_factory=TemperatureBoundaries)
    thresholds: RiskThresholds = Field(default_factory=RiskThresholds)
    resource_weights: ResourceWeights = Field(default_factory=ResourceWeights)
    rounding_policy: Literal["HALF_UP_2DP_CLASSIFY_DISPLAYED_SCORE"] = (
        "HALF_UP_2DP_CLASSIFY_DISPLAYED_SCORE"
    )
    assumptions: tuple[str, ...] = (
        "Configurable prototype assumptions, not validated medical or humanitarian standards.",
        "All four components are required; missing components are never reweighted.",
        "All six resource requirements must be explicit, including verified zero requirements.",
        "Recommendations are advisory and require authoritative NGO/backend review.",
    )
