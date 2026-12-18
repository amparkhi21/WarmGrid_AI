"""Actual Converse request shape with unsigned Stubber, no credentials or network."""

import asyncio
import threading

import boto3
import pytest
from botocore import UNSIGNED
from botocore.config import Config
from botocore.exceptions import (
    ClientError,
    ConnectTimeoutError,
    EndpointConnectionError,
    NoCredentialsError,
    PartialCredentialsError,
)
from botocore.stub import Stubber

from app.core.bedrock_config import GenerationError
from app.core.config import Settings
from app.integrations.bedrock import BedrockProvider, create_runtime_client
from app.prompts.system_prompts import SYSTEM_PROMPT


def settings(**kwargs):
    return Settings(_env_file=None, bedrock_enabled=True, bedrock_model_id="test.profile", **kwargs)


def response(**changes):
    body = dict(
        output=dict(message=dict(role="assistant", content=[dict(text='{"example":"plan"}')])),
        stopReason="end_turn",
        usage=dict(inputTokens=10, outputTokens=5, totalTokens=15),
        metrics=dict(latencyMs=1),
    )
    body.update(changes)
    return body


class StaticClient:
    def __init__(self, body=None, error=None):
        self.body = response() if body is None else body
        self.error, self.calls, self.closed = error, 0, False

    def converse(self, **kwargs):
        self.calls += 1
        if self.error:
            raise self.error
        return self.body

    def close(self):
        self.closed = True


@pytest.mark.parametrize(
    "model",
    [
        "test.model-v1:0",
        "test.profile",
        "arn:aws:bedrock:ap-south-1:123456789012:inference-profile/test",
    ],
)
async def test_real_boto3_converse_shape_with_stubber(model):
    config = settings()
    config.bedrock_model_id = model
    client = boto3.session.Session().client(
        "bedrock-runtime",
        region_name="ap-south-1",
        config=Config(signature_version=UNSIGNED),
    )
    with Stubber(client) as stub:
        stub.add_response(
            "converse",
            response(),
            dict(
                modelId=model,
                system=[dict(text=SYSTEM_PROMPT)],
                messages=[dict(role="user", content=[dict(text="safe-evidence")])],
                inferenceConfig=dict(maxTokens=500, temperature=0.2),
            ),
        )
        provider = BedrockProvider(config, factory=lambda: client, is_mock=True)
        try:
            result = await provider.generate("safe-evidence")
            assert result.text == '{"example":"plan"}' and result.usage.total_tokens == 15
            stub.assert_no_pending_responses()
        finally:
            await provider.close()


async def test_lazy_factory_initialization_and_client_reuse():
    mock = StaticClient()
    calls = []

    def factory():
        calls.append(threading.get_ident())
        return mock

    provider = BedrockProvider(settings(), factory=factory, is_mock=True)
    assert calls == []
    event_loop_thread = threading.get_ident()
    await asyncio.gather(provider.generate("first"), provider.generate("second"))
    assert len(calls) == 1 and calls[0] != event_loop_thread and mock.calls == 2
    await provider.close()
    assert mock.closed


async def test_disabled_provider_never_constructs_client():
    def forbidden():
        raise AssertionError("Client factory must remain lazy")

    provider = BedrockProvider(Settings(_env_file=None), factory=forbidden)
    with pytest.raises(GenerationError, match="BEDROCK_DISABLED"):
        await provider.generate("test")
    await provider.close()


async def test_context_limit_enforced_before_factory():
    provider = BedrockProvider(settings(bedrock_max_context_bytes=2048), factory=lambda: None)
    with pytest.raises(GenerationError, match="CONTEXT_LIMIT"):
        await provider.generate("x" * 2561)
    await provider.close()


@pytest.mark.parametrize(
    "body,code",
    [
        ({}, "PROVIDER_INCOMPLETE_OUTPUT"),
        (response(stopReason="max_tokens"), "PROVIDER_INCOMPLETE_OUTPUT"),
        (response(output={}), "MALFORMED_PROVIDER_RESPONSE"),
        (
            response(output=dict(message=dict(role="user", content=[dict(text="x")]))),
            "MALFORMED_PROVIDER_RESPONSE",
        ),
        (
            response(output=dict(message=dict(role="assistant", content=[]))),
            "MALFORMED_PROVIDER_RESPONSE",
        ),
        (
            response(output=dict(message=dict(role="assistant", content=[dict(toolUse={})]))),
            "MALFORMED_PROVIDER_RESPONSE",
        ),
        (
            response(output=dict(message=dict(role="assistant", content=[dict(text=2)]))),
            "MALFORMED_PROVIDER_RESPONSE",
        ),
        (
            response(output=dict(message=dict(role="assistant", content=[dict(text="x" * 16001)]))),
            "PROVIDER_OUTPUT_TOO_LARGE",
        ),
    ],
)
async def test_malformed_or_incomplete_sdk_output(body, code):
    provider = BedrockProvider(settings(), factory=lambda: StaticClient(body))
    try:
        with pytest.raises(GenerationError, match=code):
            await provider.generate("test")
    finally:
        await provider.close()


@pytest.mark.parametrize(
    "usage",
    [
        None,
        {},
        dict(inputTokens=-1, outputTokens=1, totalTokens=0),
        dict(inputTokens="10", outputTokens=5, totalTokens=15),
        dict(inputTokens=10, outputTokens=5, totalTokens=12),
    ],
)
async def test_invalid_usage_never_estimated(usage):
    provider = BedrockProvider(settings(), factory=lambda: StaticClient(response(usage=usage)))
    try:
        assert (await provider.generate("test")).usage is None
    finally:
        await provider.close()


@pytest.mark.parametrize(
    "error,reason",
    [
        (NoCredentialsError(), "CREDENTIALS_UNAVAILABLE"),
        (PartialCredentialsError(provider="test", cred_var="test"), "CREDENTIALS_UNAVAILABLE"),
        (ConnectTimeoutError(endpoint_url="https://example.invalid"), "PROVIDER_TIMEOUT"),
        (
            EndpointConnectionError(endpoint_url="https://example.invalid"),
            "PROVIDER_TRANSPORT_ERROR",
        ),
        (RuntimeError("SENSITIVE_DETAIL"), "PROVIDER_ERROR"),
        (
            ClientError(dict(Error=dict(Code="OtherError", Message="SECRET")), "Converse"),
            "PROVIDER_ERROR",
        ),
    ],
)
async def test_safe_provider_failure_codes(error, reason):
    provider = BedrockProvider(settings(), factory=lambda: StaticClient(error=error))
    try:
        with pytest.raises(GenerationError) as caught:
            await provider.generate("test")
        assert caught.value.code == reason and "SECRET" not in str(caught.value)
    finally:
        await provider.close()


@pytest.mark.parametrize("cancel", [False, True])
async def test_timeout_or_cancellation_keeps_concurrency_slot_until_worker_finishes(cancel):
    started, release = threading.Event(), threading.Event()

    class BlockingClient(StaticClient):
        def converse(self, **kwargs):
            started.set()
            release.wait(timeout=3)
            return super().converse(**kwargs)

    mock = BlockingClient()
    provider = BedrockProvider(
        settings(bedrock_max_concurrency=1, bedrock_timeout_seconds=0.05), factory=lambda: mock
    )
    try:
        first = asyncio.create_task(provider.generate("first"))
        assert await asyncio.to_thread(started.wait, 1)
        if cancel:
            first.cancel()
            with pytest.raises(asyncio.CancelledError):
                await first
        else:
            with pytest.raises(GenerationError, match="PROVIDER_TIMEOUT"):
                await first
        with pytest.raises(GenerationError, match="PROVIDER_BUSY"):
            await provider.generate("second")
        release.set()
        await provider.close()
        assert mock.calls == 1
        with pytest.raises(GenerationError, match="BEDROCK_DISABLED"):
            await provider.generate("closed")
    finally:
        release.set()
        await provider.close()


def test_runtime_client_uses_standard_chain_and_bounded_sdk_configuration(monkeypatch):
    seen = {}

    class Session:
        def client(self, service, **kwargs):
            seen.update(service=service, **kwargs)
            return StaticClient()

    monkeypatch.setattr(boto3.session, "Session", Session)
    create_runtime_client(settings(bedrock_max_retries=2))
    assert seen["service"] == "bedrock-runtime" and seen["region_name"] == "ap-south-1"
    assert not any("credential" in key or "access_key" in key for key in seen)
    config = seen["config"]
    assert config.retries == dict(mode="standard", total_max_attempts=3)
    assert config.read_timeout == config.connect_timeout == 15
    assert config.max_pool_connections == 3 and config.ignore_configured_endpoint_urls


def test_suite_guard_blocks_live_aws_transport():
    from botocore.httpsession import URLLib3Session

    with pytest.raises(AssertionError, match="Live AWS transport"):
        URLLib3Session().send(None)
