"""Real loopback HTTP on 8002; all snapshots/evidence are explicitly fictional."""

import copy
import json
import socket
import threading
import time
from datetime import timedelta

import httpx
import uvicorn

from app.core.config import Settings
from app.main import create_app
from scripts.allocation_fixture import fixture_request
from scripts.weather_fixture import FIXTURE_TIME, SyntheticClock


def smoke(trusted: bool) -> int:
    application = create_app(
        Settings(
            _env_file=None,
            app_env="test",
            log_level="CRITICAL",
            weather_enabled=False,
            allocation_config={"allowTrustedRiskSnapshots": trusted},
        ),
        weather_clock=SyntheticClock(),
    )
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
    try:
        listener.bind(("127.0.0.1", 8002))
    except OSError:
        listener.close()
        raise SystemExit("Port 8002 occupied; existing listener left untouched") from None
    listener.listen(128)
    server = uvicorn.Server(
        uvicorn.Config(application, log_level="critical", access_log=False, ws="none")
    )
    thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
    thread.start()
    checked = 0
    try:
        deadline = time.monotonic() + 15
        while not server.started:
            if not thread.is_alive() or time.monotonic() > deadline:
                raise RuntimeError("Local allocation HTTP server failed to start")
            time.sleep(0.02)
        with httpx.Client(base_url="http://127.0.0.1:8002", trust_env=False, timeout=10) as client:

            def check(method, path, expected=200, **kwargs):
                nonlocal checked
                response = client.request(method, path, **kwargs)
                assert response.status_code == expected, response.text
                assert response.headers["x-request-id"]
                assert response.headers["cache-control"] == "no-store"
                checked += 1
                return response.json()["data"] if expected == 200 else response.json()

            config = check("GET", "/api/v1/allocation/config")
            assert config["allowTrustedRiskSnapshots"] == trusted
            ready = check("GET", "/api/v1/ready")
            assert ready["capabilities"]["allocationRecommendations"]["operational"]
            body = fixture_request(demo=True)
            before = copy.deepcopy(body)
            result = check("POST", "/api/v1/allocation/batch", json=body)
            assert result["snapshotMetadata"]["containsDemoData"] and result["planningOnly"]
            summary = result["resourceSummaries"][0]
            assert summary["totalRecommendedAllocation"] == (150 if trusted else 0)
            assert all(line["planningOnly"] for line in result["recommendations"])
            single = copy.deepcopy(body)
            single["resourceType"] = single.pop("resourceTypes")[0]
            single_result = check("POST", "/api/v1/allocation/recommend", json=single)
            assert single_result["recommendations"] == result["recommendations"]
            proposed = copy.deepcopy(body)
            proposed["proposedAllocations"] = [
                dict(
                    shelterId="SH-000",
                    collectionCentreId="CC-000",
                    resourceType="BLANKET",
                    quantity=80,
                    requirementVersion=1,
                    inventoryVersion=1,
                )
            ] * 2
            validation = check("POST", "/api/v1/allocation/validate", json=proposed)
            assert not validation["valid"]
            codes = {v["code"] for v in validation["violations"]}
            assert {
                "PLANNING_ONLY",
                "AGGREGATE_STOCK_EXCEEDED",
                "AGGREGATE_DEMAND_EXCEEDED",
            }.issubset(codes)
            stale = copy.deepcopy(body)
            stale["snapshotGeneratedAt"] = (FIXTURE_TIME - timedelta(seconds=901)).isoformat()
            assert not check("POST", "/api/v1/allocation/batch", json=stale)["recommendations"]
            invalid = copy.deepcopy(body)
            invalid["shelters"][0]["lat"] = None
            check("POST", "/api/v1/allocation/batch", 422, json=invalid)
            invalid = copy.deepcopy(body)
            invalid["inventory"].append(invalid["inventory"][0])
            check("POST", "/api/v1/allocation/batch", 422, json=invalid)
            check("POST", "/api/v1/allocation/recommend", 422, json={})
            check(
                "POST",
                "/api/v1/allocation/batch",
                400,
                content="{",
                headers={"Content-Type": "application/json"},
            )
            assert body == before
    finally:
        server.should_exit = True
        thread.join(timeout=10)
        listener.close()
        if thread.is_alive():
            raise RuntimeError("Allocation HTTP smoke server did not stop")
    return checked


def main() -> None:
    results = {str(trusted): smoke(trusted) for trusted in (False, True)}
    print(
        json.dumps(
            dict(
                port=8002,
                fixtureOnly=True,
                liveWeatherVerified=False,
                actualInventoryMutated=False,
                checksByTrustedSnapshotSetting=results,
                totalChecks=sum(results.values()),
            ),
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
