"""Synthetic aggregate shelter examples for offline tests/demonstrations only."""

from typing import Any

from app.schemas.resources import ResourceType
from scripts.weather_fixture import synthetic_payload


def synthetic_shelter(shelter_id: str = "SH-101", **changes: Any) -> dict[str, Any]:
    shelter = {
        "id": shelter_id,
        "organizationId": "NGO-DEMO-001",
        "name": f"Demo {shelter_id}",
        "area": "Delhi",
        "lat": 28.6139,
        "lng": 77.2090,
        "people": 180,
        "currentOccupancy": 180,
        "maxCapacity": 200,
        "vulnerablePopulation": 135,
        "needed": 100,
        "received": 20,
        "temp": 10.0,
        "risk": "Low",
        "status": "ACTIVE",
        "isDemo": True,
        "version": 1,
        "requirementVersion": 1,
        "requirements": [
            {
                "resourceType": resource.value,
                "requiredQuantity": 100 if resource == ResourceType.BLANKET else 0,
                "availableQuantity": 20 if resource == ResourceType.BLANKET else 0,
            }
            for resource in ResourceType
        ],
    }
    shelter.update(changes)
    return shelter


def synthetic_risk_request(**changes: Any) -> dict[str, Any]:
    request = {
        "organizationId": "NGO-DEMO-001",
        "shelter": synthetic_shelter(),
        "confirmedIncoming": [],
        "hours": 24,
    }
    request.update(changes)
    return request


def synthetic_risk_weather() -> dict[str, Any]:
    payload = synthetic_payload()
    payload["hourly"]["apparent_temperature"] = [-2.5] * 96
    payload["hourly"]["temperature_2m"] = [0.0] * 96
    return payload
