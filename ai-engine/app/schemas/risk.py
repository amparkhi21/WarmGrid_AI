"""Risk wrappers reuse Phase 01 shelter, requirement, incoming and scope contracts."""

from enum import StrEnum
from typing import Literal, Self

from pydantic import AwareDatetime, Field, model_validator

from app.core.risk_config import ComponentName
from app.schemas.common import ContractModel, Identifier, PositiveQuantity, Quantity
from app.schemas.recommendations import MAX_INCOMING, RiskAssessmentInput
from app.schemas.resources import ConfirmedIncomingResource, ResourceType, RiskLevel, Shelter
from app.schemas.weather import ForecastHours, WeatherData


class RiskRequestOptions(ContractModel):
    organization_id: Identifier
    confirmed_incoming: list[ConfirmedIncomingResource] | None = Field(
        default=None,
        max_length=MAX_INCOMING,
    )
    hours: ForecastHours = 24


class SingleRiskRequest(RiskRequestOptions):
    shelter: Shelter

    @model_validator(mode="after")
    def scoped(self) -> Self:
        RiskAssessmentInput(
            organization_id=self.organization_id,
            shelters=[self.shelter],
            confirmed_incoming=self.confirmed_incoming or [],
        )
        return self


class BatchRiskRequest(RiskRequestOptions):
    shelters: list[Shelter] = Field(min_length=1, max_length=25)

    @model_validator(mode="after")
    def scoped(self) -> Self:
        RiskAssessmentInput(
            organization_id=self.organization_id,
            shelters=self.shelters,
            confirmed_incoming=self.confirmed_incoming or [],
        )
        return self


class DataQualityState(StrEnum):
    COMPLETE = "COMPLETE"
    PARTIAL = "PARTIAL"
    STALE = "STALE"
    INSUFFICIENT_DATA = "INSUFFICIENT_DATA"


class QualityIssue(ContractModel):
    code: str
    message: str


class DataQuality(ContractModel):
    state: DataQualityState
    issues: list[QualityIssue]


class ComponentResult(ContractModel):
    score: float | None
    weight: float
    weighted_contribution: float | None
    explanation: str


class RiskComponents(ContractModel):
    temperature: ComponentResult
    shortage: ComponentResult
    vulnerability: ComponentResult
    occupancy: ComponentResult


class ResourceShortage(ContractModel):
    resource_type: ResourceType
    requirement_source: Literal["EXPLICIT", "LEGACY_BLANKET_ALIASES", "MISSING"]
    required_quantity: Quantity | None = None
    available_quantity: Quantity | None = None
    confirmed_incoming_quantity: Quantity | None = None
    incoming_source: Literal[
        "ALLOCATION_PROVENANCE", "BACKEND_SUMMARY", "NOT_REQUIRED", "MISSING"
    ] = "MISSING"
    physical_shortage: Quantity | None = None
    net_unmet_demand: Quantity | None = None
    shortage_ratio: float | None = None
    shortage_score: float | None = None
    configured_weight: float
    normalized_weight: float = 0
    included_in_weighted_mean: bool = False
    issues: list[str] = Field(default_factory=list)


class OccupancyContext(ContractModel):
    current_occupancy: Quantity
    capacity: PositiveQuantity | None
    occupancy_percentage: float | None
    is_over_capacity: bool | None
    excess_population: Quantity | None


class RiskFactor(ContractModel):
    component: ComponentName
    weighted_contribution: float
    explanation: str


class RiskAssessment(ContractModel):
    shelter_id: Identifier
    organization_id: Identifier
    shelter_name: str
    shelter_status: Literal["ACTIVE", "INACTIVE"]
    shelter_version: PositiveQuantity | None
    requirement_version: PositiveQuantity | None
    risk_score: float | None
    classification: Literal["LOW", "MODERATE", "HIGH", "CRITICAL"] | None
    risk_level: RiskLevel | None
    components: RiskComponents
    resource_shortages: list[ResourceShortage]
    occupancy: OccupancyContext
    weather: WeatherData | None
    temperature_used: float | None
    temperature_measurement_type: (
        Literal["MINIMUM_FORECAST_APPARENT", "MINIMUM_FORECAST_AIR"] | None
    )
    forecast_hours: ForecastHours
    data_quality: DataQuality
    primary_risk_factors: list[RiskFactor]
    recommended_action: str
    explanation: str
    manual_review_required: bool
    provisional: bool
    is_empty: bool
    eligible_for_ranking: bool
    advisory_only: Literal[True] = True
    algorithm_version: str
    calculated_at: AwareDatetime


class RiskBatchData(ContractModel):
    results: list[RiskAssessment]
    scored_count: int
    unscored_count: int
    manual_review_count: int
    partial: bool


class RankedAssessment(ContractModel):
    position: int
    assessment: RiskAssessment
    ranking_explanation: str


class ExcludedAssessment(ContractModel):
    assessment: RiskAssessment
    reason: Literal["INACTIVE_SHELTER", "EMPTY_SHELTER"]


class RiskRankingData(ContractModel):
    ranked: list[RankedAssessment]
    manual_review: list[RiskAssessment]
    excluded: list[ExcludedAssessment]
    algorithm_version: str
