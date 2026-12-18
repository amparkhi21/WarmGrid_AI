"""Measured pure-engine benchmark; fixture preparation and network are excluded."""

import json
import os
import platform
import statistics
from pathlib import Path
from time import perf_counter

from app.algorithms.allocation import allocate
from app.core.allocation_config import AllocationConfig
from app.schemas.allocation import BatchAllocationRequest
from app.schemas.resources import ResourceType
from scripts.allocation_fixture import fixture_estimates, fixture_request
from scripts.weather_fixture import FIXTURE_TIME


def main() -> None:
    measurements = []
    for count, centres, resources in ((5, 3, 1), (15, 15, 3), (25, 50, 6)):
        body = fixture_request(
            tuple(1_000_000 + i for i in range(count)),
            (200_000,) * centres,
            tuple(ResourceType)[:resources],
        )
        request = BatchAllocationRequest.model_validate(body)
        estimates = fixture_estimates(body)
        config = AllocationConfig()
        allocate(request, estimates, config, FIXTURE_TIME)
        timings = []
        for _ in range(15):
            start = perf_counter()
            result = allocate(request, estimates, config, FIXTURE_TIME)
            timings.append(1000 * (perf_counter() - start))
        measurements.append(
            dict(
                shelters=count,
                centres=centres,
                resources=resources,
                pairs=count * centres * resources,
                repeats=15,
                minimumMs=min(timings),
                medianMs=statistics.median(timings),
                maximumMs=max(timings),
                allocationSteps=result.allocation_steps,
                heapPops=result.heap_pops,
                staleHeapEntries=result.stale_heap_entries_skipped,
            )
        )
    output = dict(
        python=platform.python_version(),
        platform=platform.platform(),
        processor=platform.processor(),
        logicalCpus=os.cpu_count(),
        scope="Pure allocator, fixture preparation/network excluded; no timing guarantees",
        measurements=measurements,
    )
    Path(".tmp").mkdir(exist_ok=True)
    Path(".tmp/phase05-benchmark.json").write_text(json.dumps(output, indent=2), encoding="utf-8")
    print(json.dumps(output, indent=2))


if __name__ == "__main__":
    main()
