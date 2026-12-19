"""Real Open-Meteo HTTP checks on an ephemeral loopback port; no DB or AWS access."""

import asyncio
import json
import socket
from datetime import UTC, datetime
from pathlib import Path

import httpx
import uvicorn

from app.core.config import Settings
from app.main import create_app
from scripts.risk_fixture import synthetic_risk_request


async def main() -> None:
    settings = Settings(
        _env_file=None,
        weather_enabled=True,
        bedrock_enabled=False,
        weather_max_retries=1,
        weather_timeout_seconds=15,
    )
    app = create_app(settings)
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    port = listener.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, log_level="error", access_log=False))
    task = asyncio.create_task(server.serve(sockets=[listener]))
    result = {
        "liveProvider": True,
        "bedrockEnabled": False,
        "temporaryPort": port,
        "cities": {},
        "limitations": [],
        "riskInputs": "isolated synthetic request only",
    }
    try:
        for _ in range(200):
            if server.started:
                break
            if task.done():
                await task
            await asyncio.sleep(0.05)
        assert server.started
        async with httpx.AsyncClient(
            base_url=f"http://127.0.0.1:{port}", timeout=60, trust_env=False
        ) as client:
            for city, lat, lng in [("Delhi", 28.6139, 77.209), ("Jaipur", 26.9124, 75.7873)]:
                outputs = []
                for hours in [None, 24, 48]:
                    path = "/api/v1/weather/" + ("current" if hours is None else "forecast")
                    params = {"latitude": lat, "longitude": lng}
                    if hours is not None:
                        params["hours"] = hours
                    response = await client.get(path, params=params)
                    if response.status_code != 200:
                        outputs.append(
                            {
                                "hours": hours,
                                "status": response.status_code,
                                "error": response.json()["error"]["code"],
                            }
                        )
                        continue
                    data = response.json()["data"]
                    assert data["source"] == "OPEN_METEO" and not data["isSynthetic"]
                    observed = datetime.fromisoformat(data["observedAt"])
                    analyzed = datetime.fromisoformat(data["analyzedAt"])
                    expires = datetime.fromisoformat(data["expiresAt"])
                    assert observed.utcoffset().total_seconds() == 0
                    if not data["isStale"]:
                        assert (analyzed - observed).total_seconds() < 600 and expires > analyzed
                    repeated = await client.get(path, params=params)
                    assert repeated.status_code == 200 and repeated.json()["data"]["isCached"]
                    outputs.append(
                        {
                            "hours": hours,
                            "status": response.status_code,
                            "temperature": data["currentTemperature"],
                            "observedAt": data["observedAt"],
                            "analyzedAt": data["analyzedAt"],
                            "expiresAt": data["expiresAt"],
                            "isStale": data["isStale"],
                            "observationAgeSeconds": data["observationAgeSeconds"],
                            "coverageComplete": (data["coverage"] or {}).get("complete"),
                            "cachedRepeat": True,
                        }
                    )
                result["cities"][city] = outputs
            response = await client.post("/api/v1/risk/assess", json=synthetic_risk_request())
            assert response.status_code == 200
            risk = response.json()["data"]
            result["riskWithFixtureShelterAndLiveWeather"] = {
                "riskScore": risk["riskScore"],
                "quality": risk["dataQuality"],
                "provisional": risk["provisional"],
                "eligibleForRanking": risk["eligibleForRanking"],
                "weatherIsStale": (risk["weather"] or {}).get("isStale"),
            }
            body = synthetic_risk_request()
            del body["shelter"]["maxCapacity"], body["shelter"]["vulnerablePopulation"]
            body["shelter"]["requirements"] = body["shelter"]["requirements"][:1]
            incomplete = await client.post("/api/v1/risk/assess", json=body)
            assert incomplete.status_code == 200
            missing = incomplete.json()["data"]
            codes = {issue["code"] for issue in missing["dataQuality"]["issues"]}
            assert {
                "MISSING_CAPACITY",
                "MISSING_VULNERABLE_POPULATION",
                "MISSING_RESOURCE_REQUIREMENT",
            } <= codes
            assert missing["riskScore"] is None
            result["missingInputCodes"] = sorted(codes)
            if any(item.get("isStale") for items in result["cities"].values() for item in items):
                result["limitations"].append(
                    "Provider returned observations older than 600s; they remain stale."
                )
            result["verifiedAt"] = datetime.now(UTC).isoformat()
    finally:
        server.should_exit = True
        await task
        listener.close()
    destination = Path(__file__).resolve().parents[1] / ".tmp" / "phase11_5a-live.json"
    destination.parent.mkdir(exist_ok=True)
    destination.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    asyncio.run(main())
