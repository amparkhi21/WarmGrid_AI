"""Fictional OFFLINE inputs. Provider-shaped evidence simulates a trusted Node seam.

Nothing here fetches or proves live weather. Do not reuse these attestations in production.
HTTP demonstrations retain isDemo=True and are consequently planning-only.
"""

from datetime import datetime
from typing import Any

from app.algorithms.demand_estimation import estimate_demand
from app.algorithms.risk_scoring import assess_shelter
from app.core.config import Settings
from app.schemas.allocation import BatchAllocationRequest
from app.schemas.demand import DemandEstimate, ShelterDemandPlan
from app.schemas.resources import ResourceType
from app.schemas.weather import ProviderWeather
from app.services.weather_cache import CacheEntry
from app.utils.weather_analysis import analyze_weather
from scripts.risk_fixture import synthetic_shelter
from scripts.weather_fixture import FIXTURE_TIME, SyntheticClock, synthetic_payload


def fixture_request(
    demands: tuple[int, ...] = (100, 80, 60),
    supplies: tuple[int, ...] = (150,),
    resources: tuple[ResourceType, ...] = (ResourceType.BLANKET,),
    *,
    now: datetime = FIXTURE_TIME,
    demo: bool = False,
) -> dict[str, Any]:
    shelters = []
    for index, amount in enumerate(demands):
        shelter = synthetic_shelter(
            f"SH-{index:03d}",
            needed=amount if ResourceType.BLANKET in resources else 0,
            received=0,
            isDemo=demo,
        )
        shelter["requirements"] = [
            dict(
                resourceType=r.value,
                requiredQuantity=amount if r in resources else 0,
                availableQuantity=0,
            )
            for r in ResourceType
        ]
        shelters.append(shelter)
    centres = [
        dict(
            id=f"CC-{i:03d}",
            organizationId="NGO-DEMO-001",
            name=f"Fixture centre {i}",
            area="Delhi",
            lat=28.6139,
            lng=77.209,
            version=1,
            status="ACTIVE",
            isDemo=demo,
        )
        for i in range(len(supplies))
    ]
    inventory = [
        dict(
            id=f"{c['id']}_{r.value}",
            organizationId="NGO-DEMO-001",
            collectionCentreId=c["id"],
            resourceType=r.value,
            availableQuantity=supplies[i],
            reservedQuantity=0,
            inTransitQuantity=0,
            distributedQuantity=0,
            receivedQuantity=supplies[i],
            version=1,
            status="ACTIVE",
            isDemo=demo,
        )
        for i, c in enumerate(centres)
        for r in resources
    ]
    body = dict(
        organizationId="NGO-DEMO-001",
        snapshotGeneratedAt=now.isoformat(),
        shelters=shelters,
        collectionCentres=centres,
        inventory=inventory,
        resourceTypes=[r.value for r in resources],
        confirmedIncoming=[],
        riskSnapshots=[],
    )
    refresh_risk(body, now=now)
    return body


def fixture_estimates(
    body: dict[str, Any],
    *,
    now: datetime = FIXTURE_TIME,
    temperatures: tuple[float, ...] | None = None,
) -> list[DemandEstimate]:
    request = BatchAllocationRequest.model_validate(body)
    settings = Settings(_env_file=None)
    clock = SyntheticClock(now)
    plans = {plan.shelter_id: plan for plan in request.plans}
    results = []
    for index, shelter in enumerate(request.shelters):
        payload = synthetic_payload(now)
        temperature = temperatures[index] if temperatures is not None else -2.5
        payload["hourly"]["apparent_temperature"] = [temperature] * 96
        payload["hourly"]["temperature_2m"] = [temperature + 2.5] * 96
        weather = analyze_weather(
            CacheEntry(ProviderWeather.model_validate(payload), now, 0.0),
            shelter.lat,
            shelter.lng,
            request.forecast_hours,
            settings,
            clock,
        )
        records = (
            None
            if request.confirmed_incoming is None
            else [item for item in request.confirmed_incoming if item.shelter_id == shelter.id]
        )
        totals = (
            None
            if records is None
            else {
                r: sum(
                    item.quantity
                    for item in records
                    if item.resource_type == r and not item.excluded_from_incoming
                )
                for r in ResourceType
            }
        )
        risk = assess_shelter(
            shelter, totals, weather, settings.risk_config, request.forecast_hours, now
        )
        results.append(
            estimate_demand(
                shelter,
                plans.get(shelter.id, ShelterDemandPlan(shelter_id=shelter.id)),
                records,
                risk,
                settings.demand_config,
                request.forecast_hours if request.demand_mode == "PROJECTED" else 0,
                request.snapshot_generated_at,
                now,
            )
        )
    return results


def refresh_risk(
    body: dict[str, Any],
    *,
    now: datetime = FIXTURE_TIME,
    temperatures: tuple[float, ...] | None = None,
) -> None:
    body["riskSnapshots"] = []
    body["riskSnapshots"] = [
        row.risk_context.model_dump(mode="json")
        for row in fixture_estimates(body, now=now, temperatures=temperatures)
    ]
