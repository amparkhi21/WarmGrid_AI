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
    args = parser.parse_args()
    config = Settings(
        _env_file=None,
        app_env="test",
        log_level="CRITICAL",
        bedrock_enabled=False,
        weather_enabled=False,
        cors_origins=["http://localhost:5173"],
    )
    application = create_app(config)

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
        print(
            json.dumps(
                {
                    "status": "passed",
                    "httpChecks": checked,
                    "bindAddress": "127.0.0.1",
                    "port": port,
                    "externalCalls": 0,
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
