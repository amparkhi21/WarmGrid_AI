"""Synthetic explanation requests built from the actual deterministic engine APIs."""

import json
from datetime import datetime
from pathlib import Path

import httpx
from botocore.exceptions import ClientError, NoCredentialsError, ReadTimeoutError
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from app.prompts.system_prompts import SYSTEM_PROMPT
from scripts.demand_fixture import synthetic_demand_request
from scripts.reallocation_fixture import recommend_request
from scripts.risk_fixture import synthetic_risk_request, synthetic_risk_weather
from scripts.simulation_fixture import scenario, simulation_baseline
from scripts.weather_fixture import FIXTURE_TIME, SyntheticClock


class MockConverseClient:
    """Explicit test double; never creates an AWS client or network connection."""

    def __init__(self, mode="success"):
        self.mode, self.calls, self.closed = mode, [], False

    def converse(self, **kwargs):
        self.calls.append(kwargs)
        assert kwargs["system"] == [{"text": SYSTEM_PROMPT}]
        if self.mode == "credentials":
            raise NoCredentialsError()
        if self.mode == "timeout":
            raise ReadTimeoutError(endpoint_url="https://example.invalid")
        if self.mode in {
            "AccessDeniedException",
            "ThrottlingException",
            "ResourceNotFoundException",
            "ModelNotReadyException",
            "ModelTimeoutException",
            "ServiceUnavailableException",
        }:
            raise ClientError(
                {"Error": {"Code": self.mode, "Message": "PRIVATE_PROVIDER_DETAIL"}}, "Converse"
            )
        context = json.loads(kwargs["messages"][0]["content"][0]["text"])["context"]
        ids = [row["evidenceId"] for row in context["evidence"]]
        action = next(a for a in context["allowedActions"] if a != "VERIFY_DATA")
        plan = dict(
            summaryEvidenceIds=ids[:2],
            keyFindingEvidenceIds=ids[:3],
            recommendations=[
                dict(action=action, evidenceIds=context["allowedActions"][action][:1])
            ],
        )
        if self.mode == "wrong_number":
            plan["summary"] = "99999 blankets have been delivered"
        if self.mode == "wrong_identifier":
            plan["summaryEvidenceIds"] = ["SH-FABRICATED"]
        text = "not JSON" if self.mode == "malformed" else json.dumps(plan)
        return dict(
            output=dict(message=dict(role="assistant", content=[dict(text=text)])),
            stopReason="end_turn",
            usage=dict(inputTokens=100, outputTokens=20, totalTokens=120),
        )

    def close(self):
        self.closed = True


def examples(now: datetime = FIXTURE_TIME) -> dict:
    def transport(request):
        payload = synthetic_risk_weather()
        return httpx.Response(200, json=payload)

    app = create_app(
        Settings(_env_file=None, weather_enabled=True, bedrock_enabled=False, log_level="CRITICAL"),
        weather_clock=SyntheticClock(now),
        weather_transport=httpx.MockTransport(transport),
    )
    with TestClient(app) as client:

        def calculate(path, body):
            response = client.post("/api/v1/" + path, json=body)
            assert response.status_code == 200, response.text
            return response.json()["data"]

        risk = calculate("risk/assess", synthetic_risk_request())
        demand = calculate("demand/estimate", synthetic_demand_request())
        simulation = calculate(
            "simulation/run",
            dict(
                baseline=simulation_baseline((160,), (100,)),
                scenario=scenario(),
            ),
        )
        reallocation = calculate("reallocation/recommend", recommend_request())
    shared = dict(organizationId="NGO-DEMO-001", synthetic=True)
    contexts = {
        "risk": dict(**shared, risks=[risk]),
        "demand": dict(**shared, demands=[demand]),
        "allocation": dict(**shared, allocation=simulation["baseline"]["allocation"]),
        "simulation": dict(**shared, simulation=simulation),
        "reallocation": dict(**shared, reallocation=reallocation),
    }
    output = {
        f"explain-{name}.json": dict(context=context, language="en")
        for name, context in contexts.items()
    }
    output["action-plan.json"] = dict(
        context=dict(**shared, risks=[risk], demands=[demand]),
        language="en",
    )
    for language, question in (
        ("en", "Why is SH-101 critical?"),
        ("hi", "SH-101 का जोखिम क्यों गंभीर है?"),
        ("hinglish", "SH-101 ka risk critical kyun hai?"),
    ):
        output[f"assistant-{language}.json"] = dict(
            context=contexts["risk"],
            language=language,
            question=question,
            history=[],
        )
    return output


def write_examples() -> None:
    destination = Path(__file__).resolve().parents[1] / "examples" / "generative-ai"
    destination.mkdir(parents=True, exist_ok=True)
    bodies = examples()
    for name, body in bodies.items():
        (destination / name).write_text(
            json.dumps(body, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
    print(json.dumps(dict(synthetic=True, files=list(bodies), externalCalls=0), indent=2))


if __name__ == "__main__":
    write_examples()
