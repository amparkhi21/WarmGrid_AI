"""Lazy Converse adapter. SDK work and client construction stay off the event loop."""

import asyncio
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from dataclasses import dataclass
from threading import Lock
from typing import Any, Protocol

import boto3  # type: ignore[import-untyped]
from botocore.config import Config  # type: ignore[import-untyped]
from botocore.exceptions import (  # type: ignore[import-untyped]
    BotoCoreError,
    ClientError,
    ConnectTimeoutError,
    NoCredentialsError,
    PartialCredentialsError,
    ReadTimeoutError,
)

from app.core.bedrock_config import GenerationError
from app.core.config import Settings
from app.prompts.system_prompts import SYSTEM_PROMPT
from app.schemas.generative_ai import TokenUsage


@dataclass(frozen=True)
class ProviderResult:
    text: str
    usage: TokenUsage | None = None


class GenerationProvider(Protocol):
    is_mock: bool

    async def generate(self, prompt: str) -> ProviderResult: ...

    async def close(self) -> None: ...


class ConverseClient(Protocol):
    def converse(self, **kwargs: Any) -> dict[str, Any]: ...

    def close(self) -> None: ...


def create_runtime_client(settings: Settings) -> ConverseClient:
    # Standard credential chain only when an explicitly enabled request reaches here.
    # Ignore AWS_ENDPOINT_URL overrides: credentials/context must reach the AWS endpoint.
    return boto3.session.Session().client(  # type: ignore[no-any-return]
        "bedrock-runtime",
        region_name=settings.aws_region,
        config=Config(
            connect_timeout=settings.bedrock_timeout_seconds,
            read_timeout=settings.bedrock_timeout_seconds,
            retries={"mode": "standard", "total_max_attempts": settings.bedrock_max_retries + 1},
            max_pool_connections=settings.bedrock_max_concurrency,
            ignore_configured_endpoint_urls=True,
            parameter_validation=True,
        ),
    )


class BedrockProvider:
    is_mock = False

    def __init__(
        self,
        settings: Settings,
        *,
        factory: Callable[[], ConverseClient] | None = None,
        is_mock: bool = False,
    ) -> None:
        self.settings = settings
        self.factory = factory or (lambda: create_runtime_client(settings))
        self.is_mock = is_mock
        self._client: ConverseClient | None = None
        self._lock = Lock()
        self._pool = ThreadPoolExecutor(
            max_workers=settings.bedrock_max_concurrency, thread_name_prefix="warmgrid-converse"
        )
        self._slots = asyncio.Semaphore(settings.bedrock_max_concurrency)
        self._closed = False

    def _converse(self, prompt: str) -> ProviderResult:
        try:
            with self._lock:
                if self._client is None:
                    self._client = self.factory()
            response = self._client.converse(
                modelId=self.settings.bedrock_model_id,
                system=[{"text": SYSTEM_PROMPT}],
                messages=[{"role": "user", "content": [{"text": prompt}]}],
                inferenceConfig={
                    "maxTokens": self.settings.bedrock_max_tokens,
                    "temperature": self.settings.bedrock_temperature,
                },
            )
            if response.get("stopReason") != "end_turn":
                raise GenerationError("PROVIDER_INCOMPLETE_OUTPUT")
            message = response["output"]["message"]
            content = message["content"]
            if message["role"] != "assistant" or not isinstance(content, list) or len(content) != 1:
                raise GenerationError("MALFORMED_PROVIDER_RESPONSE")
            if set(content[0]) != {"text"} or not isinstance(content[0]["text"], str):
                raise GenerationError("MALFORMED_PROVIDER_RESPONSE")
            text = content[0]["text"]
            if len(text.encode("utf-8")) > self.settings.bedrock_max_tokens * 32:
                raise GenerationError("PROVIDER_OUTPUT_TOO_LARGE")
            reported = response.get("usage")
            usage = None
            if isinstance(reported, dict):
                with suppress(KeyError, ValueError):
                    usage = TokenUsage.model_validate(
                        {k: reported[k] for k in ("inputTokens", "outputTokens", "totalTokens")}
                    )
            return ProviderResult(text, usage)
        except GenerationError:
            raise
        except (NoCredentialsError, PartialCredentialsError):
            raise GenerationError("CREDENTIALS_UNAVAILABLE") from None
        except ClientError as error:
            code = error.response.get("Error", {}).get("Code", "")
            reason = {
                "AccessDeniedException": "ACCESS_DENIED",
                "ThrottlingException": "THROTTLED",
                "ModelNotReadyException": "MODEL_UNAVAILABLE",
                "ResourceNotFoundException": "MODEL_UNAVAILABLE",
                "ModelTimeoutException": "PROVIDER_TIMEOUT",
                "ServiceUnavailableException": "PROVIDER_UNAVAILABLE",
            }.get(code, "PROVIDER_ERROR")
            raise GenerationError(reason) from None
        except (KeyError, TypeError, IndexError):
            raise GenerationError("MALFORMED_PROVIDER_RESPONSE") from None
        except (ConnectTimeoutError, ReadTimeoutError):
            raise GenerationError("PROVIDER_TIMEOUT") from None
        except BotoCoreError:
            raise GenerationError("PROVIDER_TRANSPORT_ERROR") from None
        except Exception:
            raise GenerationError("PROVIDER_ERROR") from None

    async def generate(self, prompt: str) -> ProviderResult:
        if not self.settings.bedrock_enabled or self._closed:
            raise GenerationError("BEDROCK_DISABLED")
        if len(prompt.encode("utf-8")) > self.settings.bedrock_max_context_bytes + 512:
            raise GenerationError("CONTEXT_LIMIT")
        try:
            await asyncio.wait_for(
                self._slots.acquire(), timeout=min(0.1, self.settings.bedrock_timeout_seconds)
            )
        except TimeoutError:
            raise GenerationError("PROVIDER_BUSY") from None
        try:
            future = asyncio.get_running_loop().run_in_executor(self._pool, self._converse, prompt)
        except RuntimeError:
            self._slots.release()
            raise GenerationError("PROVIDER_UNAVAILABLE") from None

        def finished(done: asyncio.Future[ProviderResult]) -> None:
            self._slots.release()
            # Consume an exception even when the caller has already timed out/cancelled.
            if not done.cancelled():
                done.exception()

        future.add_done_callback(finished)
        try:
            # Keep the slot until the real worker finishes, including after caller cancellation.
            return await asyncio.wait_for(
                asyncio.shield(future), timeout=self.settings.bedrock_timeout_seconds
            )
        except TimeoutError:
            raise GenerationError("PROVIDER_TIMEOUT") from None

    async def close(self) -> None:
        self._closed = True
        await asyncio.to_thread(self._pool.shutdown, wait=True, cancel_futures=True)
        if self._client is not None:
            await asyncio.to_thread(self._client.close)
