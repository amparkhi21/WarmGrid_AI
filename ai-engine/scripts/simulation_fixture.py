"""Clearly synthetic scenario fixtures and ready-to-use frontend JSON examples."""

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from app.core.config import Settings
from app.schemas.resources import ResourceType
from app.schemas.weather import ProviderWeather
from app.services.weather_cache import CacheEntry
from app.utils.weather_analysis import analyze_weather
from scripts.allocation_fixture import fixture_request
from scripts.weather_fixture import FIXTURE_TIME, SyntheticClock, synthetic_payload


def simulation_baseline(
    demands: tuple[int, ...] = (100, 80, 60),
    supplies: tuple[int, ...] = (150,),
    resources: tuple[ResourceType, ...] = (ResourceType.BLANKET,),
    *,
    now: datetime = FIXTURE_TIME,
    hours: int = 24,
) -> dict[str, Any]:
    body = fixture_request(demands, supplies, resources, now=now, demo=True)
    body.update(
        demandMode="PROJECTED",
        forecastHours=hours,
        riskSnapshots=[],
        weatherMode="SNAPSHOT_ONLY",
        weatherSnapshots=[],
    )
    settings = Settings(_env_file=None)
    for shelter, demand in zip(body["shelters"], demands, strict=True):
        population = max(1, demand)
        shelter.update(
            people=population,
            currentOccupancy=population,
            maxCapacity=population,
            vulnerablePopulation=population * 3 // 4,
        )
        payload = synthetic_payload(now)
        payload["hourly"]["apparent_temperature"] = [-2.5] * 96
        weather = analyze_weather(
            CacheEntry(ProviderWeather.model_validate(payload), now, 0.0, is_synthetic=True),
            shelter["lat"],
            shelter["lng"],
            48 if hours == 48 else 24,
            settings,
            SyntheticClock(now),
        )
        body["weatherSnapshots"].append(
            dict(shelterId=shelter["id"], weather=weather.model_dump(mode="json"))
        )
    return body


def scenario(
    kind: str = "ADDITIONAL_DONATION", *, scenario_id: str = "SC-ADD-100", **changes: Any
) -> dict[str, Any]:
    defaults: dict[str, dict[str, Any]] = {
        "ADDITIONAL_DONATION": dict(centreId="CC-000", resourceType="BLANKET", quantity=100),
        "INVENTORY_REDUCTION": dict(centreId="CC-000", resourceType="BLANKET", quantity=40),
        "TEMPERATURE_CHANGE": dict(temperatureDeltaCelsius=-5.0),
        "OCCUPANCY_CHANGE": dict(shelterId="SH-000", occupancyChangePercent=30.0),
        "REQUIREMENT_CHANGE": dict(
            shelterId="SH-000", resourceType="BLANKET", newRequiredQuantity=150
        ),
        "COLLECTION_CENTRE_UNAVAILABLE": dict(centreId="CC-000"),
        "DELIVERY_DELAY": dict(
            allocationId="AL-DEMO-1",
            newExpectedArrivalAt=(FIXTURE_TIME + timedelta(hours=36)).isoformat(),
        ),
    }
    modification = dict(type=kind, **defaults[kind])
    modification.update(changes)
    return dict(
        id=scenario_id,
        name=f"Synthetic {kind.lower().replace('_', ' ')}",
        type=kind,
        modifications=[modification],
    )


def demo_compare(*, now: datetime = FIXTURE_TIME) -> dict[str, Any]:
    body = simulation_baseline(
        supplies=(90, 60), resources=(ResourceType.BLANKET, ResourceType.JACKET), now=now
    )
    for shelter, jackets in zip(body["shelters"], (40, 30, 20), strict=True):
        shelter["requirements"][1]["requiredQuantity"] = jackets
    for bucket in body["inventory"]:
        if bucket["resourceType"] == "JACKET":
            bucket["availableQuantity"] = bucket["receivedQuantity"] = (
                30 if bucket["collectionCentreId"] == "CC-000" else 15
            )
    body["confirmedIncoming"] = [
        dict(
            allocationId="AL-DEMO-1",
            organizationId=body["organizationId"],
            shelterId="SH-002",
            collectionCentreId="CC-001",
            resourceType="BLANKET",
            quantity=20,
            status="APPROVED",
            expectedArrivalAt=(now + timedelta(hours=12)).isoformat(),
        )
    ]
    scenarios = [
        scenario(scenario_id="A-DONATION"),
        scenario("TEMPERATURE_CHANGE", scenario_id="B-COLD"),
        scenario("OCCUPANCY_CHANGE", scenario_id="C-OCCUPANCY"),
        scenario(
            "DELIVERY_DELAY",
            scenario_id="D-DELAY",
            newExpectedArrivalAt=(now + timedelta(hours=36)).isoformat(),
        ),
        scenario("COLLECTION_CENTRE_UNAVAILABLE", scenario_id="E-CENTRE", centreId="CC-001"),
    ]
    return dict(
        baseline=body,
        scenarios=scenarios,
        objective="MINIMIZE_UNMET_DEMAND",
        objectiveResource="BLANKET",
    )


def write_examples() -> None:
    # Capture once; later requests evaluate these historical conditions without redating them.
    now = datetime.now(UTC)
    comparison = demo_compare(now=now)
    destination = Path(__file__).resolve().parents[1] / "examples" / "simulation"
    destination.mkdir(parents=True, exist_ok=True)
    examples = {"compare-five-scenarios.json": comparison, "baseline.json": comparison["baseline"]}
    names = (
        "additional-donation",
        "cold-weather",
        "occupancy-increase",
        "delivery-delay",
        "centre-unavailable",
    )
    for name, definition in zip(names, comparison["scenarios"], strict=True):
        examples[f"run-{name}.json"] = dict(baseline=comparison["baseline"], scenario=definition)
    examples["validate-invalid-reduction.json"] = dict(
        baseline=comparison["baseline"],
        scenario=scenario(
            "INVENTORY_REDUCTION", scenario_id="INVALID-REDUCTION", quantity=1_000_000
        ),
    )
    for name, content in examples.items():
        (destination / name).write_text(json.dumps(content, indent=2) + "\n", encoding="utf-8")
    print(
        json.dumps(
            dict(
                synthetic=True,
                generatedAt=now.isoformat(),
                examples=list(examples),
                directory=str(destination),
            ),
            indent=2,
        )
    )


if __name__ == "__main__":
    write_examples()
