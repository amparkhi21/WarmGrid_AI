"""Source whitelists, lossless facts, context bounds and closed output validation."""

import copy
import json
from datetime import timedelta

import pytest
from pydantic import ValidationError

from app.core.bedrock_config import AIInputError, GenerationError
from app.core.config import Settings, load_settings
from app.schemas.generative_ai import ExplanationContext
from app.services.context_builder import build_context
from app.services.fallback_service import DeterministicFallbackProvider
from app.services.generative_ai_service import GenerativeAIService
from app.services.response_validator import validate_plan
from scripts.weather_fixture import FIXTURE_TIME, SyntheticClock


def built(ai_examples, name="risk", **settings):
    source = ExplanationContext.model_validate(ai_examples[f"explain-{name}.json"]["context"])
    return build_context(source, name, Settings(_env_file=None, **settings), FIXTURE_TIME)


@pytest.mark.parametrize("name", ["risk", "demand", "allocation", "simulation", "reallocation"])
def test_context_is_bounded_deterministic_and_references_source(ai_examples, name):
    before = copy.deepcopy(ai_examples)
    context = built(ai_examples, name)
    assert context == built(ai_examples, name) and len(context.prompt_json.encode()) <= 12000
    assert context.synthetic and ai_examples == before
    for fact in context.facts():
        assert fact.source_path and fact.as_of == FIXTURE_TIME
    plan = DeterministicFallbackProvider().plan(context)
    assert validate_plan(plan.model_dump_json(), context) == plan


@pytest.mark.parametrize(
    "text",
    [
        "not JSON",
        "[]",
        "null",
        "{}",
        '{"summaryEvidenceIds":["F0001"],"summaryEvidenceIds":["F0002"]}',
        '{"summary":"999 delivered blankets"}',
    ],
)
def test_invalid_generated_schema_is_rejected(ai_examples, text):
    with pytest.raises(GenerationError, match="OUTPUT_VALIDATION_FAILED"):
        validate_plan(text, built(ai_examples))


@pytest.mark.parametrize(
    "mutation",
    [
        "unknown_fact",
        "unsupported_action",
        "wrong_action_fact",
        "omit_primary",
        "duplicate",
        "secret",
        "quantity",
    ],
)
def test_unsupported_claims_and_references_fail_closed(ai_examples, mutation):
    context = built(ai_examples)
    plan = DeterministicFallbackProvider().plan(context).model_dump(mode="json")
    if mutation == "unknown_fact":
        plan["keyFindingEvidenceIds"] = ["F9999"]
    elif mutation == "unsupported_action":
        plan["recommendations"][0]["action"] = "APPROVE_ALLOCATION"
    elif mutation == "wrong_action_fact":
        plan["recommendations"][0]["action"] = "REVIEW_REASSIGNMENT"
    elif mutation == "omit_primary":
        plan["summaryEvidenceIds"] = ["F0002"]
    elif mutation == "duplicate":
        plan["summaryEvidenceIds"] = ["F0001", "F0001"]
    else:
        plan[mutation] = "UNSUPPORTED"
    with pytest.raises(GenerationError, match="OUTPUT_VALIDATION_FAILED"):
        validate_plan(json.dumps(plan), context)


@pytest.mark.parametrize("limit", [2048, 4000, 12000, 64000])
def test_context_limits_keep_exact_large_integer(ai_examples, limit):
    body = copy.deepcopy(ai_examples["explain-demand.json"]["context"])
    body["demands"][0]["resources"][0]["currentNetDemand"] = 9007199254740991
    source = ExplanationContext.model_validate(body)
    context = build_context(
        source, "demand", Settings(_env_file=None, bedrock_max_context_bytes=limit), FIXTURE_TIME
    )
    assert context.facts()[0].value == 9007199254740991
    assert isinstance(context.facts()[0].value, int) and "9007199254740991" in context.prompt_json
    assert len(context.prompt_json.encode()) <= limit


@pytest.mark.parametrize(
    "name,invalid",
    [
        ("bedrock_enabled", "maybe"),
        ("bedrock_model_id", "https://bad.test?secret=x"),
        ("bedrock_max_tokens", 0),
        ("bedrock_max_tokens", 4097),
        ("bedrock_temperature", -0.1),
        ("bedrock_temperature", float("nan")),
        ("bedrock_timeout_seconds", 0),
        ("bedrock_max_retries", 4),
        ("bedrock_max_concurrency", 0),
        ("bedrock_max_context_bytes", 100),
        ("ai_max_history_messages", 7),
        ("ai_max_request_bytes", 1024),
        ("ai_default_language", "fr"),
    ],
)
def test_invalid_configuration_rejected(name, invalid):
    with pytest.raises(ValidationError):
        Settings(_env_file=None, **{name: invalid})


def test_enabled_bedrock_requires_model_and_safe_startup_error(monkeypatch):
    with pytest.raises(ValidationError):
        Settings(_env_file=None, bedrock_enabled=True)
    monkeypatch.setenv("BEDROCK_ENABLED", "true")
    with pytest.raises(RuntimeError) as caught:
        load_settings()
    assert "explicit model" not in str(caught.value)


@pytest.mark.parametrize(
    "kind", ["duplicate", "foreign_nested", "demand_risk_subject", "weather_subject"]
)
def test_source_integrity_checked_before_whitelisting(ai_examples, kind):
    body = copy.deepcopy(ai_examples["action-plan.json"]["context"])
    if kind == "duplicate":
        body["risks"] *= 2
    elif kind == "foreign_nested":
        body["demands"][0]["riskContext"]["organizationId"] = "FOREIGN"
    elif kind == "demand_risk_subject":
        body["demands"][0]["riskContext"]["shelterId"] = "OTHER"
    else:
        body["weatherSnapshots"] = [dict(shelterId="OTHER", weather=body["risks"][0]["weather"])]
    with pytest.raises(AIInputError):
        build_context(
            ExplanationContext.model_validate(body),
            "action-plan",
            Settings(_env_file=None),
            FIXTURE_TIME,
        )


def test_unknowns_future_time_and_missing_weather_remain_explicit(ai_examples):
    body = copy.deepcopy(ai_examples["explain-risk.json"]["context"])
    body["risks"][0].update(
        weather=None,
        riskScore=None,
        classification=None,
        calculatedAt=(FIXTURE_TIME + timedelta(hours=1)).isoformat(),
    )
    context = build_context(
        ExplanationContext.model_validate(body), "risk", Settings(_env_file=None), FIXTURE_TIME
    )
    assert context.facts()[0].value is None
    assert {"FUTURE_SOURCE", "INCOMPLETE"} <= set(context.notices)


async def test_unexpected_provider_error_is_safe_and_fallback(ai_examples):
    class Provider:
        is_mock = True

        async def generate(self, prompt):
            raise RuntimeError("NEVER_EXPOSE_PROVIDER_SECRET")

        async def close(self):
            pass

    from app.schemas.generative_ai import ExplanationRequest

    service = GenerativeAIService(
        Settings(_env_file=None, bedrock_enabled=True, bedrock_model_id="test.model"),
        Provider(),
        clock=SyntheticClock(),
    )
    result = await service.explain(
        ExplanationRequest.model_validate(ai_examples["explain-risk.json"]), "risk"
    )
    assert result.fallback_reason == "PROVIDER_ERROR" and "SECRET" not in result.model_dump_json()
    await service.close()
