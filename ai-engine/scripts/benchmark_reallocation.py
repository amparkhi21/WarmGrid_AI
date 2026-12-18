"""Measured single and batch advice with full JSON serialization and no network."""

import asyncio
import json
import os
import platform
import statistics
from pathlib import Path
from time import perf_counter

from app.algorithms.reallocation import ReallocationPolicies
from app.core.config import Settings
from app.schemas.reallocation import ReallocationBatchRequest, ReallocationRequest
from app.services.reallocation_service import ReallocationService
from app.services.weather_service import WeatherService
from scripts.reallocation_fixture import reallocation_snapshot
from scripts.weather_fixture import SyntheticClock


async def measure(service, single, batch, mode):
    result = await service.recommend(single) if mode == "single" else await service.batch(batch)
    return len(result.model_dump_json().encode("utf-8"))


async def main() -> None:
    settings = Settings(_env_file=None)
    clock = SyntheticClock()
    weather = WeatherService(settings, None, clock=clock)
    service = ReallocationService(
        weather,
        ReallocationPolicies(
            settings.reallocation_config, settings.risk_config, settings.demand_config
        ),
        clock=clock,
    )
    measurements = []
    try:
        for shelters, deliveries in ((4, 3), (12, 10), (25, 25)):
            source = reallocation_snapshot(
                (0,) + (2_000_000,) * (shelters - 1), (1_000_000,) * deliveries
            )
            single = ReallocationRequest.model_validate(dict(snapshot=source, deliveryId="DL-000"))
            batch = ReallocationBatchRequest.model_validate(
                dict(snapshot=source, deliveryIds=[d["deliveryId"] for d in source["deliveries"]])
            )
            for mode in ("single", "batch"):
                await measure(service, single, batch, mode)
                samples = []
                for _ in range(7):
                    start = perf_counter()
                    size = await measure(service, single, batch, mode)
                    samples.append(1000 * (perf_counter() - start))
                measurements.append(
                    dict(
                        mode=mode,
                        shelters=shelters,
                        deliveries=1 if mode == "single" else deliveries,
                        workDeliveries=deliveries,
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
            "Full reallocation service and JSON serialization; input parsing/setup/network excluded"
        ),
        measurements=measurements,
    )
    Path(".tmp").mkdir(exist_ok=True)
    Path(".tmp/phase07-benchmark.json").write_text(json.dumps(output, indent=2), encoding="utf-8")
    print(json.dumps(output, indent=2))


if __name__ == "__main__":
    asyncio.run(main())
