"""时间契约：官方/云端 naive 时间在 transport 边界一次性规范化为带时区 ISO8601。"""

from __future__ import annotations

import asyncio
from typing import Any

import httpx
import pytest
from fastapi import FastAPI

from uwork_kernel.platform.runtime_auth import RuntimeAuthState
from uwork_kernel.transport.client import OfficialClient
from uwork_kernel.transport.time import normalize_time, normalize_timestamps
from uwork_kernel.turn.ledger import RoundBilling

SECRET = b"time-contract-secret-0123456789"
ACCOUNT = "qz4m2xk7ab3c"


def test_normalize_time_naive_space_and_t_separator() -> None:
    assert normalize_time("2026-12-07 10:00:00") == "2026-12-07T10:00:00+00:00"
    assert normalize_time("2026-12-07T10:00:00.123456") == "2026-12-07T10:00:00.123456+00:00"


def test_normalize_time_keeps_aware_and_non_time_values() -> None:
    assert normalize_time("2026-12-07T10:00:00+08:00") == "2026-12-07T10:00:00+08:00"
    assert normalize_time("2026-12-07T10:00:00Z") == "2026-12-07T10:00:00Z"
    assert normalize_time("2026-12-07") == "2026-12-07"
    assert normalize_time("ok") == "ok"


def test_normalize_timestamps_walks_nested_values_by_key() -> None:
    payload: dict[str, Any] = {
        "updated_at": "2026-12-07 10:00:00",
        "sessions": [
            {"created_at": "2026-12-06T09:00:00", "name": "2026-12-05 08:00:00"},
        ],
        "note": "2026-12-05 08:00:00",
    }

    normalized = normalize_timestamps(payload)

    assert normalized["updated_at"] == "2026-12-07T10:00:00+00:00"
    assert normalized["sessions"][0]["created_at"] == "2026-12-06T09:00:00+00:00"
    assert normalized["sessions"][0]["name"] == "2026-12-05 08:00:00"
    assert normalized["note"] == "2026-12-05 08:00:00"


def test_official_client_normalizes_naive_timestamps() -> None:
    app = FastAPI()

    @app.get("/sessions/")
    async def sessions() -> dict[str, Any]:
        return {
            "sessions": [
                {"session_id": "s1", "updated_at": "2026-12-07T10:00:00", "name": "会话"}
            ]
        }

    client = OfficialClient(app, ACCOUNT, secret=SECRET)
    body = asyncio.run(client._request("GET", "/sessions/"))

    assert body["sessions"][0]["updated_at"] == "2026-12-07T10:00:00+00:00"


def test_cloud_round_read_normalizes_expires_at() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={
            "reply_id": "reply-a",
            "expires_at": "2026-12-07 10:00:00",
            "finished_at": None,
        })

    billing = RoundBilling(
        "http://server",
        transport=httpx.MockTransport(handler),
        auth_state=RuntimeAuthState("login-a", "gateway-a"),
    )
    body = asyncio.run(billing.get_round("reply-a"))

    assert body is not None
    assert body["expires_at"] == "2026-12-07T10:00:00+00:00"


@pytest.mark.parametrize("value", ["2026-12-07 10:00:00", "2026-12-07T10:00:00"])
def test_cloud_precheck_verdict_normalizes_expires_at(value: str) -> None:
    response = httpx.Response(
        201, json={"expires_at": value}, request=httpx.Request("POST", "http://server")
    )
    from uwork_kernel.turn.ledger import parse_precheck

    verdict = parse_precheck(response)

    assert verdict.expires_at == "2026-12-07T10:00:00+00:00"