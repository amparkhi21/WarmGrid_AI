"""Delivery work projections omit personal volunteer identity and keep backend names."""

from enum import StrEnum
from typing import Annotated, Literal, Self

from pydantic import (
    AliasChoices,
    AwareDatetime,
    Field,
    StrictBool,
    StringConstraints,
    model_validator,
)

from app.core.reallocation_config import ReallocationConfig
from app.schemas.allocation import PriorityBreakdown
from app.schemas.common import (
    ContractModel,
    Identifier,
    Latitude,
    Longitude,
    Name,
    PositiveQuantity,
    Quantity,
)
from app.schemas.demand import DemandIncoming
from app.schemas.resources import CollectionCentre, ResourceInventory, ResourceType, Shelter
from app.schemas.risk import RiskAssessment
from app.schemas.simulation import ShelterWeatherSnapshot

type DeliveryState = Literal[
    "PENDING",
    "CLAIMED",
    "PICKED_UP",
    "IN_TRANSIT",
    "DELIVERED",
    "CANCELLED",
    "FAILED",
    "RETURNED",
    "Pending",
    "In transit",
    "Delivered",
]


class DeliveryLocation(ContractModel):
    id: Identifier | None = None
    name: Name | None = None
    lat: Latitude | None = None
    lng: Longitude | None = None

    @model_validator(mode="after")
    def paired_coordinates(self) -> Self:
        if (self.lat is None) != (self.lng is None):
            raise ValueError("Coordinates must be a complete pair or explicitly absent")
        return self


class DeliveryCoordinates(ContractModel):
    lat: Latitude
    lng: Longitude
    observed_at: AwareDatetime
    accuracy_meters: Annotated[float, Field(strict=True, gt=0, le=100_000)] | None = None


class ApproximateReference(ContractModel):
    lat: Latitude
    lng: Longitude
    label: Name


class DeliverySnapshot(ContractModel):
    @model_validator(mode="before")
    @classmethod
    def compatible_aliases(cls, value: object) -> object:
        if isinstance(value, dict):
            copied = dict(value)
            for canonical, alias in (("deliveryId", "id"), ("centreId", "collectionCentreId")):
                if canonical in copied and alias in copied:
                    if copied[canonical] != copied[alias]:
                        raise ValueError("Conflicting delivery aliases")
                    copied.pop(alias)
            return copied
        return value

    delivery_id: Identifier = Field(
        validation_alias=AliasChoices("deliveryId", "id", "delivery_id")
    )
    allocation_id: Identifier
    organization_id: Identifier
    centre_id: Identifier = Field(
        validation_alias=AliasChoices("centreId", "collectionCentreId", "centre_id")
    )
    shelter_id: Identifier
    resource_type: ResourceType
    quantity: PositiveQuantity
    status: DeliveryState
    version: PositiveQuantity
    allocation_version: PositiveQuantity | None = None
    destination_revision: PositiveQuantity | None = None
    requirement_version: PositiveQuantity | None = None
    original_required_quantity: Quantity | None = None
    pickup_location: DeliveryLocation | None = None
    current_destination: DeliveryLocation | None = None
    current_coordinates: DeliveryCoordinates | None = None
    approximate_reference_location: ApproximateReference | None = None
    has_assigned_volunteer: StrictBool | None = None
    custody_status: Literal["AT_CENTRE", "WITH_VOLUNTEER", "DELIVERED", "RETURNED"] | None = None
    deleted_at: AwareDatetime | None = None
    is_demo: StrictBool = False

    def canonical_status(self) -> str:
        if self.status == "Pending":
            return "CLAIMED" if self.has_assigned_volunteer else "PENDING"
        return {"In transit": "IN_TRANSIT", "Delivered": "DELIVERED"}.get(self.status, self.status)


class DeliveryAllocation(ContractModel):
    id: Identifier
    organization_id: Identifier
    collection_centre_id: Identifier = Field(
        validation_alias=AliasChoices("collectionCentreId", "centreId", "collection_centre_id")
    )
    shelter_id: Identifier
    inventory_id: Identifier
    resource_type: ResourceType
    quantity: PositiveQuantity
    status: Literal[
        "PROPOSED", "APPROVED", "REJECTED", "RESERVED", "IN_TRANSIT", "DELIVERED", "CANCELLED"
    ]
    version: PositiveQuantity
    requirement_version: PositiveQuantity | None = None
    inventory_version: Quantity | None = None
    delivery_id: Identifier | None = None
    deleted_at: AwareDatetime | None = None

    @model_validator(mode="after")
    def inventory_identity(self) -> Self:
        if self.inventory_id != f"{self.collection_centre_id}_{self.resource_type.value}":
            raise ValueError("Allocation inventory identity mismatch")
        return self


class DeliveryVersionObservation(ContractModel):
    delivery_id: Identifier
    version: PositiveQuantity
    allocation_version: PositiveQuantity
    destination_revision: PositiveQuantity
    observed_at: AwareDatetime


class ReallocationSnapshot(ContractModel):
    organization_id: Identifier
    snapshot_generated_at: AwareDatetime
    shelters: list[Shelter] = Field(min_length=1, max_length=25)
    collection_centres: list[CollectionCentre] = Field(min_length=1, max_length=50)
    inventory: list[ResourceInventory] = Field(default_factory=list, max_length=300)
    allocations: list[DeliveryAllocation] = Field(default_factory=list, max_length=10_000)
    deliveries: list[DeliverySnapshot] = Field(min_length=1, max_length=10_000)
    commitment_snapshot_complete: StrictBool = False
    candidate_shelter_ids: list[Identifier] | None = Field(
        default=None, min_length=1, max_length=25
    )
    weather_snapshots: list[ShelterWeatherSnapshot] = Field(default_factory=list, max_length=25)
    risk_snapshots: list[RiskAssessment] = Field(default_factory=list, max_length=25)
    weather_mode: Literal["SNAPSHOT_ONLY", "FETCH_ONCE"] = "SNAPSHOT_ONLY"
    forecast_hours: Literal[24, 48] = 24
    demonstration_only: StrictBool = False
    latest_delivery_versions: list[DeliveryVersionObservation] = Field(
        default_factory=list, max_length=25
    )
    confirmed_incoming: list[DemandIncoming] | None = Field(default=None, max_length=10_000)

    @model_validator(mode="after")
    def validate_snapshot(self) -> Self:
        for values, field in (
            (self.shelters, "id"),
            (self.collection_centres, "id"),
            (self.inventory, "id"),
            (self.allocations, "id"),
            (self.deliveries, "delivery_id"),
            (self.latest_delivery_versions, "delivery_id"),
            (self.weather_snapshots, "shelter_id"),
            (self.risk_snapshots, "shelter_id"),
        ):
            if len({getattr(value, field) for value in values}) != len(values):
                raise ValueError("Duplicate snapshot identity")
        if self.candidate_shelter_ids is not None and len(set(self.candidate_shelter_ids)) != len(
            self.candidate_shelter_ids
        ):
            raise ValueError("Duplicate candidate reference")
        # Foreign candidate shelters are explicitly excluded, never evaluated/ranked.
        for values in (self.collection_centres, self.inventory, self.allocations, self.deliveries):
            if any(v.organization_id != self.organization_id for v in values):
                raise ValueError("Delivery work organization mismatch")
        centres = {c.id for c in self.collection_centres}
        if any(b.collection_centre_id not in centres for b in self.inventory):
            raise ValueError("Unknown inventory centre")
        shelters = {s.id: s for s in self.shelters}
        risk_ids = {r.shelter_id for r in self.risk_snapshots}
        if any(
            r.organization_id != self.organization_id or r.shelter_id not in shelters
            for r in self.risk_snapshots
        ):
            raise ValueError("Risk scope mismatch")
        for entry in self.weather_snapshots:
            if entry.shelter_id not in shelters or entry.shelter_id in risk_ids:
                raise ValueError("Unknown or ambiguously supplied weather")
            shelter = shelters[entry.shelter_id]
            if entry.weather and (
                entry.weather.latitude != shelter.lat or entry.weather.longitude != shelter.lng
            ):
                raise ValueError("Weather location mismatch")
        delivery_ids = {d.delivery_id for d in self.deliveries}
        if any(v.delivery_id not in delivery_ids for v in self.latest_delivery_versions):
            raise ValueError("Unknown version observation delivery")
        if self.confirmed_incoming is not None:
            if len({r.allocation_id for r in self.confirmed_incoming}) != len(
                self.confirmed_incoming
            ):
                raise ValueError("Duplicate incoming commitment")
            if any(r.organization_id != self.organization_id for r in self.confirmed_incoming):
                raise ValueError("Incoming organization mismatch")
        return self


class ReallocationRequest(ContractModel):
    snapshot: ReallocationSnapshot
    delivery_id: Identifier


class ReallocationBatchRequest(ContractModel):
    snapshot: ReallocationSnapshot
    delivery_ids: list[Identifier] = Field(min_length=1, max_length=25)

    @model_validator(mode="after")
    def unique_deliveries(self) -> Self:
        if len(set(self.delivery_ids)) != len(self.delivery_ids):
            raise ValueError("Duplicate reviewed delivery")
        return self


class BackendReassignmentPayload(ContractModel):
    version: PositiveQuantity
    destination_revision: PositiveQuantity
    allocation_version: PositiveQuantity
    shelter_id: Identifier
    requirement_version: PositiveQuantity
    reason: Annotated[
        str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=1000)
    ]


class ProposedReallocationRequest(ReallocationRequest):
    proposed_reassignment: BackendReassignmentPayload


class RecommendationStatus(StrEnum):
    KEEP_CURRENT_DESTINATION = "KEEP_CURRENT_DESTINATION"
    RECONFIRM_CURRENT_DESTINATION = "RECONFIRM_CURRENT_DESTINATION"
    REASSIGNMENT_RECOMMENDED = "REASSIGNMENT_RECOMMENDED"
    MANUAL_REVIEW_REQUIRED = "MANUAL_REVIEW_REQUIRED"
    NO_ELIGIBLE_DESTINATION = "NO_ELIGIBLE_DESTINATION"
    INSUFFICIENT_DATA = "INSUFFICIENT_DATA"


class DistanceOrigin(ContractModel):
    kind: Literal[
        "FRESH_DELIVERY_COORDINATES",
        "COLLECTION_CENTRE_BEFORE_PICKUP",
        "APPROXIMATE_REFERENCE",
        "UNAVAILABLE",
    ]
    lat: Latitude | None
    lng: Longitude | None
    label: str
    uncertain: bool
    coordinate_age_seconds: float | None = None
    warnings: list[str]
    method: Literal["HAVERSINE_GREAT_CIRCLE"] = "HAVERSINE_GREAT_CIRCLE"


class OriginalRequirementReview(ContractModel):
    original_required_quantity: Quantity | None
    updated_required_quantity: Quantity | None
    available_shelter_resources: Quantity | None
    incoming_including_reviewed: Quantity | None
    incoming_excluding_reviewed: Quantity | None
    net_demand_excluding_reviewed: Quantity | None
    needed_portion_of_bundle: Quantity | None
    recorded_requirement_version: PositiveQuantity | None
    current_requirement_version: PositiveQuantity | None
    requirement_changed: bool | None


class ReallocationCandidate(ContractModel):
    shelter_id: Identifier
    eligibility: Literal["ELIGIBLE", "INELIGIBLE", "MANUAL_REVIEW"]
    reasons: list[str]
    verified_requirement: Quantity | None = None
    available_shelter_resources: Quantity | None = None
    confirmed_incoming_excluding_reviewed: Quantity | None = None
    net_demand_excluding_reviewed: Quantity | None = None
    remaining_demand_after_bundle: Quantity | None = None
    requirement_version: PositiveQuantity | None = None
    risk_score: float | None = None
    risk_classification: str | None = None
    distance_km: float | None = None
    distance_uncertain: bool = True
    priority_score: float | None = None
    priority_breakdown: PriorityBreakdown | None = None
    manual_review_required: bool = True
    can_accept_whole_bundle: bool = False


class Commitment(ContractModel):
    allocation_id: Identifier
    shelter_id: Identifier
    resource_type: ResourceType
    quantity: PositiveQuantity


class CommitmentShelterMetrics(ContractModel):
    shelter_id: Identifier
    resource_type: ResourceType
    physical_shortage: Quantity | None
    confirmed_incoming: Quantity | None
    net_unmet_demand: Quantity | None
    risk_score: float | None
    risk_classification: str | None


class ReassignmentSimulation(ContractModel):
    simulation_only: Literal[True] = True
    before_shelter_id: Identifier
    after_shelter_id: Identifier
    quantity: PositiveQuantity
    resource_type: ResourceType
    before: list[CommitmentShelterMetrics]
    after: list[CommitmentShelterMetrics]
    source_commitment_released: Quantity
    target_commitment_added: Quantity
    inventory_fingerprint_before: str
    inventory_fingerprint_after: str
    inventory_unchanged: Literal[True] = True
    pickup_location: DeliveryLocation | None
    pickup_unchanged: Literal[True] = True
    custody_status: str | None
    custody_unchanged: Literal[True] = True
    delivery_status_before: str
    delivery_status_after: str
    commitment_quantity_conserved: Literal[True] = True
    risk_basis: Literal["HYPOTHETICAL_COMMITMENT_ADJUSTED_NOT_PHYSICAL_RECEIPT"] = (
        "HYPOTHETICAL_COMMITMENT_ADJUSTED_NOT_PHYSICAL_RECEIPT"
    )
    original_unmet_demand_increase: Quantity | None
    warnings: list[str]


class ReallocationMetadata(ContractModel):
    organization_id: Identifier
    snapshot_generated_at: AwareDatetime
    snapshot_age_seconds: float
    snapshot_version: str
    weather_snapshot_version: str
    configuration_version: str
    demonstration_only: bool
    planning_only: bool
    commitment_snapshot_complete: bool


class ReallocationRecommendation(ContractModel):
    delivery_id: Identifier
    allocation_id: Identifier | None
    current_shelter_id: Identifier | None
    recommended_shelter_id: Identifier | None
    recommendation_status: RecommendationStatus
    resource_type: ResourceType | None
    quantity: Quantity | None
    delivery_version: PositiveQuantity | None
    allocation_version: PositiveQuantity | None
    destination_revision: PositiveQuantity | None
    original_requirement: OriginalRequirementReview | None
    ranked_alternatives: list[ReallocationCandidate]
    excluded_candidates: list[ReallocationCandidate]
    manual_review_candidates: list[ReallocationCandidate]
    distance_origin: DistanceOrigin | None
    priority_breakdown: PriorityBreakdown | None
    proposed_reassignment: BackendReassignmentPayload | None
    simulation: ReassignmentSimulation | None
    explanation: str
    reasons: list[str]
    warnings: list[str]
    trade_offs: list[str]
    manual_review_required: Literal[True] = True
    requires_admin_approval: Literal[True] = True
    recommendation_only: Literal[True] = True
    grants_execution_permission: Literal[False] = False
    planning_only: bool
    algorithm_version: str
    generated_at: AwareDatetime
    snapshot_metadata: ReallocationMetadata


class ReallocationBatchData(ContractModel):
    recommendations: list[ReallocationRecommendation]
    processing_order: list[Identifier]
    simulated_commitments: list[Commitment]
    commitment_conservation_verified: Literal[True] = True
    inventory_unchanged: Literal[True] = True
    recommendation_only: Literal[True] = True
    requires_admin_approval: Literal[True] = True
    grants_execution_permission: Literal[False] = False
    warnings: list[str]
    snapshot_metadata: ReallocationMetadata
    algorithm_version: str
    generated_at: AwareDatetime


class ReallocationValidationData(ContractModel):
    delivery_id: Identifier
    proposed_shelter_id: Identifier
    valid: bool
    reasons: list[str]
    warnings: list[str]
    original_requirement: OriginalRequirementReview | None
    target: ReallocationCandidate | None
    simulation: ReassignmentSimulation | None = None
    manual_review_required: Literal[True] = True
    requires_admin_approval: Literal[True] = True
    recommendation_only: Literal[True] = True
    grants_execution_permission: Literal[False] = False
    validates_supplied_snapshot_only: Literal[True] = True
    snapshot_metadata: ReallocationMetadata
    algorithm_version: str
    generated_at: AwareDatetime


class ReallocationPublicConfig(ContractModel):
    config: ReallocationConfig
    eligible_delivery_states: list[str]
    excluded_delivery_states: list[str]
    backend_payload_fields: list[str]
    backend_reference_commit: str
    algorithm_version: str
    recommendation_only: Literal[True] = True
    grants_execution_permission: Literal[False] = False
