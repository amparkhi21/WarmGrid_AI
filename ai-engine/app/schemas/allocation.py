"""Bounded allocation wrappers reuse existing tenant, stock, risk and demand contracts."""

from typing import Annotated, Literal, Self

from pydantic import AwareDatetime, Field, model_validator

from app.schemas.common import (
    MAX_SAFE_INTEGER,
    ContractModel,
    Identifier,
    PositiveQuantity,
    Quantity,
)
from app.schemas.demand import DemandEstimate, DemandIncoming, ShelterDemandPlan, validate_plan
from app.schemas.recommendations import RiskAssessmentInput
from app.schemas.resources import CollectionCentre, ResourceInventory, ResourceType, Shelter
from app.schemas.risk import RiskAssessment


class AllocationRequest(ContractModel):
    organization_id: Identifier
    snapshot_generated_at: AwareDatetime
    shelters: list[Shelter] = Field(min_length=1, max_length=25)
    collection_centres: list[CollectionCentre] = Field(min_length=1, max_length=50)
    inventory: list[ResourceInventory] = Field(default_factory=list, max_length=300)
    confirmed_incoming: list[DemandIncoming] | None = Field(default=None, max_length=10000)
    risk_snapshots: list[RiskAssessment] = Field(default_factory=list, max_length=25)
    demand_mode: Literal["CURRENT", "PROJECTED"] = "CURRENT"
    forecast_hours: Literal[24, 48] = 24
    plans: list[ShelterDemandPlan] = Field(default_factory=list, max_length=25)

    @model_validator(mode="after")
    def scoped(self) -> Self:
        RiskAssessmentInput(
            organization_id=self.organization_id,
            shelters=self.shelters,
            confirmed_incoming=list(self.confirmed_incoming or []),
        )
        centres = {item.id: item for item in self.collection_centres}
        shelters = {item.id: item for item in self.shelters}
        if len(centres) != len(self.collection_centres):
            raise ValueError("Duplicate centre ID")
        if any(item.organization_id != self.organization_id for item in self.collection_centres):
            raise ValueError("Centre organization mismatch")
        if len({item.id for item in self.inventory}) != len(self.inventory) or len(
            {(i.collection_centre_id, i.resource_type) for i in self.inventory}
        ) != len(self.inventory):
            raise ValueError("Duplicate inventory bucket")
        if any(
            item.organization_id != self.organization_id or item.collection_centre_id not in centres
            for item in self.inventory
        ):
            raise ValueError("Inventory scope or centre reference mismatch")
        if any(item.collection_centre_id not in centres for item in self.confirmed_incoming or []):
            raise ValueError("Incoming centre reference mismatch")
        if len({item.shelter_id for item in self.risk_snapshots}) != len(self.risk_snapshots):
            raise ValueError("Duplicate risk snapshot")
        if any(
            item.organization_id != self.organization_id or item.shelter_id not in shelters
            for item in self.risk_snapshots
        ):
            raise ValueError("Risk snapshot scope mismatch")
        if len({item.shelter_id for item in self.plans}) != len(self.plans):
            raise ValueError("Duplicate shelter plan")
        for plan in self.plans:
            if plan.shelter_id not in shelters:
                raise ValueError("Unknown planning shelter")
            validate_plan(
                plan,
                shelters[plan.shelter_id],
                self.forecast_hours if self.demand_mode == "PROJECTED" else 0,
                self.snapshot_generated_at,
            )
        for resource in ResourceType:
            if (
                sum(
                    item.available_quantity
                    for item in self.inventory
                    if item.resource_type == resource
                )
                > MAX_SAFE_INTEGER
            ):
                raise ValueError("Aggregate available stock exceeds safe integer range")
            if (
                sum(
                    next(
                        (
                            r.required_quantity
                            for r in s.requirements
                            if r.resource_type == resource
                        ),
                        s.needed if resource == ResourceType.BLANKET else 0,
                    )
                    for s in self.shelters
                )
                > MAX_SAFE_INTEGER
            ):
                raise ValueError("Aggregate requirements exceed safe integer range")
        return self

    def selected_resources(self) -> tuple[ResourceType, ...]:
        raise NotImplementedError


class SingleAllocationRequest(AllocationRequest):
    resource_type: ResourceType

    def selected_resources(self) -> tuple[ResourceType, ...]:
        return (self.resource_type,)


class BatchAllocationRequest(AllocationRequest):
    resource_types: list[ResourceType] = Field(
        default_factory=lambda: list(ResourceType), min_length=1, max_length=6
    )

    @model_validator(mode="after")
    def unique_resources(self) -> Self:
        if len(set(self.resource_types)) != len(self.resource_types):
            raise ValueError("Duplicate resource selection")
        return self

    def selected_resources(self) -> tuple[ResourceType, ...]:
        return tuple(resource for resource in ResourceType if resource in self.resource_types)


class ProposedAllocation(ContractModel):
    shelter_id: Identifier
    collection_centre_id: Identifier
    resource_type: ResourceType
    quantity: Annotated[int, Field(strict=True, ge=1, le=1_000_000)]
    requirement_version: PositiveQuantity
    inventory_version: PositiveQuantity


class ValidateAllocationRequest(BatchAllocationRequest):
    proposed_allocations: list[ProposedAllocation] = Field(min_length=1, max_length=1500)


class PriorityBreakdown(ContractModel):
    risk_score: float
    remaining_demand_score: float
    proximity_score: float
    risk_weight: float
    demand_weight: float
    proximity_weight: float
    risk_contribution: float
    demand_contribution: float
    proximity_contribution: float
    priority_score: float


class AllocationStep(ContractModel):
    sequence: int
    phase: Literal["FAIR_SHARE", "GREEDY_PRIORITY"]
    quantity: PositiveQuantity
    priority: PriorityBreakdown
    remaining_source_inventory: Quantity
    remaining_shelter_demand: Quantity


class AllocationRecommendation(ContractModel):
    shelter_id: Identifier
    collection_centre_id: Identifier
    inventory_id: Identifier
    resource_type: ResourceType
    quantity: PositiveQuantity
    risk_score: float
    risk_classification: str
    verified_net_demand: Quantity | None
    initial_plan_demand: Quantity
    available_source_stock: Quantity
    distance_km: float
    distance_method: Literal["HAVERSINE_GREAT_CIRCLE"] = "HAVERSINE_GREAT_CIRCLE"
    priority_score: float
    priority: PriorityBreakdown
    fair_share_contribution: Quantity
    priority_allocation_contribution: Quantity
    remaining_source_inventory: Quantity
    remaining_shelter_demand: Quantity
    inventory_version: PositiveQuantity
    requirement_version: PositiveQuantity
    recommendation_source: Literal["AI"] = "AI"
    planning_only: bool
    requires_backend_revalidation: Literal[True] = True
    requires_ngo_approval: Literal[True] = True
    backend_proposal_part_count: PositiveQuantity
    steps: list[AllocationStep]
    explanation: str
    algorithm_version: str


class DemandBalance(ContractModel):
    shelter_id: Identifier
    resource_type: ResourceType
    initial_net_demand: Quantity | None
    recommended_allocation: Quantity
    remaining_net_demand: Quantity | None
    eligible: bool
    exclusion_reasons: list[str]
    fairness_target: Quantity
    fair_share_allocated: Quantity
    minimum_target_achieved: bool


class InventoryBalance(ContractModel):
    inventory_id: Identifier
    collection_centre_id: Identifier
    resource_type: ResourceType
    inventory_version: PositiveQuantity | None
    initial_available: Quantity
    recommended_allocation: Quantity
    remaining_available: Quantity
    eligible: bool
    exclusion_reasons: list[str]


class ManualReview(ContractModel):
    entity_type: Literal["SHELTER", "INVENTORY", "SNAPSHOT"]
    entity_id: str
    resource_type: ResourceType | None = None
    reasons: list[str]


class ResourceAllocationSummary(ContractModel):
    resource_type: ResourceType
    demand_basis: Literal["CURRENT_VERIFIED", "PROJECTED_PLANNING"]
    total_plan_demand: Quantity | None
    total_available_supply: Quantity | None
    known_supply_subtotal: Quantity
    eligible_supply: Quantity
    missing_inventory_buckets: list[str]
    total_verified_net_demand: Quantity | None
    known_net_demand_subtotal: Quantity | None
    eligible_net_demand: Quantity
    total_recommended_allocation: Quantity
    remaining_inventory: Quantity
    remaining_unmet_demand: Quantity | None
    demand_coverage_percentage: float | None
    inventory_utilization_percentage: float
    shelters_with_unmet_demand: list[Identifier]
    critical_shelters_supported: list[Identifier]
    fairness_target_quantity: Quantity
    fair_share_allocated: Quantity
    minimum_targets_achieved: int
    minimum_targets_not_achieved: list[Identifier]
    manual_review_shelters: list[Identifier]


class AllocationSnapshotMetadata(ContractModel):
    organization_id: Identifier
    snapshot_generated_at: AwareDatetime
    snapshot_age_seconds: float
    demand_mode: Literal["CURRENT", "PROJECTED"]
    contains_demo_data: bool
    source: Literal["CALLER_SUPPLIED_SNAPSHOT"] = "CALLER_SUPPLIED_SNAPSHOT"


class AllocationResult(ContractModel):
    recommendations: list[AllocationRecommendation]
    resource_summaries: list[ResourceAllocationSummary]
    unfulfilled_demand: list[DemandBalance]
    unused_inventory: list[InventoryBalance]
    manual_review: list[ManualReview]
    warnings: list[str]
    algorithm_version: str
    generated_at: AwareDatetime
    snapshot_metadata: AllocationSnapshotMetadata
    planning_only: bool
    advisory_only: Literal[True] = True
    allocation_steps: int
    heap_pops: int
    stale_heap_entries_skipped: int
    demand_context: list[DemandEstimate]


class ProposalViolation(ContractModel):
    code: str
    message: str
    shelter_id: str | None = None
    collection_centre_id: str | None = None
    resource_type: ResourceType | None = None


class AllocationValidationResult(ContractModel):
    valid: bool
    violations: list[ProposalViolation]
    warnings: list[str]
    snapshot_metadata: AllocationSnapshotMetadata
    checks_supplied_snapshot_only: Literal[True] = True
    requires_backend_revalidation: Literal[True] = True
    requires_ngo_approval: Literal[True] = True
