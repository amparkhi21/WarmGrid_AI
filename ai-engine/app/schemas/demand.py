"""Demand wrappers reuse existing shelters, incoming commitments and scope checks."""

from datetime import datetime
from enum import StrEnum
from typing import Literal, Self

from pydantic import AwareDatetime, Field, StrictBool, model_validator

from app.schemas.common import MAX_SAFE_INTEGER, ContractModel, Identifier, Name, Quantity
from app.schemas.recommendations import MAX_INCOMING, RiskAssessmentInput
from app.schemas.resources import ConfirmedIncomingResource, ResourceType, Shelter
from app.schemas.risk import QualityIssue, RiskAssessment

type DemandHours = Literal[0, 24, 48]
type DemandClassification = Literal[
    "NO_SHORTAGE",
    "CURRENT_SHORTAGE",
    "PROJECTED_SHORTAGE",
    "CURRENT_AND_PROJECTED_SHORTAGE",
    "INSUFFICIENT_DATA",
]
type ShortageSeverity = Literal["NONE", "LOW", "MODERATE", "HIGH", "CRITICAL", "UNKNOWN"]


class DemandIncoming(ConfirmedIncomingResource):
    expected_arrival_at: AwareDatetime | None = None
    already_included_in_available: StrictBool = False
    delivery_status: (
        Literal[
            "Pending",
            "In transit",
            "Delivered",
            "PENDING",
            "CLAIMED",
            "PICKED_UP",
            "IN_TRANSIT",
            "DELIVERED",
            "CANCELLED",
            "FAILED",
            "RETURNED",
        ]
        | None
    ) = None

    @property
    def excluded_from_incoming(self) -> bool:
        return self.already_included_in_available or self.delivery_status in {
            "Delivered",
            "DELIVERED",
            "CANCELLED",
            "RETURNED",
        }


class OccupancyProjection(ContractModel):
    current_occupancy: Quantity | None = None
    expected_arrivals: Quantity | None = None
    expected_departures: Quantity | None = None
    projected_occupancy: Quantity | None = None
    forecast_hours: Literal[24, 48]
    generated_at: AwareDatetime
    source: Name

    @model_validator(mode="after")
    def has_future_input(self) -> Self:
        if all(
            value is None
            for value in (
                self.expected_arrivals,
                self.expected_departures,
                self.projected_occupancy,
            )
        ):
            raise ValueError("Projection needs an explicit future occupancy or flow input")
        return self


class AuthorizedFutureRequirement(ContractModel):
    resource_type: ResourceType
    required_quantity: Quantity
    effective_at: AwareDatetime
    authorization_reference: Identifier
    source: Name


class ShelterDemandPlan(ContractModel):
    shelter_id: Identifier
    projection: OccupancyProjection | None = None
    future_requirements: list[AuthorizedFutureRequirement] = Field(
        default_factory=list, max_length=6
    )

    @model_validator(mode="after")
    def unique_requirements(self) -> Self:
        if len({item.resource_type for item in self.future_requirements}) != len(
            self.future_requirements
        ):
            raise ValueError("Duplicate future resource requirement")
        return self


def validate_plan(
    plan: ShelterDemandPlan, shelter: Shelter, hours: DemandHours, as_of: datetime | None
) -> None:
    from datetime import timedelta

    if hours == 0 and (plan.projection is not None or plan.future_requirements):
        raise ValueError("Future planning inputs require a 24/48-hour horizon")
    if plan.projection is not None:
        projection = plan.projection
        if projection.forecast_hours != hours:
            raise ValueError("Projection horizon mismatch")
        if (
            projection.current_occupancy is not None
            and projection.current_occupancy != shelter.people
        ):
            raise ValueError("Projection current occupancy differs from snapshot")
        if as_of is not None and projection.generated_at > as_of:
            raise ValueError("Projection cannot be generated after snapshot time")
        flows_supplied = (
            projection.expected_arrivals is not None or projection.expected_departures is not None
        )
        calculated = (
            shelter.people
            + (projection.expected_arrivals or 0)
            - (projection.expected_departures or 0)
        )
        if (
            calculated < 0
            or calculated > MAX_SAFE_INTEGER
            or shelter.people + (projection.expected_arrivals or 0) > MAX_SAFE_INTEGER
        ):
            raise ValueError("Invalid projected occupancy")
        if (
            flows_supplied
            and projection.projected_occupancy is not None
            and projection.projected_occupancy != calculated
        ):
            raise ValueError("Explicit occupancy disagrees with supplied arrivals/departures")
    if as_of is not None:
        end = as_of + timedelta(hours=hours)
        if any(not as_of <= item.effective_at <= end for item in plan.future_requirements):
            raise ValueError("Future requirement must take effect inside selected horizon")


class DemandRequestOptions(ContractModel):
    organization_id: Identifier
    confirmed_incoming: list[DemandIncoming] | None = Field(default=None, max_length=MAX_INCOMING)
    forecast_hours: DemandHours = 0
    as_of: AwareDatetime | None = None


class SingleDemandRequest(DemandRequestOptions):
    shelter: Shelter
    projection: OccupancyProjection | None = None
    future_requirements: list[AuthorizedFutureRequirement] = Field(
        default_factory=list, max_length=6
    )

    def plan(self) -> ShelterDemandPlan:
        return ShelterDemandPlan(
            shelter_id=self.shelter.id,
            projection=self.projection,
            future_requirements=self.future_requirements,
        )

    @model_validator(mode="after")
    def scoped(self) -> Self:
        RiskAssessmentInput(
            organization_id=self.organization_id,
            shelters=[self.shelter],
            confirmed_incoming=list(self.confirmed_incoming or []),
        )
        validate_plan(self.plan(), self.shelter, self.forecast_hours, self.as_of)
        return self


class ForecastDemandRequest(SingleDemandRequest):
    forecast_hours: Literal[24, 48] = 24


class BatchDemandRequest(DemandRequestOptions):
    shelters: list[Shelter] = Field(min_length=1, max_length=25)
    plans: list[ShelterDemandPlan] = Field(default_factory=list, max_length=25)

    @model_validator(mode="after")
    def scoped(self) -> Self:
        RiskAssessmentInput(
            organization_id=self.organization_id,
            shelters=self.shelters,
            confirmed_incoming=list(self.confirmed_incoming or []),
        )
        indexed = {s.id: s for s in self.shelters}
        if len({p.shelter_id for p in self.plans}) != len(self.plans):
            raise ValueError("Duplicate shelter plans")
        for plan in self.plans:
            if plan.shelter_id not in indexed:
                raise ValueError("Plan refers to an unknown shelter")
            validate_plan(plan, indexed[plan.shelter_id], self.forecast_hours, self.as_of)
        return self


class DemandQualityState(StrEnum):
    VERIFIED = "VERIFIED"
    BASELINE_SCENARIO = "BASELINE_SCENARIO"
    PROJECTED = "PROJECTED"
    PARTIAL = "PARTIAL"
    INSUFFICIENT_DATA = "INSUFFICIENT_DATA"


class DemandQuality(ContractModel):
    state: DemandQualityState
    issues: list[QualityIssue]
    assumptions: list[str]


class IncomingTiming(ContractModel):
    eligible_quantity: Quantity | None
    unknown_arrival_quantity: Quantity | None
    late_arrival_quantity: Quantity | None
    overdue_quantity: Quantity | None
    excluded_quantity: Quantity | None
    conservative: bool


class ResourceDemand(ContractModel):
    resource_type: ResourceType
    current_required: Quantity | None
    available_quantity: Quantity | None
    confirmed_incoming: Quantity | None
    physical_shortage: Quantity | None
    current_net_demand: Quantity | None
    surplus_quantity: Quantity | None
    projected_required: Quantity | None
    projected_available: Quantity | None
    projected_physical_shortage: Quantity | None
    eligible_incoming_quantity: Quantity | None
    projected_net_demand: Quantity | None
    additional_projected_demand: Quantity | None
    policy_suggested_required: Quantity | None = None
    requirement_projection_source: Literal[
        "CURRENT_SNAPSHOT",
        "AUTHORIZED_UPDATE",
        "PER_PERSON_POLICY",
        "VERIFIED_REQUIREMENTS_BASELINE",
        "MISSING",
    ]
    authorization_reference: Identifier | None = None
    authorization_source: Name | None = None
    requirement_effective_at: AwareDatetime | None = None
    incoming_timing: IncomingTiming
    classification: DemandClassification
    current_severity: ShortageSeverity
    projected_severity: ShortageSeverity
    per_person_policy: float | None
    weather_buffer_status: Literal["DISABLED", "APPLIED", "NOT_TRIGGERED", "UNAVAILABLE"] = (
        "DISABLED"
    )
    weather_buffer_quantity: Quantity | None = 0
    weather_buffer_provisional: bool = False
    weather_adjusted_required: Quantity | None = None
    weather_adjusted_net_demand: Quantity | None = None
    weather_triggers: list[str] = Field(default_factory=list)
    issues: list[str] = Field(default_factory=list)
    explanation: str = ""


class DemandEstimate(ContractModel):
    shelter_id: Identifier
    organization_id: Identifier
    shelter_status: Literal["ACTIVE", "INACTIVE"]
    current_occupancy: Quantity
    projected_occupancy: Quantity
    is_over_capacity: bool | None
    projection_source: Literal["CURRENT_SNAPSHOT", "BASELINE_SCENARIO", "EXPLICIT_INPUT"]
    projection: OccupancyProjection | None
    forecast_hours: DemandHours
    as_of: AwareDatetime
    horizon_end: AwareDatetime
    calculated_at: AwareDatetime
    data_source: Literal["BACKEND_SNAPSHOT"] = "BACKEND_SNAPSHOT"
    resources: list[ResourceDemand]
    classification: DemandClassification
    risk_context: RiskAssessment
    important_shortage_factors: list[str]
    data_quality: DemandQuality
    manual_review_required: bool
    advisory_only: Literal[True] = True
    algorithm_version: str


class DemandBatchData(ContractModel):
    results: list[DemandEstimate]
    estimated_count: int
    incomplete_count: int
    partial: bool


class ResourceDemandTotal(ContractModel):
    resource_type: ResourceType
    physical_shortage: Quantity | None
    current_net_demand: Quantity | None
    surplus_quantity: Quantity | None
    projected_net_demand: Quantity | None
    additional_projected_demand: Quantity | None
    known_current_net_demand_subtotal: Quantity | None
    known_projected_net_demand_subtotal: Quantity | None
    missing_current_shelters: list[Identifier]
    missing_projected_shelters: list[Identifier]
    issues: list[str]


class DemandSummaryData(ContractModel):
    results: list[DemandEstimate]
    totals: list[ResourceDemandTotal]
    forecast_hours: DemandHours
    manual_review_required: bool
