import copy
import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.schemas.common import MAX_SAFE_INTEGER
from app.schemas.recommendations import (
    AllocationRecommendationInput,
    RiskAssessmentInput,
    SimulationInput,
)
from app.schemas.resources import (
    CollectionCentre,
    ConfirmedIncomingResource,
    ResourceInventory,
    ResourceRequirement,
    ResourceType,
    Shelter,
    WeatherObservation,
)


@pytest.fixture
def snapshot() -> dict:
    return json.loads((Path(__file__).parent / "fixtures" / "backend_snapshot.json").read_text())


def test_backend_snapshot_round_trip_and_json_field_names(snapshot: dict) -> None:
    model = AllocationRecommendationInput.model_validate(snapshot)
    result = model.model_dump(mode="json")
    assert result["organizationId"] == "NGO-DEMO-001"
    assert result["collectionCentres"][0]["inventorySummary"]["receivedQuantity"] == 680
    assert result["inventory"][0]["availableQuantity"] == 390
    assert result["shelters"][0]["requirements"][0]["confirmedIncomingQuantity"] == 80
    assert "organization_id" not in json.dumps(result)
    assert AllocationRecommendationInput.model_validate_json(model.model_dump_json()) == model
    assert "collectionCentreId" in ResourceInventory.model_json_schema()["properties"]
    assert "resourceType" in ResourceRequirement.model_json_schema()["properties"]


@pytest.mark.parametrize("resource", list(ResourceType))
def test_all_existing_resources(resource: ResourceType) -> None:
    item = ResourceRequirement(resource_type=resource, required_quantity=0, available_quantity=0)
    assert item.model_dump()["resourceType"] == resource.value


@pytest.mark.parametrize(
    "value", [-1, 0.5, True, False, "10", None, float("nan"), float("inf"), MAX_SAFE_INTEGER + 1]
)
def test_invalid_resource_quantities(value: object) -> None:
    with pytest.raises(ValidationError):
        ResourceRequirement.model_validate(
            {"resourceType": "BLANKET", "requiredQuantity": value, "availableQuantity": 0}
        )


def test_unknown_resource_and_negative_incoming(snapshot: dict) -> None:
    incoming = snapshot["confirmedIncoming"][0]
    for change in (
        {"resourceType": "FOOD"},
        {"quantity": 0},
        {"quantity": -1},
        {"status": "DELIVERED"},
    ):
        with pytest.raises(ValidationError):
            ConfirmedIncomingResource.model_validate({**incoming, **change})


@pytest.mark.parametrize(
    "field,value",
    [
        ("lat", 90.1),
        ("lat", -90.1),
        ("lng", 180.1),
        ("lng", -180.1),
        ("lat", float("nan")),
        ("lng", float("inf")),
        ("lat", "28.6"),
        ("temp", float("-inf")),
    ],
)
def test_invalid_geography_or_temperature(snapshot: dict, field: str, value: object) -> None:
    with pytest.raises(ValidationError):
        Shelter.model_validate({**snapshot["shelters"][0], field: value})


@pytest.mark.parametrize(
    "change",
    [
        {"people": -1},
        {"currentOccupancy": 179},
        {"maxCapacity": 0},
        {"vulnerablePopulation": 181},
        {"vulnerablePopulation": -1},
        {"needed": 181},
        {"received": 1},
        {"people": True},
    ],
)
def test_invalid_population_and_blanket_aliases(snapshot: dict, change: dict) -> None:
    with pytest.raises(ValidationError):
        Shelter.model_validate({**snapshot["shelters"][0], **change})


def test_emergency_overcapacity_and_unknown_legacy_fields(snapshot: dict) -> None:
    data = snapshot["shelters"][0]
    shelter = Shelter.model_validate({**data, "maxCapacity": 100, "vulnerablePopulation": 180})
    assert shelter.people == 180  # Occupancy can exceed capacity; backend reports emergencies.
    legacy = {
        key: data[key]
        for key in (
            "id",
            "organizationId",
            "name",
            "area",
            "people",
            "needed",
            "received",
            "temp",
            "risk",
            "lat",
            "lng",
        )
    }
    assert Shelter.model_validate(legacy).max_capacity is None
    with pytest.raises(ValidationError):
        Shelter.model_validate({**legacy, "vulnerablePopulation": 181})


def test_duplicate_requirements_and_inventory_accounting(snapshot: dict) -> None:
    s = snapshot["shelters"][0]
    with pytest.raises(ValidationError):
        Shelter.model_validate({**s, "requirements": s["requirements"] * 2})
    stock = snapshot["inventory"][0]
    for change in (
        {"availableQuantity": 391},
        {"id": "OTHER"},
        {"totalReceivedQuantity": 501},
        {"reservedQuantity": -1},
    ):
        with pytest.raises(ValidationError):
            ResourceInventory.model_validate({**stock, **change})
    assert ResourceInventory.model_validate({**stock, "status": "FROZEN"}).received_quantity == 500


@pytest.mark.parametrize(
    "collection", ["shelters", "collectionCentres", "inventory", "confirmedIncoming"]
)
def test_duplicate_identifiers_are_rejected(snapshot: dict, collection: str) -> None:
    snapshot[collection].append(copy.deepcopy(snapshot[collection][0]))
    with pytest.raises(ValidationError):
        AllocationRecommendationInput.model_validate(snapshot)


@pytest.mark.parametrize(
    "collection", ["shelters", "collectionCentres", "inventory", "confirmedIncoming"]
)
def test_cross_organization_snapshots_are_rejected(snapshot: dict, collection: str) -> None:
    snapshot[collection][0]["organizationId"] = "FOREIGN"
    with pytest.raises(ValidationError):
        AllocationRecommendationInput.model_validate(snapshot)


@pytest.mark.parametrize(
    "collection,field",
    [
        ("confirmedIncoming", "shelterId"),
        ("confirmedIncoming", "collectionCentreId"),
        ("inventory", "collectionCentreId"),
    ],
)
def test_invalid_references_are_rejected(snapshot: dict, collection: str, field: str) -> None:
    snapshot[collection][0][field] = "MISSING"
    if collection == "inventory":
        snapshot[collection][0]["id"] = "MISSING_BLANKET"
    with pytest.raises(ValidationError):
        AllocationRecommendationInput.model_validate(snapshot)


def test_incoming_provenance_is_not_double_counted(snapshot: dict) -> None:
    snapshot["confirmedIncoming"][0]["quantity"] = 81
    with pytest.raises(ValidationError):
        AllocationRecommendationInput.model_validate(snapshot)
    snapshot["confirmedIncoming"] = []
    with pytest.raises(ValidationError):
        AllocationRecommendationInput.model_validate(snapshot)


@pytest.mark.parametrize(
    "collection,size",
    [
        ("shelters", 1001),
        ("collectionCentres", 1001),
        ("inventory", 6001),
        ("confirmedIncoming", 10001),
    ],
)
def test_bounded_request_collections(snapshot: dict, collection: str, size: int) -> None:
    snapshot[collection] = [snapshot[collection][0]] * size
    with pytest.raises(ValidationError):
        AllocationRecommendationInput.model_validate(snapshot)


def test_resource_selection_and_strict_unknown_fields(snapshot: dict) -> None:
    for change in (
        {"resourceTypes": ["BLANKET", "BLANKET"]},
        {"resourceTypes": []},
        {"authorization": "SECRET"},
    ):
        with pytest.raises(ValidationError):
            AllocationRecommendationInput.model_validate({**snapshot, **change})
    with pytest.raises(ValidationError):
        CollectionCentre.model_validate({**snapshot["collectionCentres"][0], "lat": 100})


def test_timestamps_must_be_aware_and_ordered(snapshot: dict) -> None:
    for change in ({"createdAt": "2026-12-01T00:00:00"}, {"updatedAt": "2026-11-30T00:00:00Z"}):
        with pytest.raises(ValidationError):
            Shelter.model_validate({**snapshot["shelters"][0], **change})


def test_weather_and_simulation_are_schemas_only(snapshot: dict) -> None:
    weather = {
        "lat": 28.6,
        "lng": 77.2,
        "temperatureC": 2.0,
        "observedAt": "2026-12-18T00:00:00Z",
        "source": "manual",
    }
    assert WeatherObservation.model_validate(weather).temperature_c == 2.0
    for change in (
        {"temperatureC": float("nan")},
        {"windSpeedKph": -1},
        {"humidityPercent": 101},
        {"observedAt": "2026-12-18T00:00:00"},
    ):
        with pytest.raises(ValidationError):
            WeatherObservation.model_validate({**weather, **change})
    risk = RiskAssessmentInput.model_validate(
        {key: snapshot[key] for key in ("organizationId", "shelters", "confirmedIncoming")}
    )
    assert risk.shelters[0].needed == 180
    scenario = {
        "name": "What-if example",
        "temperatureDeltaC": -5.0,
        "demandMultiplier": 2.0,
        "additionalPeople": 10,
    }
    simulated = SimulationInput.model_validate({"baseline": snapshot, "scenario": scenario})
    assert simulated.baseline.shelters[0].needed == 180
    assert simulated.baseline.inventory[0].available_quantity == 390
    for change in (
        {"demandMultiplier": 0},
        {"demandMultiplier": float("inf")},
        {"additionalPeople": -1},
        {"temperatureDeltaC": 31},
    ):
        with pytest.raises(ValidationError):
            SimulationInput.model_validate(
                {"baseline": snapshot, "scenario": {**scenario, **change}}
            )
