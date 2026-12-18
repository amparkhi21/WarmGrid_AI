"""Optional live WEATHER-backed risk check using fictional aggregate shelter inputs.

This is verification, not an operational assessment of an actual shelter.
Never run by pytest and never falls back to synthetic weather.
"""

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
    from app.schemas.risk import SingleRiskRequest
    from app.services.risk_service import RiskService
    from app.services.weather_service import WeatherService
    from scripts.risk_fixture import synthetic_risk_request, synthetic_shelter

    request = SingleRiskRequest.model_validate(
        synthetic_risk_request(
            hours=hours,
            shelter=synthetic_shelter(lat=latitude, lng=longitude),
        )
    )
    settings = Settings(_env_file=None, weather_enabled=True, weather_max_retries=0)
    async with httpx.AsyncClient(trust_env=False, follow_redirects=False) as client:
        weather = WeatherService(settings, OpenMeteoClient(client, settings))
        risk = RiskService(weather, settings.risk_config)
        try:
            assessment = await risk.assess(request)
            status, code = "passed", 0
            if assessment.risk_score is None:
                codes = {issue.code for issue in assessment.data_quality.issues}
                blocked = bool(
                    codes
                    & {
                        "WEATHER_DISABLED",
                        "WEATHER_PROVIDER_UNAVAILABLE",
                        "WEATHER_TIMEOUT",
                        "WEATHER_RATE_LIMITED",
                    }
                )
                status, code = ("blocked", 2) if blocked else ("failed", 1)
            else:
                assert assessment.weather is not None
                assert (
                    assessment.weather.source == "OPEN_METEO"
                    and not assessment.weather.is_synthetic
                )
                assert 0 <= assessment.risk_score <= 100
            return {
                "status": status,
                "liveWeather": True,
                "shelterDataSource": "SYNTHETIC_AGGREGATE_FIXTURE",
                "operationalAssessment": False,
                "assessment": assessment.model_dump(mode="json"),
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
        parser.error("Output must be inside ai-engine/")
    result, code = asyncio.run(verify(args.latitude, args.longitude, args.hours))
    rendered = json.dumps(result, indent=2)
    if destination is not None:
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(rendered + "\n", encoding="utf-8")
    print(rendered)
    raise SystemExit(code)


if __name__ == "__main__":
    main()
