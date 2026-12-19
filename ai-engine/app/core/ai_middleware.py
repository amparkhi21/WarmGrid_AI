"""Bound AI JSON bodies before parsing, including chunked bodies without Content-Length."""

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.exceptions import error_response


class AIRequestSizeMiddleware:
    def __init__(self, app: ASGIApp, max_bytes: int) -> None:
        self.app, self.max_bytes = app, max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not scope["path"].startswith("/api/v1/ai/"):
            await self.app(scope, receive, send)
            return
        lengths = [v for k, v in scope["headers"] if k.lower() == b"content-length"]
        if lengths and (len(lengths) != 1 or not lengths[0].isdigit()):
            await error_response(scope, 400, "INVALID_REQUEST", "Invalid request size")(
                scope, receive, send
            )
            return
        if lengths and len(lengths[0]) > 10:
            await error_response(
                scope, 413, "AI_REQUEST_TOO_LARGE", "AI request exceeds size limit"
            )(scope, receive, send)
            return
        size = int(lengths[0]) if lengths else 0
        messages: list[Message] = []
        received = 0
        while size <= self.max_bytes:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            received += len(message.get("body", b""))
            if received > self.max_bytes or len(messages) >= 1024:
                break
            messages.append(message)
            if not message.get("more_body", False):

                async def replay() -> Message:
                    return messages.pop(0) if messages else {"type": "http.disconnect"}

                await self.app(scope, replay, send)
                return
        await error_response(scope, 413, "AI_REQUEST_TOO_LARGE", "AI request exceeds size limit")(
            scope, receive, send
        )
