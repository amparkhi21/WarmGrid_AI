"""Actual full service/serialization timings; no live weather or database I/O."""

import asyncio
import json
import os
import platform
import statistics
from pathlib import Path
from time import perf_counter

from app.algorithms.simulation import SimulationPolicies
from app.core.config import Settings
from app.schemas.resources import ResourceType
from app.schemas.simulation import SimulationCompareRequest, SimulationRunRequest
from app.services.simulation_service import SimulationService
from app.services.weather_service import WeatherService
from scripts.simulation_fixture import scenario, simulation_baseline
from scripts.weather_fixture import SyntheticClock


async def execute(
    service: SimulationService,
    single: SimulationRunRequest,
    multiple: SimulationCompareRequest,
    mode: str,
) -> int:
    result = await service.run(single) if mode == "single" else await service.compare(multiple)
    return len(result.model_dump_json().encode("utf-8"))


async def benchmark() -> None:
    settings = Settings(
        _env_file=None, demand_config={"policies": [{"resourceType": "BLANKET", "perPerson": 1.0}]}
    )
    clock = SyntheticClock()
    weather = WeatherService(settings, None, clock=clock)
    policies = SimulationPolicies(
        settings.simulation_config,
        settings.risk_config,
        settings.demand_config,
        settings.allocation_config,
    )
    service = SimulationService(weather, policies, clock=clock)
    rows = []
    try:
        for shelters, centres, resources in ((3, 2, 2), (10, 10, 3), (25, 25, 6)):
            body = simulation_baseline(
                (1_000_000,) * shelters, (250_000,) * centres, tuple(ResourceType)[:resources]
            )
            definitions = [
                scenario(scenario_id="A-DONATION"),
                scenario("TEMPERATURE_CHANGE", scenario_id="B-COLD"),
                scenario("OCCUPANCY_CHANGE", scenario_id="C-POPULATION"),
                scenario("REQUIREMENT_CHANGE", scenario_id="D-NEED", newRequiredQuantity=1_200_000),
                scenario(
                    "COLLECTION_CENTRE_UNAVAILABLE", scenario_id="E-CENTRE", centreId="CC-001"
                ),
            ]
            single = SimulationRunRequest.model_validate(
                dict(baseline=body, scenario=definitions[0])
            )
            multiple = SimulationCompareRequest.model_validate(
                dict(
                    baseline=body,
                    scenarios=definitions,
                    objective="MINIMIZE_UNMET_DEMAND",
                    objectiveResource="BLANKET",
                )
            )
            for mode in ("single", "five-scenario"):
                await execute(service, single, multiple, mode)
                samples = []
                for _ in range(7):
                    start = perf_counter()
                    size = await execute(service, single, multiple, mode)
                    samples.append(1000 * (perf_counter() - start))
                rows.append(
                    dict(
                        mode=mode,
                        shelters=shelters,
                        centres=centres,
                        resources=resources,
                        scenarios=1 if mode == "single" else 5,
                        repeats=7,
                        minimumMs=min(samples),
                        medianMs=statistics.median(samples),
                        maximumMs=max(samples),
                        responseBytes=size,
                    )
                )
    finally:
        await weather.close()
    output = dict(
        python=platform.python_version(),
        platform=platform.platform(),
        processor=platform.processor(),
        logicalCpus=os.cpu_count(),
        externalCalls=0,
        scope=(
            "Complete service plus JSON serialization; "
            "request parsing/fixture setup/network excluded"
        ),
        measurements=rows,
    )
    Path(".tmp").mkdir(exist_ok=True)
    Path(".tmp/phase06-benchmark.json").write_text(json.dumps(output, indent=2), encoding="utf-8")
    print(json.dumps(output, indent=2))


if __name__ == "__main__":
    asyncio.run(benchmark())
