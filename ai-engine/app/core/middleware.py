"""Pure ASGI middleware keeps correlation and CORS on errors/preflight too."""

import re
from time import perf_counter
from uuid import uuid4

from starlette.datastructures import Headers, MutableHeaders
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.exceptions import error_response, internal_error_response
from app.core.logging import get_logger

REQUEST_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", re.ASCII)


class RequestContextMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        supplied = [value for key, value in scope["headers"] if key.lower() == b"x-request-id"]
        candidate = supplied[0].decode("latin-1") if len(supplied) == 1 else ""
        request_id = candidate if REQUEST_ID.fullmatch(candidate) else str(uuid4())
        scope.setdefault("state", {})["request_id"] = request_id
        # Inner CORS preflight callbacks also receive the normalized correlation ID.
        scope["headers"] = [
            (key, value) for key, value in scope["headers"] if key.lower() != b"x-request-id"
        ] + [(b"x-request-id", request_id.encode("ascii"))]
        start = perf_counter()
        status = 500

        async def send_with_id(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                headers = MutableHeaders(scope=message)
                headers["X-Request-ID"] = request_id
                headers["Cache-Control"] = "no-store"
                headers["X-Content-Type-Options"] = "nosniff"
            await send(message)

        try:
            await self.app(scope, receive, send_with_id)
        finally:
            get_logger().info(
                "request_completed",
                extra={
                    "request_id": request_id,
                    "method": scope["method"],
                    "status_code": status,
                    "duration_ms": round((perf_counter() - start) * 1000, 3),
                },
            )


class ErrorBoundaryMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = False

        async def track_start(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, receive, track_start)
        except Exception:
            if started:
                # A streaming response cannot be replaced after headers were sent.
                raise
            await internal_error_response(scope)(scope, receive, send)


class SafeCORSMiddleware(CORSMiddleware):
    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            origins = [v.decode("latin-1") for k, v in scope["headers"] if k.lower() == b"origin"]
            if origins and (len(origins) != 1 or not self.is_allowed_origin(origins[0])):
                response = error_response(scope, 403, "CORS_ORIGIN_DENIED", "Origin is not allowed")
                response.headers["Vary"] = "Origin"
                await response(scope, receive, send)
                return
        await super().__call__(scope, receive, send)

    def preflight_response(self, request_headers: Headers) -> Response:
        response = super().preflight_response(request_headers)
        if response.status_code == 400:
            scope: Scope = {"state": {"request_id": request_headers["x-request-id"]}}
            normalized = error_response(scope, 400, "INVALID_PREFLIGHT", "Invalid CORS preflight")
            for name, value in response.headers.items():
                if name.lower().startswith("access-control-") or name.lower() == "vary":
                    normalized.headers[name] = value
            return normalized
        return response
