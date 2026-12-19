"""Typed scenario operations and bounded, backend-compatible planning contracts."""

from enum import StrEnum
from typing import Annotated, Literal, Self

from pydantic import AwareDatetime, Field, model_validator

from app.core.simulation_config import SimulationConfig
from app.schemas.allocation import AllocationResult, BatchAllocationRequest
from app.schemas.common import MAX_SAFE_INTEGER, ContractModel, Identifier, Name, Quantity
from app.schemas.resources import ResourceType, Shelter
from app.schemas.risk import RiskAssessment
from app.schemas.weather import WeatherData


class ScenarioType(StrEnum):
    TEMPERATURE_CHANGE = "TEMPERATURE_CHANGE"
    ADDITIONAL_DONATION = "ADDITIONAL_DONATION"
    INVENTORY_REDUCTION = "INVENTORY_REDUCTION"
    OCCUPANCY_CHANGE = "OCCUPANCY_CHANGE"
    REQUIREMENT_CHANGE = "REQUIREMENT_CHANGE"
    COLLECTION_CENTRE_UNAVAILABLE = "COLLECTION_CENTRE_UNAVAILABLE"
    DELIVERY_DELAY = "DELIVERY_DELAY"
    COMBINED_SCENARIO = "COMBINED_SCENARIO"


class TemperatureChange(ContractModel):
    type: Literal["TEMPERATURE_CHANGE"] = "TEMPERATURE_CHANGE"
    temperature_delta_celsius: Annotated[float, Field(strict=True, ge=-30, le=30)]
    shelter_ids: list[Identifier] | None = Field(default=None, min_length=1, max_length=25)

    @model_validator(mode="after")
    def unique_targets(self) -> Self:
        if self.shelter_ids is not None and len(set(self.shelter_ids)) != len(self.shelter_ids):
            raise ValueError("Duplicate temperature target")
        return self


class AdditionalDonation(ContractModel):
    type: Literal["ADDITIONAL_DONATION"] = "ADDITIONAL_DONATION"
    centre_id: Identifier
    resource_type: ResourceType
    quantity: Quantity


class InventoryReduction(ContractModel):
    type: Literal["INVENTORY_REDUCTION"] = "INVENTORY_REDUCTION"
    centre_id: Identifier
    resource_type: ResourceType
    quantity: Quantity


class OccupancyChange(ContractModel):
    type: Literal["OCCUPANCY_CHANGE"] = "OCCUPANCY_CHANGE"
    shelter_id: Identifier
    new_occupancy: Quantity | None = None
    occupancy_delta: (
        Annotated[int, Field(strict=True, ge=-MAX_SAFE_INTEGER, le=MAX_SAFE_INTEGER)] | None
    ) = None
    occupancy_change_percent: Annotated[float, Field(strict=True, ge=-100, le=500)] | None = None
    new_vulnerable_population: Quantity | None = None

    @model_validator(mode="after")
    def exactly_one_population_change(self) -> Self:
        if (
            sum(
                value is not None
                for value in (
                    self.new_occupancy,
                    self.occupancy_delta,
                    self.occupancy_change_percent,
                )
            )
            != 1
        ):
            raise ValueError("Specify exactly one occupancy value, delta or percentage")
        return self


class RequirementChange(ContractModel):
    type: Literal["REQUIREMENT_CHANGE"] = "REQUIREMENT_CHANGE"
    shelter_id: Identifier
    resource_type: ResourceType
    new_required_quantity: Quantity


class CentreUnavailable(ContractModel):
    type: Literal["COLLECTION_CENTRE_UNAVAILABLE"] = "COLLECTION_CENTRE_UNAVAILABLE"
    centre_id: Identifier


class DeliveryDelay(ContractModel):
    type: Literal["DELIVERY_DELAY"] = "DELIVERY_DELAY"
    allocation_id: Identifier
    new_expected_arrival_at: AwareDatetime


type Modification = Annotated[
    TemperatureChange
    | AdditionalDonation
    | InventoryReduction
    | OccupancyChange
    | RequirementChange
    | CentreUnavailable
    | DeliveryDelay,
    Field(discriminator="type"),
]


class ScenarioDefinition(ContractModel):
    id: Identifier
    name: Name
    type: ScenarioType
    modifications: list[Modification] = Field(min_length=1, max_length=20)

    @model_validator(mode="after")
    def consistent_type(self) -> Self:
        if self.id == "BASELINE":
            raise ValueError("BASELINE is a reserved scenario ID")
        if self.type == ScenarioType.COMBINED_SCENARIO:
            if len(self.modifications) < 2:
                raise ValueError("A combined scenario needs at least two modifications")
        elif len(self.modifications) != 1 or self.modifications[0].type != self.type:
            raise ValueError("Scenario type must match its single modification")
        return self


class ShelterWeatherSnapshot(ContractModel):
    shelter_id: Identifier
    weather: WeatherData | None


class SimulationBaselineInput(BatchAllocationRequest):
    demand_mode: Literal["PROJECTED"] = "PROJECTED"
    weather_mode: Literal["SNAPSHOT_ONLY", "FETCH_ONCE"] = "SNAPSHOT_ONLY"
    weather_snapshots: list[ShelterWeatherSnapshot] = Field(default_factory=list, max_length=25)

    @model_validator(mode="after")
    def unique_weather(self) -> Self:
        shelters = {shelter.id: shelter for shelter in self.shelters}
        identifiers = [item.shelter_id for item in self.weather_snapshots]
        if len(set(identifiers)) != len(identifiers):
            raise ValueError("Duplicate weather snapshot")
        supplied = {item.shelter_id for item in self.risk_snapshots}
        for item in self.weather_snapshots:
            if item.shelter_id not in shelters or item.shelter_id in supplied:
                raise ValueError("Unknown or ambiguously supplied weather target")
            weather, shelter = item.weather, shelters[item.shelter_id]
            if weather is not None and (
                weather.latitude != shelter.lat or weather.longitude != shelter.lng
            ):
                raise ValueError("Weather location differs from shelter location")
        for risk in self.risk_snapshots:
            shelter = shelters[risk.shelter_id]
            if risk.weather is not None and (
                risk.weather.latitude != shelter.lat or risk.weather.longitude != shelter.lng
            ):
                raise ValueError("Risk weather location differs from shelter location")
        return self

    def allocation_input(self) -> BatchAllocationRequest:
        return BatchAllocationRequest.model_validate(
            self.model_dump(exclude={"weather_mode", "weather_snapshots", "risk_snapshots"})
        )


class ComparisonObjective(StrEnum):
    MINIMIZE_UNMET_DEMAND = "MINIMIZE_UNMET_DEMAND"
    IMPROVE_CRITICAL_SHELTER_COVERAGE = "IMPROVE_CRITICAL_SHELTER_COVERAGE"
    IMPROVE_MINIMUM_SHELTER_COVERAGE = "IMPROVE_MINIMUM_SHELTER_COVERAGE"


class SimulationRunRequest(ContractModel):
    baseline: SimulationBaselineInput
    scenario: ScenarioDefinition


class SimulationCompareRequest(ContractModel):
    baseline: SimulationBaselineInput
    scenarios: list[ScenarioDefinition] = Field(min_length=1, max_length=5)
    objective: ComparisonObjective | None = None
    objective_resource: ResourceType | None = None

    @model_validator(mode="after")
    def unique_scenarios(self) -> Self:
        if len({scenario.id for scenario in self.scenarios}) != len(self.scenarios):
            raise ValueError("Duplicate scenario ID")
        if (self.objective is None) != (self.objective_resource is None):
            raise ValueError("Select both an objective and its resource, or neither")
        if (
            self.objective_resource is not None
            and self.objective_resource not in self.baseline.resource_types
        ):
            raise ValueError("Objective resource is not selected")
        return self


class ScenarioIssue(ContractModel):
    code: str
    message: str
    modification_index: int | None = None


class SimulationValidationData(ContractModel):
    valid: bool
    scenario_id: Identifier
    issues: list[ScenarioIssue]
    warnings: list[str]
    assumptions: list[str]
    algorithm_version: str
    simulation_only: Literal[True] = True
    allocation_pipeline_executed: Literal[False] = False


class InventoryAdjustment(ContractModel):
    inventory_id: Identifier
    initial_available: Quantity
    hypothetical_received: Quantity
    unavailable_quantity: Quantity
    simulated_available: Quantity
    source_received: Quantity
    simulated_accounted_received: Quantity


class SimulationResourceMetrics(ContractModel):
    resource_type: ResourceType
    total_available_inventory: Quantity | None
    eligible_available_inventory: Quantity
    verified_current_required: Quantity | None
    total_required_resources: Quantity | None
    physical_shortage: Quantity | None
    net_unmet_demand: Quantity | None
    recommended_allocation: Quantity
    remaining_unmet_demand: Quantity | None
    unused_inventory: Quantity
    eligible_unused_stock: Quantity
    resource_coverage_percentage: float | None
    inventory_utilization_percentage: float
    critical_shelter_count: int
    high_risk_shelter_count: int
    unscored_shelter_count: int
    maximum_shelter_risk_score: float | None
    shelters_with_unmet_demand: list[Identifier]
    shelters_requiring_manual_review: list[Identifier]
    fair_share_target_quantity: Quantity
    fair_share_allocated: Quantity
    fair_share_target_coverage_percentage: float
    minimum_shelter_coverage_percentage: float | None
    critical_shelter_coverage_percentage: float | None


class SimulationShelterMetrics(ContractModel):
    shelter_id: Identifier
    resource_type: ResourceType
    verified_current_occupancy: Quantity
    projected_occupancy: Quantity
    projected_vulnerable_population: Quantity | None
    verified_current_required: Quantity | None
    projected_required: Quantity | None
    physical_shortage: Quantity | None
    eligible_incoming: Quantity | None
    net_unmet_demand: Quantity | None
    recommended_allocation: Quantity
    remaining_net_demand: Quantity | None
    coverage_percentage: float | None
    fairness_target: Quantity
    fair_share_allocated: Quantity
    minimum_target_achieved: bool
    risk_score: float | None
    risk_classification: str | None
    manual_review_required: bool


class SimulationPoint(ContractModel):
    scenario_id: Identifier
    source_snapshot: BatchAllocationRequest
    planning_shelters: list[Shelter]
    weather_snapshots: list[ShelterWeatherSnapshot]
    current_state_risk_assessments: list[RiskAssessment]
    allocation: AllocationResult
    resource_metrics: list[SimulationResourceMetrics]
    shelter_metrics: list[SimulationShelterMetrics]
    inventory_adjustments: list[InventoryAdjustment]
    recalculated_shelter_ids: list[Identifier]
    reused_shelter_ids: list[Identifier]
    warnings: list[str]
    assumptions: list[str]
    manual_review_required: bool
    source_snapshot_stale_at_execution: bool
    weather_stale_at_execution_shelter_ids: list[Identifier]
    snapshot_version: str
    weather_snapshot_version: str
    derived_snapshot_version: str
    risk_basis: Literal["HYPOTHETICAL_BEFORE_ALLOCATION"] = "HYPOTHETICAL_BEFORE_ALLOCATION"
    simulation_only: Literal[True] = True
    planning_only: Literal[True] = True
    conservation_verified: Literal[True] = True


class MetricDelta(ContractModel):
    metric: str
    before: int | float | None
    after: int | float | None
    delta: int | float | None
    unit: Literal["UNITS", "PEOPLE", "SHELTERS", "PERCENTAGE_POINTS", "SCORE_POINTS"]


class ResourceDifference(ContractModel):
    resource_type: ResourceType
    metrics: list[MetricDelta]
    demand_changed: bool
    explanations: list[str]


class ShelterDifference(ContractModel):
    shelter_id: Identifier
    resource_type: ResourceType
    metrics: list[MetricDelta]
    changed: bool
    before_manual_review_required: bool
    after_manual_review_required: bool


class AllocationChange(ContractModel):
    shelter_id: Identifier
    collection_centre_id: Identifier
    resource_type: ResourceType
    before_quantity: Quantity
    after_quantity: Quantity
    delta_quantity: int


class ScenarioComparison(ContractModel):
    resource_metrics: list[ResourceDifference]
    shelter_metrics: list[ShelterDifference]
    allocation_changes: list[AllocationChange]
    explanations: list[str]
    trade_offs: list[str]
    assumptions: list[str]
    manual_review_required: bool


class ScenarioOutcome(ContractModel):
    definition: ScenarioDefinition
    status: Literal["COMPLETED", "PARTIAL", "INVALID"]
    result: SimulationPoint | None
    comparison: ScenarioComparison | None
    issues: list[ScenarioIssue]


class ObjectivePreference(ContractModel):
    objective: ComparisonObjective
    resource_type: ResourceType
    preferred_scenario_id: Identifier | None
    objective_value: float | int | None
    baseline_critical_shelter_ids: list[Identifier]
    assumptions: list[str]
    conditional_only: Literal[True] = True
    tie_breaking: Literal["SCENARIO_ID_ASCENDING"] = "SCENARIO_ID_ASCENDING"


class SimulationResponse(ContractModel):
    simulation_id: str
    baseline: SimulationPoint
    warnings: list[str]
    assumptions: list[str]
    snapshot_version: str
    weather_snapshot_version: str
    configuration_version: str
    algorithm_version: str
    generated_at: AwareDatetime
    simulation_only: Literal[True] = True
    planning_only: Literal[True] = True


class SimulationRunData(SimulationResponse):
    definition: ScenarioDefinition
    scenario: SimulationPoint
    comparison: ScenarioComparison


class SimulationCompareData(SimulationResponse):
    scenarios: list[ScenarioOutcome]
    preference: ObjectivePreference | None
    partial: bool


class SimulationPublicConfig(ContractModel):
    simulation: SimulationConfig
    supported_scenario_types: list[ScenarioType]
    comparison_objectives: list[ComparisonObjective]
    configuration_version: str
    risk_algorithm_version: str
    demand_algorithm_version: str
    allocation_algorithm_version: str
    configured_per_person_resources: list[ResourceType]
    configured_weather_buffer_resources: list[ResourceType]
    simulation_only: Literal[True] = True
