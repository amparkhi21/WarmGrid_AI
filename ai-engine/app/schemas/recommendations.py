"""Bounded future request contracts; these models implement no AI algorithms."""

from typing import Annotated, Self

from pydantic import Field, model_validator

from app.schemas.common import ContractModel, Identifier, Name, Quantity
from app.schemas.resources import (
    CollectionCentre,
    ConfirmedIncomingResource,
    ResourceInventory,
    ResourceType,
    Shelter,
    WeatherObservation,
)

MAX_SHELTERS = 1000
MAX_CENTRES = 1000
MAX_INVENTORY = 6000
MAX_INCOMING = 10000
MAX_WEATHER = 1000


class RiskAssessmentInput(ContractModel):
    organization_id: Identifier
    shelters: list[Shelter] = Field(min_length=1, max_length=MAX_SHELTERS)
    weather_observations: list[WeatherObservation] = Field(
        default_factory=list, max_length=MAX_WEATHER
    )
    confirmed_incoming: list[ConfirmedIncomingResource] = Field(
        default_factory=list, max_length=MAX_INCOMING
    )

    @model_validator(mode="after")
    def unique_scoped_shelters(self) -> Self:
        ids = {s.id for s in self.shelters}
        if len(ids) != len(self.shelters):
            raise ValueError("Duplicate shelter identifiers")
        if any(s.organization_id != self.organization_id for s in self.shelters):
            raise ValueError("Shelter organization mismatch")
        allocations = {item.allocation_id for item in self.confirmed_incoming}
        if len(allocations) != len(self.confirmed_incoming):
            raise ValueError("Duplicate incoming allocation")
        if any(
            item.organization_id != self.organization_id or item.shelter_id not in ids
            for item in self.confirmed_incoming
        ):
            raise ValueError("Incoming scope or shelter reference mismatch")
        return self


class AllocationRecommendationInput(RiskAssessmentInput):
    collection_centres: list[CollectionCentre] = Field(min_length=1, max_length=MAX_CENTRES)
    inventory: list[ResourceInventory] = Field(default_factory=list, max_length=MAX_INVENTORY)
    resource_types: list[ResourceType] = Field(
        default_factory=lambda: list(ResourceType), min_length=1, max_length=6
    )

    @model_validator(mode="after")
    def unique_scoped_stock(self) -> Self:
        centres = {c.id for c in self.collection_centres}
        if len(centres) != len(self.collection_centres):
            raise ValueError("Duplicate collection centre identifiers")
        if any(c.organization_id != self.organization_id for c in self.collection_centres):
            raise ValueError("Collection centre organization mismatch")
        if len({i.id for i in self.inventory}) != len(self.inventory):
            raise ValueError("Duplicate inventory identifiers")
        if len(set(self.resource_types)) != len(self.resource_types):
            raise ValueError("Duplicate resource selection")
        if any(
            i.organization_id != self.organization_id or i.collection_centre_id not in centres
            for i in self.inventory
        ):
            raise ValueError("Inventory scope or centre reference mismatch")
        if any(item.collection_centre_id not in centres for item in self.confirmed_incoming):
            raise ValueError("Incoming centre reference mismatch")
        # Validate supplied summaries against provenance; never add both together.
        for shelter in self.shelters:
            for requirement in shelter.requirements:
                if requirement.confirmed_incoming_quantity is not None:
                    supplied = sum(
                        item.quantity
                        for item in self.confirmed_incoming
                        if item.shelter_id == shelter.id
                        and item.resource_type == requirement.resource_type
                    )
                    if supplied != requirement.confirmed_incoming_quantity:
                        raise ValueError("Incoming summary differs from allocation provenance")
        return self


class SimulationScenario(ContractModel):
    name: Name
    temperature_delta_c: Annotated[float, Field(strict=True, ge=-30, le=30)] = 0.0
    demand_multiplier: Annotated[float, Field(strict=True, gt=0, le=10)] = 1.0
    additional_people: Quantity = 0


class SimulationInput(ContractModel):
    baseline: AllocationRecommendationInput
    scenario: SimulationScenario
