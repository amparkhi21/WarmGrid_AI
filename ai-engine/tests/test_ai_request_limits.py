"""ASGI body bounds apply before JSON parsing, without trusting Content-Length."""

import pytest

from app.core.ai_middleware import AIRequestSizeMiddleware


async def invoke(headers=(), chunks=(), path="/api/v1/ai/assistant"):
    sent, passed = [], []
    events = list(chunks) or [dict(type="http.request", body=b"", more_body=False)]

    async def receive():
        return events.pop(0) if events else dict(type="http.disconnect")

    async def send(message):
        sent.append(message)

    async def app(scope, receive, send):
        message = await receive()
        passed.append(message)
        if message.get("more_body"):
            passed.append(await receive())
        await receive()  # Replay exhausts safely.
        await send(dict(type="http.response.start", status=204, headers=[]))
        await send(dict(type="http.response.body", body=b""))

    await AIRequestSizeMiddleware(app, max_bytes=8)(
        dict(type="http", path=path, headers=list(headers), state=dict(request_id="limit-test")),
        receive,
        send,
    )
    status = next((m["status"] for m in sent if m["type"] == "http.response.start"), None)
    return status, passed, sent


@pytest.mark.parametrize(
    "headers,status",
    [
        ([(b"content-length", b"9")], 413),
        ([(b"content-length", b"9" * 10000)], 413),
        ([(b"content-length", b"bad")], 400),
        ([(b"content-length", b"1"), (b"content-length", b"1")], 400),
    ],
)
async def test_invalid_or_oversize_content_length(headers, status):
    actual, passed, sent = await invoke(headers)
    assert actual == status and not passed
    assert b"limit-test" in sent[-1]["body"]


@pytest.mark.parametrize("length", [None, b"1"])
async def test_chunked_or_underreported_request_is_still_bounded(length):
    headers = [] if length is None else [(b"content-length", length)]
    status, passed, _ = await invoke(
        headers,
        [
            dict(type="http.request", body=b"12345", more_body=True),
            dict(type="http.request", body=b"6789", more_body=False),
        ],
    )
    assert status == 413 and not passed


async def test_valid_chunked_body_replayed_without_changes():
    chunks = [
        dict(type="http.request", body=b"1234", more_body=True),
        dict(type="http.request", body=b"5678", more_body=False),
    ]
    status, passed, _ = await invoke(chunks=chunks)
    assert status == 204 and passed == chunks


async def test_disconnect_exits_without_inference():
    status, passed, sent = await invoke(chunks=[dict(type="http.disconnect")])
    assert status is None and not passed and not sent


async def test_empty_chunk_flood_is_bounded():
    status, passed, _ = await invoke(
        chunks=[dict(type="http.request", body=b"", more_body=True)] * 1025
    )
    assert status == 413 and not passed


async def test_prior_endpoints_are_not_subject_to_new_ai_body_cap():
    status, passed, _ = await invoke(
        headers=[(b"content-length", b"9999")], path="/api/v1/simulation/run"
    )
    assert status == 204 and passed
