"""Explicit fictional aggregate planning inputs for tests and optional demonstrations."""

from datetime import datetime, timedelta
from typing import Any

from scripts.risk_fixture import synthetic_shelter
from scripts.weather_fixture import FIXTURE_TIME


def synthetic_demand_request(hours: int = 0, as_of: datetime = FIXTURE_TIME) -> dict[str, Any]:
    shelter = synthetic_shelter(
        people=100,
        currentOccupancy=100,
        maxCapacity=100,
        vulnerablePopulation=75,
        needed=100,
        received=40,
    )
    shelter["requirements"][0]["availableQuantity"] = 40
    return {
        "organizationId": "NGO-DEMO-001",
        "shelter": shelter,
        "forecastHours": hours,
        "asOf": as_of.isoformat(),
        "confirmedIncoming": [
            {
                "allocationId": "AL-1",
                "organizationId": "NGO-DEMO-001",
                "shelterId": "SH-101",
                "collectionCentreId": "CC-1",
                "resourceType": "BLANKET",
                "quantity": 20,
                "status": "APPROVED",
                "deliveryId": "DL-1",
                "expectedArrivalAt": (as_of + timedelta(hours=12)).isoformat(),
            }
        ],
    }


def synthetic_projection(
    hours: int = 24, as_of: datetime = FIXTURE_TIME, **changes: Any
) -> dict[str, Any]:
    projection = {
        "currentOccupancy": 100,
        "expectedArrivals": 20,
        "expectedDepartures": 0,
        "projectedOccupancy": 120,
        "forecastHours": hours,
        "generatedAt": as_of.isoformat(),
        "source": "SYNTHETIC_APPROVED_PLAN",
    }
    projection.update(changes)
    return projection
