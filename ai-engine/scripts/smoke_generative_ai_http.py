"""Real localhost HTTP verification; Bedrock success/failures are explicitly mocked."""

import copy
import json
import socket
import threading
import time

import httpx
import uvicorn

from app.core.config import Settings
from app.integrations.bedrock import BedrockProvider
from app.main import create_app
from scripts.generative_ai_fixture import MockConverseClient, examples
from scripts.weather_fixture import SyntheticClock


def smoke(mode, bodies):
    enabled = mode != "disabled"
    settings = Settings(
        _env_file=None,
        log_level="CRITICAL",
        bedrock_enabled=enabled,
        bedrock_model_id="test.model" if enabled else "",
    )
    mock = MockConverseClient(mode)
    provider = BedrockProvider(settings, factory=lambda: mock, is_mock=True) if enabled else None
    app = create_app(settings, generative_provider=provider, weather_clock=SyntheticClock())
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
    thread = threading.Thread(target=server.run, kwargs=dict(sockets=[listener]), daemon=True)
    thread.start()
    checks = 0
    before = copy.deepcopy(bodies)
    try:
        deadline = time.monotonic() + 15
        while not server.started:
            if not thread.is_alive() or time.monotonic() > deadline:
                raise RuntimeError("Smoke listener startup failed")
            time.sleep(0.02)
        with httpx.Client(base_url="http://127.0.0.1:8002", timeout=15, trust_env=False) as client:

            def check(method, path, expected=200, **kwargs):
                nonlocal checks
                response = client.request(method, "/api/v1/ai/" + path, **kwargs)
                assert response.status_code == expected, response.text
                assert response.headers["cache-control"] == "no-store"
                assert response.headers["x-request-id"]
                checks += 1
                return response.json().get("data", response.json())

            caps = check("GET", "capabilities")
            assert not caps["liveAwsVerified"] and caps["bedrockEnabled"] == enabled
            for name, body in bodies.items():
                path = (
                    "explain/" + name.removeprefix("explain-").removesuffix(".json")
                    if name.startswith("explain-")
                    else "assistant"
                    if name.startswith("assistant")
                    else "action-plan"
                )
                data = check("POST", path, json=body)
                expected_mode = "BEDROCK" if mode == "success" else "DETERMINISTIC_FALLBACK"
                assert data["generationMode"] == expected_mode
                assert data["providerExecution"] == ("MOCKED" if enabled else "NOT_CALLED")
                assert data["language"] == body["language"] and data["facts"]
                assert not data["grantsExecutionPermission"] and data["requiresHumanApproval"]
            required = check(
                "POST",
                "assistant",
                json=dict(
                    bodies["assistant-en.json"],
                    question="What happens if 100 blankets are donated?",
                ),
            )
            assert (
                required["requiresStructuredInputs"]
                and required["providerExecution"] == "NOT_CALLED"
            )
            check("POST", "assistant", 422, json=dict(bodies["assistant-en.json"], language="fr"))
            check("POST", "assistant", 422, json=dict(bodies["assistant-en.json"], question=""))
            check(
                "POST", "assistant", 400, content="{", headers={"Content-Type": "application/json"}
            )
            check("POST", "assistant", 413, content="x" * (settings.ai_max_request_bytes + 1))
        assert before == bodies
    finally:
        server.should_exit = True
        thread.join(timeout=10)
        listener.close()
        if thread.is_alive():
            raise RuntimeError("Smoke listener failed to stop")
    return dict(mode=mode, httpChecks=checks, mockConverseCalls=len(mock.calls))


def main():
    bodies = examples()
    results = [
        smoke(mode, bodies)
        for mode in ("disabled", "success", "AccessDeniedException", "wrong_number")
    ]
    print(
        json.dumps(
            dict(
                bind="127.0.0.1:8002",
                modes=results,
                totalHttpChecks=sum(r["httpChecks"] for r in results),
                liveAwsCalls=0,
                externalCalls=0,
                verification="MOCKED_ONLY",
            ),
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
