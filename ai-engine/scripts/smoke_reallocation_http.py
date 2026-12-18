"""Actual localhost:8002 advice/simulation checks, entirely synthetic and read-only."""

import copy
import json
import socket
import threading
import time

import httpx
import uvicorn

from app.core.config import Settings
from app.main import create_app
from scripts.reallocation_fixture import proposed_request, reallocation_snapshot, recommend_request
from scripts.weather_fixture import SyntheticClock, synthetic_payload


def smoke(fetch_once: bool) -> dict[str, int | bool]:
    calls = []

    def transport(request):
        calls.append(request)
        return httpx.Response(200, json=synthetic_payload())

    app = create_app(
        Settings(
            _env_file=None, log_level="CRITICAL", weather_enabled=fetch_once, weather_max_retries=0
        ),
        weather_clock=SyntheticClock(),
        weather_transport=httpx.MockTransport(transport) if fetch_once else None,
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
    server = uvicorn.Server(uvicorn.Config(app, log_level="critical", access_log=False, ws="none"))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
    thread.start()
    checked = 0
    try:
        deadline = time.monotonic() + 15
        while not server.started:
            if not thread.is_alive() or time.monotonic() > deadline:
                raise RuntimeError("Smoke server startup failed")
            time.sleep(0.02)
        with httpx.Client(base_url="http://127.0.0.1:8002", timeout=15, trust_env=False) as client:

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

            config = check("GET", "/api/v1/reallocation/config")
            assert config["config"]["weights"] == dict(risk=0.5, demand=0.3, proximity=0.2)
            assert check("GET", "/api/v1/ready")["capabilities"]["reallocationRecommendations"][
                "implemented"
            ]
            source = reallocation_snapshot()
            if fetch_once:
                source.update(weatherMode="FETCH_ONCE", weatherSnapshots=[])
            before = copy.deepcopy(source)
            result = check("POST", "/api/v1/reallocation/recommend", json=recommend_request(source))
            assert result["recommendationStatus"] == "REASSIGNMENT_RECOMMENDED"
            assert result["recommendedShelterId"] == "SH-001" and result["quantity"] == 50
            assert not result["grantsExecutionPermission"] and result["requiresAdminApproval"]
            assert result["distanceOrigin"]["kind"] == "UNAVAILABLE"
            assert set(result["proposedReassignment"]) == set(config["backendPayloadFields"])
            assert len(calls) == (1 if fetch_once else 0)
            proposed = dict(
                **recommend_request(source), proposedReassignment=result["proposedReassignment"]
            )
            assert check("POST", "/api/v1/reallocation/validate", json=proposed)["valid"]
            simulation = check("POST", "/api/v1/reallocation/simulate", json=proposed)
            assert simulation["valid"] and simulation["simulation"]["inventoryUnchanged"]
            assert (
                simulation["simulation"]["sourceCommitmentReleased"]
                == simulation["simulation"]["targetCommitmentAdded"]
                == 50
            )
            batch_source = reallocation_snapshot((0, 60), (50, 50))
            batch = check(
                "POST",
                "/api/v1/reallocation/batch",
                json=dict(snapshot=batch_source, deliveryIds=["DL-001", "DL-000"]),
            )
            assert (
                len([r for r in batch["recommendations"] if r["recommendedShelterId"] == "SH-001"])
                == 1
            )
            no_fit = check(
                "POST",
                "/api/v1/reallocation/recommend",
                json=recommend_request(reallocation_snapshot((0, 25, 25))),
            )
            assert (
                no_fit["recommendationStatus"] == "NO_ELIGIBLE_DESTINATION"
                and no_fit["proposedReassignment"] is None
            )
            same = check(
                "POST",
                "/api/v1/reallocation/recommend",
                json=recommend_request(reallocation_snapshot((100, 70))),
            )
            assert same["recommendationStatus"] == "RECONFIRM_CURRENT_DESTINATION"
            partial = check(
                "POST",
                "/api/v1/reallocation/recommend",
                json=recommend_request(reallocation_snapshot((20, 70))),
            )
            assert (
                partial["recommendationStatus"] == "MANUAL_REVIEW_REQUIRED" and partial["tradeOffs"]
            )
            failed = check(
                "POST",
                "/api/v1/reallocation/recommend",
                json=recommend_request(reallocation_snapshot(status="FAILED")),
            )
            assert "FAILED_REQUIRES_PHYSICAL_RETURN_WORKFLOW" in failed["reasons"]
            invalid = proposed_request()
            invalid["proposedReassignment"]["destinationRevision"] = 2
            assert not check("POST", "/api/v1/reallocation/validate", json=invalid)["valid"]
            invalid = recommend_request()
            invalid["snapshot"]["deliveries"][0]["quantity"] = 1.5
            check("POST", "/api/v1/reallocation/recommend", 422, json=invalid)
            check("POST", "/api/v1/reallocation/recommend", 422, json={})
            check(
                "POST",
                "/api/v1/reallocation/recommend",
                400,
                content="{",
                headers={"Content-Type": "application/json"},
            )
            assert source == before
    finally:
        server.should_exit = True
        thread.join(timeout=10)
        listener.close()
        if thread.is_alive():
            raise RuntimeError("Smoke server did not stop")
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
