"""Optional REAL Open-Meteo check. Never run by pytest; never falls back to fixtures."""

import argparse
import asyncio
import json
import sys
from datetime import timedelta
from pathlib import Path
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


async def verify(latitude: float, longitude: float, hours: int) -> tuple[dict[str, Any], int]:
    from app.core.config import Settings
    from app.core.weather_errors import WeatherError
    from app.integrations.open_meteo import OpenMeteoClient
    from app.schemas.weather import ForecastWeatherQuery
    from app.services.weather_service import WeatherService

    query = ForecastWeatherQuery(latitude=latitude, longitude=longitude, hours=hours)
    settings = Settings(_env_file=None, weather_enabled=True, weather_max_retries=0)
    async with httpx.AsyncClient(trust_env=False, follow_redirects=False) as client:
        service = WeatherService(settings, OpenMeteoClient(client, settings))
        try:
            current = await service.get(query.latitude, query.longitude)
            forecast = await service.get(query.latitude, query.longitude, query.hours)
            assert not current.is_synthetic and not forecast.is_synthetic
            assert current.source == forecast.source == "OPEN_METEO"
            assert forecast.window_start >= forecast.analyzed_at
            assert forecast.window_end - forecast.window_start == timedelta(hours=hours)
            return {
                "status": "passed",
                "liveProvider": True,
                "provider": "OPEN_METEO",
                "current": current.model_dump(mode="json"),
                "forecast": forecast.model_dump(mode="json"),
            }, 0
        except WeatherError as error:
            blocked = error.code in {
                "WEATHER_PROVIDER_UNAVAILABLE",
                "WEATHER_RATE_LIMITED",
                "WEATHER_TIMEOUT",
            }
            return {
                "status": "blocked" if blocked else "failed",
                "liveProvider": True,
                "code": error.code,
                "message": error.message,
            }, 2 if blocked else 1
        finally:
            await service.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--latitude", type=float, default=28.6139)
    parser.add_argument("--longitude", type=float, default=77.2090)
    parser.add_argument("--hours", type=int, choices=[24, 48], default=24)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    destination: Path | None = None
    if args.output is not None:
        destination = args.output.resolve()
        if ROOT not in destination.parents:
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
