"""会话中切换模型判据（Task 5 Phase B 迁移；US-CLI-29；§8.14 PATCH 例外）。

请求体只收 ``{model_id}``：配置由 ``ModelConfigResolver.resolve`` 生成，
agent_id 由内核从官方会话归属解析，凭证确保在内核内完成（renderer 不接触
credential config）。官方 PATCH 语义按 P-10b 核证（2026-11-23）：运行中
409「待应用」、会话不存在 404；服务层五态映射的分支矩阵见
test_chat_snapshot.py::test_model_switch_official_branch_mapping。

- 空闲切换成功：200＋回传 effective（下一轮显示实际生效值）；
- 会话不存在 404 not_found：本地状态不变——GET 会话仍是旧模型；
- 运行中 409：「待应用」语义，不自动重试；
- 未登记 BYOK 模型 404 not_found；
- 缺 model_id 在产品请求面即拒（422 FastAPI 请求校验）。
"""

from __future__ import annotations

import asyncio
import contextlib
import json
from pathlib import Path

import httpx
import pytest
from agentscope.app.message_bus import MessageBusKeys

from tests.support import official_probe as probe
from uwork_kernel.assembly.app import build_app
from uwork_kernel.platform.identity import sign_ticket

SECRET = b"t-c04-switch-secret-0123456789"
ACCOUNT = "qz4m2xk7ab3c"


def _config(credential_id: str, model: str = "gpt-other") -> dict:
    """官方会话初始配置（切换前的落位值，与产品请求体无关）。"""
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
    """空闲切换成功：model_id 解析后官方 PATCH 整对象替换；回传实际生效值。"""
    with _runtime(tmp_path, monkeypatch) as (client, _app, agent_id, session_id, _cred):
        response = client.patch(
            f"/v1/sessions/{session_id}/model",
            json={"model_id": "gpt-switched"},
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["status"] == "applied"
        assert "下一轮" in body["message"]
        assert body["effective"]["model"] == "gpt-switched"
        assert body["effective"]["type"] == "uwork_gateway_credential"
        assert "api_key" not in body["effective"]
        assert _current_model(client, agent_id, session_id) == "gpt-switched"


def _write_switch_user_hooks(tmp_path: Path, hooks: dict[str, object]) -> Path:
    account_dir = tmp_path / "data-root" / "accounts" / ACCOUNT
    path = account_dir / "hooks" / "hooks.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"hooks": hooks}, ensure_ascii=False), encoding="utf-8"
    )
    return account_dir / "hook-data"


_PRE_SWITCH_SCRIPT = (
    'input=$(cat)\n'
    'printf \'%s\\n\' "$input" >> "$HOOK_DATA/pre.log"\n'
    'case "$input" in\n'
    '  *\'"to_model":"gpt-blocked"\'*) '
    'printf \'%s\' \'{"decision":"deny","reason":"禁止切换"}\' ;;\n'
    'esac\n'
)
_POST_SWITCH_SCRIPT = (
    'input=$(cat)\n'
    'printf \'%s\\n\' "$input" >> "$HOOK_DATA/post.log"\n'
)


def test_model_switch_hooks_deny_and_post_observation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """PreModelSwitch deny 拒切换且不改状态；成功后 PostModelSwitch 观测（§3.20.8）。"""
    with _runtime(tmp_path, monkeypatch) as (client, _app, agent_id, session_id, _cred):
        data_dir = _write_switch_user_hooks(tmp_path, {
            "PreModelSwitch": [{"hooks": [{
                "type": "command", "command": _PRE_SWITCH_SCRIPT}]}],
            "PostModelSwitch": [{"hooks": [{
                "type": "command", "command": _POST_SWITCH_SCRIPT}]}],
        })
        denied = client.patch(
            f"/v1/sessions/{session_id}/model",
            json={"model_id": "gpt-blocked"},
        )
        assert denied.status_code == 403, denied.text
        denied_body = denied.json()
        assert denied_body["status"] == "denied"
        assert "禁止切换" in denied_body["message"]
        assert _current_model(client, agent_id, session_id) == "gpt-initial"
        assert not (data_dir / "post.log").exists()

        applied = client.patch(
            f"/v1/sessions/{session_id}/model",
            json={"model_id": "gpt-switched"},
        )
        assert applied.status_code == 200, applied.text
        assert _current_model(client, agent_id, session_id) == "gpt-switched"
        pre_events = [
            json.loads(line)
            for line in (data_dir / "pre.log").read_text(encoding="utf-8").splitlines()
        ]
        assert [item["hook_event_name"] for item in pre_events] == [
            "PreModelSwitch", "PreModelSwitch",
        ]
        assert pre_events[1]["from_model"] == "gpt-initial"
        assert pre_events[1]["to_model"] == "gpt-switched"
        post_events = [
            json.loads(line)
            for line in (data_dir / "post.log").read_text(encoding="utf-8").splitlines()
        ]
        assert [item["hook_event_name"] for item in post_events] == ["PostModelSwitch"]
        assert post_events[0]["from_model"] == "gpt-initial"
        assert post_events[0]["to_model"] == "gpt-switched"


def test_unknown_session_is_not_found_and_state_unchanged(tmp_path, monkeypatch):
    """会话不存在 404 not_found：本地状态不变——既有会话仍是旧模型。"""
    with _runtime(tmp_path, monkeypatch) as (client, _app, agent_id, session_id, _cred):
        response = client.patch(
            "/v1/sessions/ghost-session/model",
            json={"model_id": "gpt-switched"},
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
                        json={"model_id": "gpt-conflict"},
                    )

        response = asyncio.run(hold_then_patch())
        assert response.status_code == 409, response.text
        body = response.json()
        assert body["status"] == "conflict"
        assert "待应用" in body["message"]
        assert "不自动重试" in body["message"]
        assert _current_model(client, agent_id, session_id) == "gpt-initial"


def test_unregistered_byok_model_is_not_found(tmp_path, monkeypatch):
    """未登记 BYOK 模型：resolve 即拒绝，not_found，不动官方会话。"""
    with _runtime(tmp_path, monkeypatch) as (client, _app, agent_id, session_id, _cred):
        response = client.patch(
            f"/v1/sessions/{session_id}/model",
            json={"model_id": "byok:missing-model"},
        )
        assert response.status_code == 404, response.text
        assert response.json()["status"] == "not_found"
        assert _current_model(client, agent_id, session_id) == "gpt-initial"


def test_missing_model_id_rejected_before_resolve(tmp_path, monkeypatch):
    """缺 model_id：产品请求面即拒（422 请求校验），不解析配置。"""
    with _runtime(tmp_path, monkeypatch) as (client, _app, agent_id, session_id, _cred):
        response = client.patch(f"/v1/sessions/{session_id}/model", json={})
        assert response.status_code == 422, response.text
        assert _current_model(client, agent_id, session_id) == "gpt-initial"
