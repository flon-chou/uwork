"""会话中切换模型判据（T-c04；US-CLI-29；§8.13/§9.3 PATCH 例外）。

官方 PATCH 语义按 P-10b 核证（2026-11-23）：``exclude_unset`` 部分更新＋
运行中 409＋校验失败 422；产品回传完整 ChatModelConfig 四字段全量
（type/credential_id/model/parameters＋model_class 默认 ""）为安全超集。

- 空闲切换成功：200＋回传 effective（下一轮显示实际生效值）；
- PATCH 失败（凭证不可见 404）：本地状态不变——GET 会话仍是旧模型；
- 运行中 409：「待应用」语义，不自动重试；
- 422 分支：校验失败文案，不复用冲突重试；
- 产品面四字段校验：缺 type 拒 422（FastAPI 请求校验）。
"""

from __future__ import annotations

import asyncio
import contextlib
from pathlib import Path

import httpx
import pytest
import test_official_execution_probe as probe
from agentscope.app.message_bus import MessageBusKeys

from uwork_kernel.app import build_app
from uwork_kernel.identity import sign_ticket

SECRET = b"t-c04-switch-secret-0123456789"
ACCOUNT = "qz4m2xk7ab3c"


def _config(credential_id: str, model: str = "gpt-other") -> dict:
    """完整 ChatModelConfig（四核心字段全量回传；安全超集）。"""
    return {
        "type": "openai_credential",
        "credential_id": credential_id,
        "model": model,
        "model_class": "",
        "parameters": {"thinking_enable": True},
    }


@contextlib.contextmanager
def _runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    app = build_app(
        tmp_path / "data-root",
        secret=SECRET,
        server_url="http://127.0.0.1:1",
        account_id=ACCOUNT,
    )
    server = probe._start_server(app)
    base = f"http://127.0.0.1:{probe._get_port(server)}"
    ticket = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}
    try:
        with httpx.Client(base_url=base, headers=ticket, trust_env=False, timeout=30) as c:
            cred = c.post(
                "/credential/",
                json={
                    "data": {
                        "type": "openai_credential",
                        "api_key": "sk-test",
                        "base_url": "http://127.0.0.1:9/v1",
                    }
                },
            )
            assert cred.status_code == 201, cred.text
            credential_id = cred.json()["credential_id"]
            agent = c.post("/agent/", json={"name": "switch-agent"})
            assert agent.status_code == 201, agent.text
            agent_id = agent.json()["agent_id"]
            session = c.post(
                "/sessions/",
                json={
                    "agent_id": agent_id,
                    "chat_model_config": _config(credential_id, "gpt-initial"),
                },
            )
            assert session.status_code == 201, session.text
            session_id = session.json()["session_id"]
            yield c, app, agent_id, session_id, credential_id
    finally:
        server.should_exit = True


def _current_model(client: httpx.Client, agent_id: str, session_id: str) -> str:
    detail = client.get("/sessions/", params={"agent_id": agent_id})
    assert detail.status_code == 200, detail.text
    body = detail.json()
    view = next(s for s in body["sessions"] if s["session"]["id"] == session_id)
    return view["session"]["config"]["chat_model_config"]["model"]


def test_idle_switch_applies_and_returns_effective(tmp_path, monkeypatch):
    """空闲切换成功：PATCH 回传完整配置；下一轮选择器显示实际生效值。"""
    with _runtime(tmp_path, monkeypatch) as (client, _app, agent_id, session_id, cred):
        response = client.patch(
            f"/v1/sessions/{session_id}/model",
            json={"agent_id": agent_id, "config": _config(cred, "gpt-switched")},
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["status"] == "applied"
        assert "下一轮" in body["message"]
        assert body["effective"]["model"] == "gpt-switched"
        assert body["effective"]["parameters"] == {"thinking_enable": True}
        assert _current_model(client, agent_id, session_id) == "gpt-switched"


def test_failed_switch_keeps_local_state_unchanged(tmp_path, monkeypatch):
    """PATCH 失败（凭证不可见 404）：本地状态不变——会话配置仍是旧模型。"""
    with _runtime(tmp_path, monkeypatch) as (client, _app, agent_id, session_id, _cred):
        response = client.patch(
            f"/v1/sessions/{session_id}/model",
            json={
                "agent_id": agent_id,
                "config": _config("cred-does-not-exist", "gpt-ghost"),
            },
        )
        assert response.status_code == 404, response.text
        body = response.json()
        assert body["status"] == "not_found"
        assert "切换未生效" in body["message"]
        assert _current_model(client, agent_id, session_id) == "gpt-initial"


def test_running_session_returns_409_pending_semantics(tmp_path, monkeypatch):
    """运行中 409：官方会话锁持有期间 PATCH →「待应用」语义，不自动重试。"""
    with _runtime(tmp_path, monkeypatch) as (client, app, agent_id, session_id, cred):
        bus = app.state.message_bus

        async def hold_then_patch() -> httpx.Response:
            async with bus.acquire_lock(MessageBusKeys.session_lock(session_id)):
                transport = httpx.ASGITransport(app=app)
                async with httpx.AsyncClient(
                    transport=transport,
                    base_url="http://kernel",
                    headers={"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)},
                    trust_env=False,
                ) as inner:
                    return await inner.patch(
                        f"/v1/sessions/{session_id}/model",
                        params={"agent_id": agent_id},
                        json={
                            "agent_id": agent_id,
                            "config": _config(cred, "gpt-conflict"),
                        },
                    )

        response = asyncio.run(hold_then_patch())
        assert response.status_code == 409, response.text
        body = response.json()
        assert body["status"] == "conflict"
        assert "待应用" in body["message"]
        assert "不自动重试" in body["message"]
        assert _current_model(client, agent_id, session_id) == "gpt-initial"


def test_validation_failure_422_uses_distinct_branch(tmp_path, monkeypatch):
    """422 校验失败：独立分支文案（非在途冲突），不复用冲突重试。"""
    with _runtime(tmp_path, monkeypatch) as (client, _app, agent_id, session_id, cred):
        response = client.patch(
            f"/v1/sessions/{session_id}/model",
            json={
                "agent_id": agent_id,
                "config": {
                    "type": "openai_credential",
                    "credential_id": cred,
                    "model": "gpt-bad",
                    "model_class": "",
                    "parameters": "not-a-dict",  # 官方 ChatModelConfig 校验拒
                },
            },
        )
        assert response.status_code == 422, response.text
        body = response.json()
        message = body.get("message") or str(body.get("detail"))
        assert "校验失败" in message or "切换未生效" in message
        assert _current_model(client, agent_id, session_id) == "gpt-initial"


def test_missing_type_rejected_before_forward(tmp_path, monkeypatch):
    """四字段必填：缺 type 在产品请求面即拒（422 请求校验）。"""
    with _runtime(tmp_path, monkeypatch) as (client, _app, agent_id, session_id, cred):
        response = client.patch(
            f"/v1/sessions/{session_id}/model",
            json={
                "agent_id": agent_id,
                "config": {
                    "credential_id": cred,
                    "model": "gpt-x",
                    "parameters": {},
                },
            },
        )
        assert response.status_code == 422, response.text
        assert _current_model(client, agent_id, session_id) == "gpt-initial"
