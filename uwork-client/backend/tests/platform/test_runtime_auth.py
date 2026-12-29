"""运行时认证状态、票据门与网关令牌解析（Q12；§7.1.1）。"""

from __future__ import annotations

import asyncio
import sqlite3

import httpx
import pytest
from agentscope.message import Msg, TextBlock
from fastapi import HTTPException

from uwork_kernel.assembly.app import build_app
from uwork_kernel.model.gateway import GatewayChatModel, GatewayCredential
from uwork_kernel.model.guard import DiagnosticsQueue, DiagnosticsUploader
from uwork_kernel.platform.identity import sign_ticket
from uwork_kernel.platform.runtime_auth import (
    GATEWAY_TOKEN_PLACEHOLDER,
    KERNEL_AUTH_INVALID,
    KERNEL_AUTH_UNAVAILABLE,
    RuntimeAuthInvalid,
    RuntimeAuthState,
)
from uwork_kernel.turn.ledger import CloudRoundUnavailable, RoundBilling

SECRET = b"runtime-auth-secret-0123456789ab"
ACCOUNT = "qz4m2xk7ab3c"


def test_from_env_reads_and_removes_kernel_credentials(monkeypatch):
    monkeypatch.setenv("UWORK_KERNEL_BEARER", "login-secret")
    monkeypatch.setenv("UWORK_GATEWAY_TOKEN", "gateway-secret")
    state = RuntimeAuthState.from_env()
    assert state.snapshot().login_token == "login-secret"
    assert state.snapshot().gateway_token == "gateway-secret"
    assert "UWORK_KERNEL_BEARER" not in __import__("os").environ
    assert "UWORK_GATEWAY_TOKEN" not in __import__("os").environ


def test_state_partial_and_atomic_update():
    state = RuntimeAuthState("login-a", "gateway-a")
    assert state.authorization() == "Bearer login-a"
    assert state.update(login_token="login-b") == 1
    assert state.snapshot().gateway_token == "gateway-a"
    assert state.update(gateway_token="gateway-b") == 2
    snapshot = state.snapshot()
    assert (snapshot.login_token, snapshot.gateway_token, snapshot.revision) == (
        "login-b", "gateway-b", 2
    )


@pytest.mark.parametrize(
    "payload",
    [{}, {"login_token": ""}, {"login_token": None}, {"login_token": 1},
     {"gateway_token": ""}, {"gateway_token": None}, {"gateway_token": []}],
)
def test_state_rejects_invalid_update(payload):
    state = RuntimeAuthState("login-a", "gateway-a")
    with pytest.raises(RuntimeAuthInvalid, match=KERNEL_AUTH_INVALID):
        state.update(**payload)
    assert state.snapshot().revision == 0
    assert state.snapshot().login_token == "login-a"


def _app(tmp_path, account_id: str | None, auth_state: RuntimeAuthState | None = None):
    return build_app(
        tmp_path / "data", secret=SECRET, server_url="http://127.0.0.1:1",
        account_id=account_id, auth_state=auth_state,
    )


async def _put(app, ticket: str | None, payload: dict):
    headers = {} if ticket is None else {"x-uwork-kernel-ticket": ticket}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://kernel",
        headers=headers, trust_env=False,
    ) as client:
        return await client.put("/v1/kernel/auth", json=payload)


def test_auth_endpoint_ticket_validation_and_atomic_response(tmp_path, monkeypatch):
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    state = RuntimeAuthState()
    app = _app(tmp_path, ACCOUNT, state)
    assert asyncio.run(_put(app, None, {"login_token": "x"})).status_code == 401
    other = sign_ticket(SECRET, "other-account1")
    assert asyncio.run(_put(app, other, {"login_token": "x"})).status_code == 401
    ticket = sign_ticket(SECRET, ACCOUNT)
    unknown = asyncio.run(_put(app, ticket, {"unknown": "x"}))
    assert unknown.status_code == 422
    assert unknown.json()["detail"]["code"] == KERNEL_AUTH_INVALID
    response = asyncio.run(_put(app, ticket, {
        "login_token": "login-secret", "gateway_token": "gateway-secret",
    }))
    assert response.status_code == 200
    assert response.json() == {"revision": 1}
    assert state.snapshot().login_token == "login-secret"
    assert state.snapshot().gateway_token == "gateway-secret"
    assert "secret" not in response.text


def test_auth_endpoint_unavailable_in_bootstrap(tmp_path):
    app = _app(tmp_path, None)
    response = asyncio.run(_put(app, sign_ticket(SECRET, ACCOUNT), {
        "login_token": "x",
    }))
    assert response.status_code == 401


def test_round_read_404_is_unavailable_not_proof_of_absence():
    transport = httpx.MockTransport(lambda _request: httpx.Response(404, json={}))
    billing = RoundBilling(
        "http://server", transport=transport,
        auth_state=RuntimeAuthState("login-a", "gateway-a"),
    )
    with pytest.raises(CloudRoundUnavailable, match="HTTP 404"):
        asyncio.run(billing.get_round("reply-a"))


def test_round_read_network_failure_remains_none():
    def unreachable(_request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("network down")

    billing = RoundBilling(
        "http://server", transport=httpx.MockTransport(unreachable),
        auth_state=RuntimeAuthState("login-a", "gateway-a"),
    )
    assert asyncio.run(billing.get_round("reply-a")) is None


def test_billing_and_diagnostics_share_runtime_state():
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, json={"ok": True})

    state = RuntimeAuthState("login-a", "gateway-a")
    transport = httpx.MockTransport(handler)
    billing = RoundBilling("http://server", transport=transport, auth_state=state)
    uploader = DiagnosticsUploader(
        DiagnosticsQueue(), "http://server", lambda: "device-a",
        state.authorization, transport=transport,
    )
    uploader._queue.append("param_ineffective", "model-a", "", "completed")
    asyncio.run(billing.precheck("reply-a", "session-a", "space-a", "model-a"))
    asyncio.run(uploader.flush())
    state.update(login_token="login-b")
    asyncio.run(billing.precheck("reply-b", "session-a", "space-a", "model-a"))
    assert [r.headers.get("authorization") for r in captured] == [
        "Bearer login-a", "Bearer login-a", "Bearer login-b",
    ]


def _model(captured: list[httpx.Request]):
    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, json={
            "id": "chatcmpl-a", "object": "chat.completion", "created": 1,
            "model": "model-a",
            "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"},
                         "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
        })

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    credential = GatewayCredential(
        api_key=GATEWAY_TOKEN_PLACEHOLDER, base_url="http://gateway/v1",
    )
    return GatewayChatModel(
        credential=credential, model="model-a", stream=False,
        client_kwargs={"http_client": client},
    )


def test_gateway_model_uses_runtime_token_and_freezes_instance(tmp_path, monkeypatch):
    from uwork_kernel.platform import runtime_auth as auth

    state = RuntimeAuthState("login-a", "gateway-a")
    monkeypatch.setattr(auth, "current", state)
    captured: list[httpx.Request] = []
    model = _model(captured)
    asyncio.run(model([Msg(name="user", role="user", content=[TextBlock(type="text", text="hi")])]))
    assert captured[0].headers["authorization"] == "Bearer gateway-a"
    assert GATEWAY_TOKEN_PLACEHOLDER not in captured[0].headers["authorization"]
    state.update(gateway_token="gateway-b")
    assert model.client.api_key == "gateway-a"
    new_model = _model(captured)
    assert new_model.client.api_key == "gateway-b"


def test_gateway_model_without_token_sends_no_request(monkeypatch):
    from uwork_kernel.platform import runtime_auth as auth

    monkeypatch.setattr(auth, "current", RuntimeAuthState())
    captured: list[httpx.Request] = []
    with pytest.raises(HTTPException) as exc:
        _model(captured)
    assert exc.value.status_code == 503
    assert exc.value.detail["code"] == KERNEL_AUTH_UNAVAILABLE
    assert captured == []


def test_fresh_app_does_not_inherit_previous_runtime_auth(tmp_path, monkeypatch):
    from uwork_kernel.platform import runtime_auth as auth

    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    monkeypatch.delenv("UWORK_KERNEL_BEARER", raising=False)
    monkeypatch.delenv("UWORK_GATEWAY_TOKEN", raising=False)
    state = RuntimeAuthState("login-a", "gateway-a")
    _app(tmp_path / "first", ACCOUNT, state)
    assert auth.current is state
    _app(tmp_path / "second", ACCOUNT)
    assert auth.current.snapshot().gateway_token is None
    with pytest.raises(HTTPException) as exc:
        _model([])
    assert exc.value.status_code == 503


def test_tokens_not_written_to_account_database(tmp_path, monkeypatch):
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data"))
    app = _app(tmp_path, ACCOUNT, RuntimeAuthState())
    ticket = sign_ticket(SECRET, ACCOUNT)
    async def scenario():
        async with app.router.lifespan_context(app):
            response = await _put(app, ticket, {
                "login_token": "login-secret", "gateway_token": "gateway-secret",
            })
            assert response.status_code == 200
            assert (await _put(app, ticket, {"gateway_token": "gateway-secret"})).status_code == 200
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://kernel",
                headers={"x-uwork-kernel-ticket": ticket}, trust_env=False,
            ) as client:
                agents = await client.get("/agent/")
                assert agents.status_code == 200

    asyncio.run(scenario())
    for path in (tmp_path / "data").rglob("*"):
        if path.is_file():
            data = path.read_bytes()
            assert b"login-secret" not in data
    engine = tmp_path / "data" / "accounts" / ACCOUNT / "engine.db"
    with sqlite3.connect(engine) as conn:
        tables = {row[0] for row in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        )}
    assert "credentials" in tables
    with sqlite3.connect(engine) as conn:
        rows = conn.execute("SELECT * FROM credentials").fetchall()
    assert b"login-secret" not in repr(rows).encode()
    assert b"gateway-secret" not in repr(rows).encode()
