"""Optional real-weather demand demonstration with explicitly fictional shelter plans."""

import argparse
import asyncio
import json
import sys
from pathlib import Path
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


async def verify(latitude: float, longitude: float, hours: int) -> tuple[dict[str, Any], int]:
    from app.core.config import Settings
    from app.integrations.open_meteo import OpenMeteoClient
    from app.schemas.demand import SingleDemandRequest
    from app.services.demand_service import DemandService
    from app.services.risk_service import RiskService
    from app.services.weather_service import WeatherService
    from app.utils.clock import SystemClock
    from scripts.demand_fixture import synthetic_demand_request, synthetic_projection

    clock = SystemClock()
    as_of = clock.now()
    body = synthetic_demand_request(hours, as_of)
    body["shelter"].update(lat=latitude, lng=longitude)
    body["projection"] = synthetic_projection(hours, as_of)
    request = SingleDemandRequest.model_validate(body)
    settings = Settings(
        _env_file=None,
        weather_enabled=True,
        weather_max_retries=0,
        demand_config={
            "policies": [
                {
                    "resourceType": "BLANKET",
                    "perPerson": 1,
                    "weatherBuffer": {"enabled": True, "ratio": 0.1, "coldThresholdC": 20},
                }
            ]
        },
    )
    async with httpx.AsyncClient(trust_env=False, follow_redirects=False) as client:
        weather = WeatherService(settings, OpenMeteoClient(client, settings), clock=clock)
        risk = RiskService(weather, settings.risk_config, clock=clock)
        service = DemandService(risk, settings.demand_config, clock=clock)
        try:
            result = await service.estimate(request)
            row = result.resources[0]
            assert (
                row.current_net_demand,
                row.projected_net_demand,
                row.additional_projected_demand,
            ) == (40, 60, 20)
            observed = result.risk_context.weather
            status, code = "passed", 0
            if observed is None:
                errors = {item.code for item in result.risk_context.data_quality.issues}
                blocked = bool(
                    errors
                    & {"WEATHER_TIMEOUT", "WEATHER_PROVIDER_UNAVAILABLE", "WEATHER_RATE_LIMITED"}
                )
                status, code = ("blocked", 2) if blocked else ("failed", 1)
            else:
                assert observed.source == "OPEN_METEO" and not observed.is_synthetic
            return {
                "status": status,
                "liveWeatherRequested": True,
                "shelterDataSource": "SYNTHETIC_AGGREGATE_FIXTURE",
                "occupancyPlanSource": "SYNTHETIC_APPROVED_PLAN",
                "operationalEstimate": False,
                "planningPolicy": settings.demand_config.model_dump(mode="json"),
                "estimate": result.model_dump(mode="json"),
            }, code
        finally:
            await weather.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--latitude", type=float, default=28.6139)
    parser.add_argument("--longitude", type=float, default=77.2090)
    parser.add_argument("--hours", type=int, choices=[24, 48], default=24)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    destination = args.output.resolve() if args.output else None
    if destination is not None and ROOT not in destination.parents:
        parser.error("Output must remain inside ai-engine/")
    result, code = asyncio.run(verify(args.latitude, args.longitude, args.hours))
    rendered = json.dumps(result, indent=2)
    if destination is not None:
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(rendered + "\n", encoding="utf-8")
    print(rendered)
    raise SystemExit(code)


if __name__ == "__main__":
    main()
