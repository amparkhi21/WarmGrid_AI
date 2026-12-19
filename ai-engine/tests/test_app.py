import json
import logging
import socket
from uuid import UUID

import boto3
import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.logging import JsonFormatter
from app.main import create_app
from app.schemas.recommendations import RiskAssessmentInput


@pytest.mark.parametrize("path", ["/", "/api/v1/health"])
def test_health_contract(client: TestClient, path: str) -> None:
    response = client.get(path)
    assert response.status_code == 200
    assert response.json() == {
        "success": True,
        "message": "WarmGrid AI Engine is running",
        "data": {"service": "warmgrid-ai-engine", "status": "healthy", "version": "1.0.0"},
    }
    assert response.headers["cache-control"] == "no-store"


def test_startup_shutdown_and_unstarted_readiness() -> None:
    app = create_app(Settings(_env_file=None))
    assert app.state.ready is False
    with TestClient(app) as client:
        assert app.state.ready is True
        assert client.get("/api/v1/ready").json()["data"]["scope"] == "foundation"
    assert app.state.ready is False
    with TestClient(app, raise_server_exceptions=False) as client:
        app.state.ready = False
        response = client.get("/api/v1/ready")
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "NOT_READY"


def test_readiness_does_not_claim_ai_is_implemented(client: TestClient) -> None:
    response = client.get("/api/v1/ready")
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["dependenciesChecked"] is False
    assert data["capabilities"]["httpFoundation"]["operational"] is True
    assert data["capabilities"]["weatherIntelligence"] == {
        "configured": False,
        "implemented": True,
        "operational": False,
    }
    assert data["weatherProviderStatus"] == "disabled"
    assert data["capabilities"]["riskAssessment"] == {
        "configured": True,
        "implemented": True,
        "operational": False,
    }
    for feature in ("bedrockInference",):
        assert data["capabilities"][feature] == {
            "configured": False,
            "implemented": True,
            "operational": False,
        }


def test_enabled_flags_are_configuration_only_and_startup_is_offline(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def forbidden(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("External I/O or client initialization is forbidden")

    # Windows ProactorEventLoop needs its own local socketpair during startup.
    # Block outbound client APIs without blocking asyncio's internal wakeup pipe.
    monkeypatch.setattr(socket, "create_connection", forbidden)
    monkeypatch.setattr(boto3, "client", forbidden)
    monkeypatch.setattr(boto3, "resource", forbidden)
    monkeypatch.setattr(boto3.session.Session, "client", forbidden)
    monkeypatch.setattr(boto3.session.Session, "resource", forbidden)
    monkeypatch.setattr(httpx.Client, "request", forbidden)
    monkeypatch.setattr(httpx.AsyncClient, "request", forbidden)
    app = create_app(Settings(_env_file=None, bedrock_enabled=True,
                              bedrock_model_id="test.model", weather_enabled=True))
    with TestClient(app) as client:
        # The managed weather client is constructed without making any network requests.
        data = client.get("/api/v1/ready").json()["data"]
    for name in ("weatherIntelligence", "bedrockInference"):
        assert data["capabilities"][name] == {
            "configured": True,
            "implemented": True,
            "operational": False,
        }


def test_local_docs_and_openapi_only_advertise_implemented_endpoints(client: TestClient) -> None:
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert client.get(path).status_code == 200
    schema = client.get("/openapi.json").json()
    assert set(schema["paths"]) == {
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
    assert schema["info"]["version"] == "1.0.0"
    assert "Failure" in schema["components"]["schemas"]


def test_production_docs_are_disabled() -> None:
    with TestClient(create_app(Settings(_env_file=None, app_env="production"))) as client:
        for path in ("/docs", "/redoc", "/openapi.json"):
            assert client.get(path).status_code == 404


@pytest.mark.parametrize(
    "path,method,status,code",
    [
        ("/unknown", "GET", 404, "NOT_FOUND"),
        ("/api/v1/health", "POST", 405, "METHOD_NOT_ALLOWED"),
        ("/api/v1/recommendations", "POST", 404, "NOT_FOUND"),
    ],
)
def test_safe_http_errors(
    client: TestClient, path: str, method: str, status: int, code: str
) -> None:
    response = client.request(method, path)
    assert response.status_code == status
    assert response.json()["success"] is False
    assert response.json()["error"] == {"code": code, "requestId": response.headers["x-request-id"]}
    if status == 405:
        assert "GET" in response.headers["allow"]


def test_generated_and_forwarded_request_ids(client: TestClient) -> None:
    first = client.get("/").headers["x-request-id"]
    second = client.get("/").headers["x-request-id"]
    assert UUID(first).version == 4
    assert first != second
    assert (
        client.get("/", headers={"X-Request-ID": "backend.correlation-123"}).headers["x-request-id"]
        == "backend.correlation-123"
    )
    for value in ("a" * 129, "space here", "<script>", ""):
        assert UUID(client.get("/", headers={"X-Request-ID": value}).headers["x-request-id"])
    response = client.get("/", headers=[("X-Request-ID", "first"), ("X-Request-ID", "second")])
    assert UUID(response.headers["x-request-id"])


def test_errors_do_not_leak_exceptions_or_validation_input() -> None:
    app = create_app(Settings(_env_file=None, cors_origins=["http://localhost:5173"]))

    @app.get("/test-error")
    def broken() -> None:
        raise RuntimeError("SECRET-TOKEN password AWS backend-url private exception")

    @app.get("/test-http-error")
    def bad_request() -> None:
        raise HTTPException(400, detail="SECRET-TOKEN sensitive request contents")

    @app.post("/test-validation")
    def validated(body: RiskAssessmentInput) -> dict[str, bool]:
        return {"valid": bool(body.shelters)}

    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.get("/test-error", headers={"Origin": "http://localhost:5173"})
        assert response.status_code == 500
        assert response.headers["access-control-allow-origin"] == "http://localhost:5173"
        assert response.json()["error"]["code"] == "INTERNAL_SERVER_ERROR"
        bad = client.get("/test-http-error")
        assert bad.status_code == 400
        invalid = client.post("/test-validation", json={"password": "SECRET-TOKEN"})
        assert invalid.status_code == 422
        malformed = client.post(
            "/test-validation",
            content='{ "SECRET-TOKEN": ',
            headers={"Content-Type": "application/json"},
        )
        assert malformed.status_code == 400
        for item in (response, bad, invalid, malformed):
            assert "SECRET-TOKEN" not in item.text
            assert "traceback" not in item.text.lower()
            assert item.json()["error"]["requestId"] == item.headers["x-request-id"]


def test_cors_is_exact_and_preflight_uses_envelopes() -> None:
    app = create_app(Settings(_env_file=None, cors_origins=["http://localhost:5173"]))
    with TestClient(app) as client:
        assert client.get("/").status_code == 200  # backend call without Origin
        allowed = client.get("/", headers={"Origin": "http://localhost:5173"})
        assert allowed.headers["access-control-allow-origin"] == "http://localhost:5173"
        assert "access-control-allow-credentials" not in allowed.headers
        for origin in ("https://evil.example", "http://localhost:5173.evil.example", "null"):
            denied = client.get("/", headers={"Origin": origin})
            assert denied.status_code == 403
            assert "access-control-allow-origin" not in denied.headers
        headers = {"Origin": "http://localhost:5173", "Access-Control-Request-Method": "GET"}
        preflight = client.options("/api/v1/health", headers=headers)
        assert preflight.status_code == 200
        assert UUID(preflight.headers["x-request-id"])
        for extra in (
            {"Access-Control-Request-Method": "DELETE"},
            {"Access-Control-Request-Headers": "X-Secret"},
        ):
            bad = client.options("/", headers={**headers, **extra})
            assert bad.status_code == 400
            assert bad.json()["error"]["code"] == "INVALID_PREFLIGHT"


def test_logs_only_include_allowlisted_metadata() -> None:
    record = logging.LogRecord("test", logging.ERROR, "private.py", 1, "request_failed", (), None)
    record.request_id = "safe-id"
    record.status_code = 500
    record.duration_ms = 1.2
    record.authorization = "SECRET-TOKEN"
    record.body = {"password": "SECRET-TOKEN"}
    record.exc_info = (RuntimeError, RuntimeError("SECRET-TOKEN"), None)
    rendered = JsonFormatter().format(record)
    assert "SECRET-TOKEN" not in rendered
    payload = json.loads(rendered)
    assert payload["request_id"] == "safe-id"
    assert payload["duration_ms"] == 1.2


@pytest.mark.asyncio
async def test_asynchronous_application_transport() -> None:
    app = create_app(Settings(_env_file=None))
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client,
    ):
        assert (await client.get("/api/v1/ready")).status_code == 200
