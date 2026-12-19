"""Actual loopback HTTP verification. Does not contact backend, AWS or DynamoDB."""

import argparse
import json
import socket
import sys
import threading
import time
from pathlib import Path
from uuid import UUID

import httpx
import uvicorn

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def main() -> None:
    from app.core.config import Settings
    from app.main import create_app

    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8002)
    parser.add_argument(
        "--weather-fixture", action="store_true", help="Explicit synthetic weather test"
    )
    args = parser.parse_args()
    config = Settings(
        _env_file=None,
        app_env="test",
        log_level="CRITICAL",
        bedrock_enabled=False,
        weather_enabled=args.weather_fixture,
        weather_max_retries=0,
        demand_config={"policies": [{"resourceType": "BLANKET", "perPerson": 1}]},
        cors_origins=["http://localhost:5173"],
    )
    transport = None
    clock = None
    if args.weather_fixture:
        from scripts.weather_fixture import SyntheticClock, synthetic_payload

        clock = SyntheticClock()

        def fixture(request: httpx.Request) -> httpx.Response:
            if float(request.url.params["latitude"]) == 3:
                return httpx.Response(503)
            payload = synthetic_payload()
            # Keep Phase 02 air-temperature checks and exercise the 90/80/75/90 risk case.
            payload["hourly"]["apparent_temperature"] = [-2.5] * 96
            return httpx.Response(200, json=payload)

        transport = httpx.MockTransport(fixture)
    application = create_app(config, weather_transport=transport, weather_clock=clock)

    @application.get("/__smoke/error", include_in_schema=False)
    def error_probe() -> None:
        # Exists only in this temporary test instance, never app.main:app.
        raise RuntimeError("SYNTHETIC-SECRET must never reach a response")

    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
    try:
        listener.bind(("127.0.0.1", args.port))
    except OSError:
        listener.close()
        raise SystemExit(
            f"Loopback port {args.port} is unavailable; existing listener untouched"
        ) from None
    listener.listen(128)
    port = listener.getsockname()[1]
    server = uvicorn.Server(
        uvicorn.Config(application, access_log=False, log_level="critical", ws="none")
    )
    thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
    thread.start()
    checked = 0
    try:
        deadline = time.monotonic() + 15
        while not server.started:
            if not thread.is_alive() or time.monotonic() > deadline:
                raise RuntimeError("Local smoke server did not start")
            time.sleep(0.02)
        with httpx.Client(
            base_url=f"http://127.0.0.1:{port}", trust_env=False, timeout=5
        ) as client:

            def check(
                method: str, path: str, expected: int = 200, **kwargs: object
            ) -> httpx.Response:
                nonlocal checked
                response = client.request(method, path, **kwargs)  # type: ignore[arg-type]
                assert response.status_code == expected, f"{method} {path}: {response.status_code}"
                assert response.headers["x-request-id"]
                checked += 1
                return response

            for path in ("/", "/api/v1/health"):
                response = check("GET", path)
                assert response.json()["data"]["status"] == "healthy"
            ready = check("GET", "/api/v1/ready").json()["data"]
            assert ready["scope"] == "foundation" and not ready["dependenciesChecked"]
            assert not ready["capabilities"]["bedrockInference"]["operational"]
            for path in ("/docs", "/redoc", "/openapi.json"):
                check("GET", path)
            assert set(check("GET", "/openapi.json").json()["paths"]) == {
                "/",
                "/api/v1/health",
                "/api/v1/ready",
                "/api/v1/weather/current",
                "/api/v1/weather/forecast",
                "/api/v1/weather/batch",
                "/api/v1/risk/assess",
                "/api/v1/risk/batch",
                "/api/v1/risk/rank",
                "/api/v1/risk/config",
                "/api/v1/demand/estimate",
                "/api/v1/demand/batch",
                "/api/v1/demand/forecast",
                "/api/v1/demand/summary",
                "/api/v1/demand/config",
                "/api/v1/allocation/config",
                "/api/v1/allocation/recommend",
                "/api/v1/allocation/batch",
                "/api/v1/allocation/validate",
                "/api/v1/simulation/config",
                "/api/v1/simulation/run",
                "/api/v1/simulation/compare",
                "/api/v1/simulation/validate",
                "/api/v1/reallocation/config",
                "/api/v1/reallocation/recommend",
                "/api/v1/reallocation/batch",
                "/api/v1/reallocation/validate",
                "/api/v1/reallocation/simulate",
        "/api/v1/ai/explain/risk",
        "/api/v1/ai/explain/demand",
        "/api/v1/ai/explain/allocation",
        "/api/v1/ai/explain/simulation",
        "/api/v1/ai/explain/reallocation",
        "/api/v1/ai/action-plan",
        "/api/v1/ai/assistant",
        "/api/v1/ai/capabilities",
            }
            check("GET", "/missing", 404)
            check("POST", "/api/v1/health", 405)
            check("POST", "/api/v1/recommendations", 404)
            correlated = check("GET", "/missing", 404, headers={"X-Request-ID": "smoke-8002"})
            assert correlated.json()["error"]["requestId"] == "smoke-8002"
            generated = check("GET", "/", headers={"X-Request-ID": "invalid id"})
            assert UUID(generated.headers["x-request-id"]).version == 4
            check("GET", "/", 403, headers={"Origin": "https://untrusted.example"})
            allowed = check("GET", "/", headers={"Origin": "http://localhost:5173"})
            assert allowed.headers["access-control-allow-origin"] == "http://localhost:5173"
            check(
                "OPTIONS",
                "/",
                headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "GET"},
            )
            invalid = check(
                "OPTIONS",
                "/",
                400,
                headers={
                    "Origin": "http://localhost:5173",
                    "Access-Control-Request-Method": "DELETE",
                },
            )
            assert invalid.json()["error"]["code"] == "INVALID_PREFLIGHT"
            failed = check("GET", "/__smoke/error", 500)
            assert "SYNTHETIC-SECRET" not in failed.text
            assert failed.json()["error"]["code"] == "INTERNAL_SERVER_ERROR"
            expected = 200 if args.weather_fixture else 503
            query = "latitude=28.6139&longitude=77.2090"
            current = check("GET", f"/api/v1/weather/current?{query}", expected)
            for hours in (24, 48):
                forecast = check("GET", f"/api/v1/weather/forecast?{query}&hours={hours}", expected)
                if args.weather_fixture:
                    data = forecast.json()["data"]
                    assert data["forecastHours"] == hours and data["coverage"]["complete"]
                    assert data["minimumTemperature"] == 2 and data["temperatureDrop"] == 8
                    assert data["source"] == "SYNTHETIC_FIXTURE" and data["isSynthetic"]
                else:
                    assert forecast.json()["error"]["code"] == "WEATHER_DISABLED"
            body = {
                "locations": [
                    {"shelterId": "SH-101", "latitude": 28.6139, "longitude": 77.2090},
                    {"shelterId": "SH-102", "latitude": 3.0, "longitude": 2.0},
                ],
                "hours": 24,
            }
            batch = check("POST", "/api/v1/weather/batch", expected, json=body)
            if args.weather_fixture:
                assert current.json()["data"]["isSynthetic"]
                data = batch.json()["data"]
                assert data["successfulCount"] == data["failedCount"] == 1 and data["partial"]
                assert [item["shelterId"] for item in data["results"]] == ["SH-101", "SH-102"]
            else:
                assert current.json()["error"]["code"] == "WEATHER_DISABLED"
            check("GET", "/api/v1/weather/current?latitude=91&longitude=0", 422)
            check("GET", f"/api/v1/weather/forecast?{query}&hours=12", 422)
            duplicate = {"locations": [body["locations"][0]] * 2}
            check("POST", "/api/v1/weather/batch", 422, json=duplicate)
            check(
                "POST",
                "/api/v1/weather/batch",
                400,
                content="{broken",
                headers={"Content-Type": "application/json"},
            )
            check(
                "OPTIONS",
                "/api/v1/weather/batch",
                headers={
                    "Origin": "http://localhost:5173",
                    "Access-Control-Request-Method": "POST",
                },
            )
            from scripts.risk_fixture import synthetic_risk_request, synthetic_shelter

            public_config = check("GET", "/api/v1/risk/config").json()["data"]
            assert public_config["weights"]["temperature"] == 0.35
            assert public_config["algorithmVersion"] == "winter-risk-v1.0.0"
            single_body = synthetic_risk_request()
            assessment = check("POST", "/api/v1/risk/assess", json=single_body).json()["data"]
            assert assessment["manualReviewRequired"] and assessment["advisoryOnly"]
            if args.weather_fixture:
                assert (
                    assessment["riskScore"] == 83.5 and assessment["classification"] == "CRITICAL"
                )
                assert assessment["weather"]["isSynthetic"] and assessment["provisional"]
            else:
                assert assessment["riskScore"] is None and assessment["classification"] is None
            risk_batch = {
                "organizationId": "NGO-DEMO-001",
                "confirmedIncoming": [],
                "hours": 24,
                "shelters": [synthetic_shelter("SH-101"), synthetic_shelter("SH-102", lat=3.0)],
            }
            risk_results = check("POST", "/api/v1/risk/batch", json=risk_batch).json()["data"]
            assert [item["shelterId"] for item in risk_results["results"]] == ["SH-101", "SH-102"]
            assert risk_results["scoredCount"] == (1 if args.weather_fixture else 0)
            ranking = check("POST", "/api/v1/risk/rank", json=risk_batch).json()["data"]
            assert ranking["ranked"] == [] and len(ranking["manualReview"]) == 2
            invalid_risk = synthetic_risk_request(shelter=synthetic_shelter(maxCapacity=0))
            check("POST", "/api/v1/risk/assess", 422, json=invalid_risk)
            duplicate_risk = dict(risk_batch, shelters=[risk_batch["shelters"][0]] * 2)
            check("POST", "/api/v1/risk/batch", 422, json=duplicate_risk)
            check(
                "POST",
                "/api/v1/risk/assess",
                422,
                json=synthetic_risk_request(weights={"temperature": 1}),
            )
            check(
                "POST",
                "/api/v1/risk/assess",
                400,
                content="{broken",
                headers={"Content-Type": "application/json"},
            )
            from scripts.demand_fixture import synthetic_demand_request, synthetic_projection

            demand_config = check("GET", "/api/v1/demand/config").json()["data"]
            assert demand_config["policies"][0]["perPerson"] == 1
            demand_body = synthetic_demand_request()
            current_demand = check("POST", "/api/v1/demand/estimate", json=demand_body).json()[
                "data"
            ]
            assert current_demand["resources"][0]["physicalShortage"] == 60
            assert current_demand["resources"][0]["currentNetDemand"] == 40
            projected_body = synthetic_demand_request(24)
            projected_body["projection"] = synthetic_projection()
            forecast_demand = check("POST", "/api/v1/demand/forecast", json=projected_body).json()[
                "data"
            ]
            assert forecast_demand["projectedOccupancy"] == 120
            assert forecast_demand["resources"][0]["projectedNetDemand"] == 60
            assert forecast_demand["resources"][0]["additionalProjectedDemand"] == 20
            demand_batch = {
                key: demand_body[key]
                for key in ("organizationId", "confirmedIncoming", "forecastHours", "asOf")
            }
            demand_batch["shelters"] = [
                demand_body["shelter"],
                dict(demand_body["shelter"], id="SH-102"),
            ]
            estimated = check("POST", "/api/v1/demand/batch", json=demand_batch).json()["data"]
            assert [item["shelterId"] for item in estimated["results"]] == ["SH-101", "SH-102"]
            summed = check("POST", "/api/v1/demand/summary", json=demand_batch).json()["data"]
            assert summed["totals"][0]["currentNetDemand"] == 100
            assert all(row["currentNetDemand"] == 0 for row in summed["totals"][1:])
            late_body = synthetic_demand_request(24)
            late_body["projection"] = synthetic_projection()
            late_body["confirmedIncoming"][0]["expectedArrivalAt"] = "2026-12-19T22:30:00Z"
            late = check("POST", "/api/v1/demand/forecast", json=late_body).json()["data"]
            assert late["resources"][0]["eligibleIncomingQuantity"] == 0
            assert late["resources"][0]["projectedNetDemand"] == 80
            check(
                "POST", "/api/v1/demand/forecast", 422, json=dict(projected_body, forecastHours=12)
            )
            check(
                "POST",
                "/api/v1/demand/batch",
                422,
                json=dict(demand_batch, shelters=[demand_body["shelter"]] * 2),
            )
            check("POST", "/api/v1/demand/estimate", 422, json=dict(demand_body, policies=[]))
        print(
            json.dumps(
                {
                    "status": "passed",
                    "httpChecks": checked,
                    "bindAddress": "127.0.0.1",
                    "port": port,
                    "externalCalls": 0,
                    "weatherMode": "SYNTHETIC_FIXTURE" if args.weather_fixture else "disabled",
                }
            )
        )
    finally:
        server.should_exit = True
        thread.join(timeout=10)
        listener.close()
        if thread.is_alive():
            raise RuntimeError("Smoke listener failed to shut down")


if __name__ == "__main__":
    main()
