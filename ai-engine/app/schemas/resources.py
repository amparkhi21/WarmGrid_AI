"""Read-only backend snapshots, not persistence or mutation commands."""

from datetime import datetime
from enum import StrEnum
from typing import Annotated, Literal, Self

from pydantic import AwareDatetime, Field, StrictBool, model_validator

from app.schemas.common import (
    ContractModel,
    Identifier,
    Latitude,
    Longitude,
    Name,
    PositiveQuantity,
    Quantity,
)


class ResourceType(StrEnum):
    BLANKET = "BLANKET"
    JACKET = "JACKET"
    SWEATER = "SWEATER"
    GLOVES = "GLOVES"
    SOCKS = "SOCKS"
    OTHER = "OTHER"


class RiskLevel(StrEnum):
    CRITICAL = "Critical"
    HIGH = "High"
    MODERATE = "Moderate"
    LOW = "Low"


class SnapshotEntity(ContractModel):
    id: Identifier
    organization_id: Identifier
    version: PositiveQuantity | None = None
    created_at: AwareDatetime | None = None
    updated_at: AwareDatetime | None = None
    is_demo: StrictBool | None = None

    @model_validator(mode="after")
    def ordered_timestamps(self) -> Self:
        if self.created_at and self.updated_at and self.updated_at < self.created_at:
            raise ValueError("Updated timestamp precedes creation")
        return self


class ResourceRequirement(ContractModel):
    resource_type: ResourceType
    required_quantity: Quantity
    available_quantity: Quantity
    confirmed_incoming_quantity: Quantity | None = None
    physical_shortage: Quantity | None = None
    net_unmet_demand: Quantity | None = None


class Shelter(SnapshotEntity):
    name: Name
    area: Name
    lat: Latitude
    lng: Longitude
    people: Quantity
    needed: Quantity
    received: Quantity
    temp: Annotated[float, Field(strict=True, ge=-100, le=70, allow_inf_nan=False)]
    risk: RiskLevel
    status: Literal["ACTIVE", "INACTIVE"] = "ACTIVE"
    address: Annotated[str, Field(max_length=500)] | None = None
    city: Annotated[str, Field(max_length=100)] | None = None
    state: Annotated[str, Field(max_length=100)] | None = None
    max_capacity: PositiveQuantity | None = None
    current_occupancy: Quantity | None = None
    vulnerable_population: Quantity | None = None
    over_capacity: StrictBool | None = None
    assigned_manager_id: Identifier | None = None
    requirement_version: PositiveQuantity | None = None
    requirements: list[ResourceRequirement] = Field(default_factory=list, max_length=6)

    @model_validator(mode="after")
    def consistent_population_and_resources(self) -> Self:
        if self.current_occupancy is not None and self.current_occupancy != self.people:
            raise ValueError("Occupancy alias mismatch")
        occupancy = self.current_occupancy if self.current_occupancy is not None else self.people
        if self.vulnerable_population is not None and self.vulnerable_population > occupancy:
            raise ValueError("Vulnerable population exceeds occupancy")
        # Emergency overcrowding is valid in the existing backend.
        if len({item.resource_type for item in self.requirements}) != len(self.requirements):
            raise ValueError("Duplicate resource requirements")
        for item in self.requirements:
            if item.resource_type == ResourceType.BLANKET and (
                item.required_quantity != self.needed or item.available_quantity != self.received
            ):
                raise ValueError("Blanket aliases mismatch")
        return self


class InventoryTotals(ContractModel):
    available_quantity: Quantity
    reserved_quantity: Quantity
    in_transit_quantity: Quantity
    distributed_quantity: Quantity
    received_quantity: Quantity

    @model_validator(mode="after")
    def conserve_stock(self) -> Self:
        accounted = (
            self.available_quantity
            + self.reserved_quantity
            + self.in_transit_quantity
            + self.distributed_quantity
        )
        if self.received_quantity != accounted:
            raise ValueError("Inventory quantities must balance")
        return self


class CollectionCentre(SnapshotEntity):
    name: Name
    area: Name
    lat: Latitude
    lng: Longitude
    status: Literal["ACTIVE", "INACTIVE"] = "ACTIVE"
    address: Annotated[str, Field(max_length=500)] | None = None
    city: Annotated[str, Field(max_length=100)] | None = None
    state: Annotated[str, Field(max_length=100)] | None = None
    inventory_summary: InventoryTotals | None = None


class ResourceInventory(SnapshotEntity, InventoryTotals):
    collection_centre_id: Identifier
    resource_type: ResourceType
    status: Literal["ACTIVE", "FROZEN"] = "ACTIVE"
    total_received_quantity: Quantity | None = None
    last_updated_at: AwareDatetime | None = None
    low_stock_threshold: Quantity | None = None
    low_stock: StrictBool | None = None
    availability: Literal["AVAILABLE", "OUT_OF_STOCK"] | None = None

    @model_validator(mode="after")
    def inventory_identity(self) -> Self:
        if self.id != f"{self.collection_centre_id}_{self.resource_type.value}":
            raise ValueError("Inventory identifier must be centre_resource")
        if (
            self.total_received_quantity is not None
            and self.total_received_quantity != self.received_quantity
        ):
            raise ValueError("Received quantity alias mismatch")
        return self


class ConfirmedIncomingResource(ContractModel):
    allocation_id: Identifier
    organization_id: Identifier
    shelter_id: Identifier
    collection_centre_id: Identifier
    resource_type: ResourceType
    quantity: PositiveQuantity
    status: Literal["APPROVED", "RESERVED", "IN_TRANSIT"]
    delivery_id: Identifier | None = None
    destination_revision: PositiveQuantity | None = None


class WeatherObservation(ContractModel):
    lat: Latitude
    lng: Longitude
    observed_at: AwareDatetime
    source: Name
    temperature_c: Annotated[float, Field(strict=True, ge=-100, le=70, allow_inf_nan=False)]
    wind_speed_kph: Annotated[float, Field(strict=True, ge=0, le=500)] | None = None
    humidity_percent: Annotated[float, Field(strict=True, ge=0, le=100)] | None = None
    precipitation_mm: Annotated[float, Field(strict=True, ge=0, le=2000)] | None = None


# Exported alias for consumers using datetime annotations without provider coupling.
ObservationTime = datetime
