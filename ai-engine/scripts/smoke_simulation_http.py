"""Real HTTP on 8002 with explicitly synthetic snapshots; no external calls."""

import copy
import json
import socket
import threading
import time

import httpx
import uvicorn

from app.core.config import Settings
from app.main import create_app
from scripts.simulation_fixture import demo_compare, scenario, simulation_baseline
from scripts.weather_fixture import SyntheticClock, synthetic_payload


def smoke(fetch_once: bool) -> dict[str, int | bool]:
    calls = []

    def transport(request):
        calls.append(request)
        payload = synthetic_payload()
        payload["hourly"]["apparent_temperature"] = [-2.5] * 96
        return httpx.Response(200, json=payload)

    application = create_app(
        Settings(
            _env_file=None,
            app_env="test",
            log_level="CRITICAL",
            weather_enabled=fetch_once,
            weather_max_retries=0,
            demand_config={"policies": [{"resourceType": "BLANKET", "perPerson": 1.0}]},
        ),
        weather_transport=httpx.MockTransport(transport) if fetch_once else None,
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
                raise RuntimeError("Simulation smoke server failed to start")
            time.sleep(0.02)
        with httpx.Client(base_url="http://127.0.0.1:8002", trust_env=False, timeout=15) as client:

            def check(method, path, expected=200, **kwargs):
                nonlocal checked
                response = client.request(method, path, **kwargs)
                assert response.status_code == expected, response.text
                assert (
                    response.headers["x-request-id"]
                    and response.headers["cache-control"] == "no-store"
                )
                checked += 1
                return response.json()["data"] if expected == 200 else response.json()

            config = check("GET", "/api/v1/simulation/config")
            assert len(config["supportedScenarioTypes"]) == 8
            assert check("GET", "/api/v1/ready")["capabilities"]["simulation"]["operational"]
            body = demo_compare()
            if fetch_once:
                body["baseline"].update(weatherMode="FETCH_ONCE", weatherSnapshots=[])
            before = copy.deepcopy(body)
            single = dict(baseline=body["baseline"], scenario=body["scenarios"][0])
            assert check("POST", "/api/v1/simulation/validate", json=single)["valid"]
            assert not calls  # validation never captures weather
            result = check("POST", "/api/v1/simulation/compare", json=body)
            assert len(result["scenarios"]) == 5
            assert result["simulationOnly"] and result["planningOnly"]
            assert not result["partial"] and result["preference"]["conditionalOnly"]
            assert {s["result"]["weatherSnapshotVersion"] for s in result["scenarios"]} == {
                result["weatherSnapshotVersion"]
            }
            assert len(calls) == (1 if fetch_once else 0)
            one = check("POST", "/api/v1/simulation/run", json=single)
            assert one["scenario"]["resourceMetrics"][0]["remainingUnmetDemand"] == 0
            assert one["scenario"]["recalculatedShelterIds"] == []
            exact = dict(baseline=simulation_baseline(), scenario=scenario())
            exact_result = check("POST", "/api/v1/simulation/run", json=exact)
            old, new = (
                exact_result["baseline"]["resourceMetrics"][0],
                exact_result["scenario"]["resourceMetrics"][0],
            )
            assert old["recommendedAllocation"] == 150 and old["remainingUnmetDemand"] == 90
            assert new["recommendedAllocation"] == 240 and new["unusedInventory"] == 10
            assert new["resourceCoveragePercentage"] - old["resourceCoveragePercentage"] == 37.5
            invalid = dict(
                baseline=simulation_baseline(),
                scenario=scenario("INVENTORY_REDUCTION", quantity=1_000_000),
            )
            assert not check("POST", "/api/v1/simulation/validate", json=invalid)["valid"]
            check("POST", "/api/v1/simulation/run", 422, json=invalid)
            partial = dict(baseline=simulation_baseline(), scenario=scenario())
            partial["baseline"]["weatherSnapshots"] = []
            assert check("POST", "/api/v1/simulation/run", json=partial)["scenario"][
                "manualReviewRequired"
            ]
            duplicate = copy.deepcopy(body)
            duplicate["scenarios"][1]["id"] = duplicate["scenarios"][0]["id"]
            check("POST", "/api/v1/simulation/compare", 422, json=duplicate)
            bad_coords = copy.deepcopy(single)
            bad_coords["baseline"]["shelters"][0]["lat"] = None
            check("POST", "/api/v1/simulation/run", 422, json=bad_coords)
            check("POST", "/api/v1/simulation/run", 422, json={})
            check(
                "POST",
                "/api/v1/simulation/run",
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
            raise RuntimeError("Simulation HTTP server did not stop")
    return dict(fetchOnceMode=fetch_once, httpChecks=checked, fixtureProviderCalls=len(calls))


def main() -> None:
    results = [smoke(mode) for mode in (False, True)]
    print(
        json.dumps(
            dict(
                port=8002,
                syntheticOnly=True,
                externalCalls=0,
                actualInventoryChanges=0,
                modes=results,
                totalHttpChecks=sum(int(row["httpChecks"]) for row in results),
            ),
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
