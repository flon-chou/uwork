"""打断当前轮判据（T-a07；US-CLI-53；§8.13 interrupt 行；Task 6 R-19 收口）。

产品面 ``POST /v1/chat/{session_id}/interrupt`` 已重写为官方 interrupt＋
``RoundCloseCoordinator`` 单一收口（不再直写旧 pending ``status`` 列），返回
200＋安全摘要（reply_id/run_state）；本测同时覆盖两条驱动路径：

- 内核端点路径（R-19 收口验证）：经 ``POST /v1/chat/send`` 真实建 pending 后
  打产品面 interrupt，断言 200＋``run_state=terminal``＋outbox 恰一行、重复
  打断幂等；
- 官方端点回归路径：``POST /sessions/{id}/interrupt``（202 透传官方
  ``ChatService.interrupt``）触发 REPLY_END 后由计费中间件经 coordinator
  收敛，断言不变。

两路径共同契约：

- pending 行 ``run_state`` 迁 ``terminal``（close_finished_reason=interrupted）、
  ``local_version`` 递增；
- ``business_settle_outbox`` 恰一行、payload ``finished_reason=interrupted``
  （打断不产生空正文错误码，与 ``EMPTY_ASSISTANT_OUTPUT`` 区分）；
- 竞态重复打断幂等：不重复落结算行；
- 打断后同会话可发新轮（send 新 client_message_id→新 reply_id 正常完成）；
- 空闲会话打断：官方幂等 no-op（202），无新 pending。

计费链路：真起进程内内核＋仿真上游（OpenAI 凭证直连）；云端计费端点由本
测假云服务应答（预检登记/逐调用放行/轮读 closed/close 收账），使轮成为
billable 且预检 accepted——interrupt 收尾经 RoundCloseCoordinator 走
「terminal＋settle outbox」完整路径。
"""

from __future__ import annotations

import asyncio
import json
import sqlite3
import time
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse

from tests.support import official_probe as probe
from uwork_kernel.assembly.app import build_app
from uwork_kernel.platform.identity import sign_ticket
from uwork_kernel.space.manager import SpaceWorkspaceManager

SECRET = b"t-a07-interrupt-secret-01234567"
ACCOUNT = "qz4m2xk7ab3c"
DEVICE_ID = "interruptdev01"


def _slow_fake_upstream() -> FastAPI:
    """慢速流式上游：首响慢流（留打断窗口），末帧带 usage。"""

    app = FastAPI()
    calls: list[dict] = []
    app.state.calls = calls

    @app.post("/v1/chat/completions")
    async def completions(request: Request) -> StreamingResponse:
        calls.append({"body": await request.json()})

        async def sse() -> AsyncIterator[bytes]:
            for _ in range(30):  # 慢流：约 9s 窗口供打断
                await asyncio.sleep(0.3)
                chunk = {
                    "id": "chatcmpl-slow",
                    "object": "chat.completion.chunk",
                    "created": 0,
                    "model": "probe-small",
                    "choices": [
                        {"index": 0, "delta": {"content": "段落。"}}
                    ],
                }
                yield f"data: {json.dumps(chunk)}\n\n".encode()
            done = {
                "id": "chatcmpl-slow",
                "object": "chat.completion.chunk",
                "created": 0,
                "model": "probe-small",
                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
            }
            yield f"data: {json.dumps(done)}\n\n".encode()
            yield b"data: [DONE]\n\n"

        return StreamingResponse(sse(), media_type="text/event-stream")

    return app


def _fake_billing_cloud() -> FastAPI:
    """假云端计费面：预检登记/逐调用放行/轮读 closed/close 收账（测试夹具）。"""

    app = FastAPI()
    calls: list[dict] = []
    app.state.calls = calls

    @app.get("/api/v1/model-defaults")
    async def model_defaults() -> dict:
        return {
            "version": 1,
            "memory_model_id": "qwen3.8-flash",
            "embedding_model_id": "openai/text-embedding-3-small",
            "updated_at": None,
        }

    @app.post("/api/v1/billing/rounds")
    async def precheck(request: Request) -> dict:
        calls.append({"kind": "precheck", "body": await request.json()})
        return {"state_version": 1}

    @app.post("/api/v1/billing/rounds/{reply_id}/checkpoint")
    async def checkpoint(reply_id: str) -> dict:
        calls.append({"kind": "checkpoint", "reply_id": reply_id})
        return {"should_stop": False}

    @app.get("/api/v1/me/billing/rounds/{reply_id}")
    async def read_round(reply_id: str) -> dict:
        calls.append({"kind": "read", "reply_id": reply_id})
        return {"status": "closed", "state_version": 1}

    @app.post("/api/v1/billing/rounds/{reply_id}/execution-state")
    async def execution_state(reply_id: str, request: Request) -> dict:
        calls.append({"kind": "execution", "reply_id": reply_id})
        return {}

    @app.post("/api/v1/billing/rounds/{reply_id}/close")
    async def close(reply_id: str, request: Request) -> dict:
        calls.append({"kind": "close", "reply_id": reply_id})
        return {}

    return app


from collections.abc import AsyncIterator  # noqa: E402


def _pending_rows(db_path: Path, session_id: str) -> list[dict]:
    with sqlite3.connect(db_path) as conn:
        rows = conn.execute(
            "SELECT reply_id, run_state, stop_reason, close_finished_reason,"
            " batch_state, billable, local_version, started_at"
            " FROM business_pending_reply WHERE session_id=?"
            " ORDER BY started_at, reply_id",
            (session_id,),
        ).fetchall()
    keys = (
        "reply_id",
        "run_state",
        "stop_reason",
        "close_finished_reason",
        "batch_state",
        "billable",
        "local_version",
        "started_at",
    )
    return [dict(zip(keys, row, strict=False)) for row in rows]


def _wait_pending(
    db_path: Path, session_id: str, predicate, timeout_s: float = 60
) -> dict:
    deadline = time.monotonic() + timeout_s
    last: list[dict] = []
    while time.monotonic() < deadline:
        last = _pending_rows(db_path, session_id)
        for row in last:
            if predicate(row):
                return row
        await_wait = 0.2
        time.sleep(await_wait)
    raise AssertionError(
        f"会话 {session_id} 等待 pending 条件超时（{timeout_s}s）；当前行：{last}"
    )


def _outbox_rows(db_path: Path, reply_id: str) -> list[str]:
    with sqlite3.connect(db_path) as conn:
        rows = conn.execute(
            "SELECT payload_json FROM business_settle_outbox WHERE reply_id=?",
            (reply_id,),
        ).fetchall()
    return [str(row[0]) for row in rows]


@pytest.mark.asyncio
async def test_interrupt_running_round_settles_and_allows_new_round(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """打断收尾：pending terminal＋outbox interrupted＋幂等＋可发新轮＋无空正文码。"""
    data_root = tmp_path / "data-root"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = data_root / "accounts" / ACCOUNT
    upstream_app = _slow_fake_upstream()
    upstream = probe._start_server(upstream_app)
    upstream_base = f"http://127.0.0.1:{probe._get_port(upstream)}"
    billing_cloud = probe._start_server(_fake_billing_cloud())
    app = build_app(
        data_root,
        secret=SECRET,
        server_url=f"http://127.0.0.1:{probe._get_port(billing_cloud)}",
        account_id=ACCOUNT,
    )
    server = probe._start_server(app)
    base = f"http://127.0.0.1:{probe._get_port(server)}"
    ticket = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}
    platform_db = account_dir / "platform.db"
    try:
        async with httpx.AsyncClient(
            base_url=base, headers=ticket, trust_env=False, timeout=60
        ) as c:
            dev = await c.post(
                "/v1/device/identity",
                json={
                    "account_id": ACCOUNT,
                    "device_id": DEVICE_ID,
                    "public_key_fingerprint": "ab" * 32,
                },
            )
            assert dev.status_code == 200, dev.text
            # 武装计费（登录态）：轮内 REPLY_START 后走真实预检（假云应答 accepted）
            armed = await c.put(
                "/v1/kernel/auth",
                json={"login_token": "interrupt-login", "gateway_token": "interrupt-gw"},
            )
            assert armed.status_code == 200, armed.text

            agent = await c.post("/agent/", json={"name": "agent-a07"})
            agent_id = agent.json()["agent_id"]
            cred = await c.post(
                "/credential/",
                json={
                    "data": {
                        "type": "openai_credential",
                        "api_key": "sk-a07",
                        "base_url": f"{upstream_base}/v1",
                    }
                },
            )
            assert cred.status_code == 201, cred.text
            session = await c.post(
                "/sessions/",
                json={
                    "agent_id": agent_id,
                    "name": "打断会话",
                    "workspace_id": "uwdraft_interrupt-1",
                    "chat_model_config": {
                        "type": "openai_credential",
                        "credential_id": cred.json()["credential_id"],
                        "model": "probe-small",
                        "parameters": {},
                    },
                },
            )
            assert session.status_code == 201, session.text
            session_id = session.json()["session_id"]
            spaces = SpaceWorkspaceManager(account_dir)
            spaces.bind_prepared(
                session_id,
                spaces.prepare_session_binding(
                    None,
                    owner_key="uwdraft_interrupt-1",
                    workspace_id="uwdraft_interrupt-1",
                ),
            )

            # 单次幂等 send：REPLY_START 后计费中间件真实落 pending（running）
            cmid_one = "11111111-1111-4111-8111-111111111111"
            sent = await c.post(
                "/v1/chat/send",
                json={
                    "client_message_id": cmid_one,
                    "owner_type": "session",
                    "owner_id": session_id,
                    "payload": {"text": "请慢慢写一篇长文。", "model_id": "probe-small"},
                },
            )
            assert sent.status_code == 200, sent.text
            assert sent.json()["status"] == "accepted", sent.json()
            running = _wait_pending(
                platform_db,
                session_id,
                lambda row: row["run_state"] == "running" and row["billable"] == 1,
                timeout_s=30,
            )
            reply_one = running["reply_id"]
            version_at_running = running["local_version"]
            # 等模型调用已发出并进入慢流窗口（REPLY_START→预检→首次模型调用），
            # 避免打断落在预检/启动窗口内截断收尾路径
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline and not upstream_app.state.calls:
                await asyncio.sleep(0.2)
            assert upstream_app.state.calls, "慢流上游未收到模型调用"
            await asyncio.sleep(1.5)  # 进入稳态流式窗口（连接/请求头阶段打断会截断收尾）

            # 打断（官方 interrupt 端点，202 透传官方 ChatService.interrupt）
            interrupted = await c.post(
                f"/sessions/{session_id}/interrupt", params={"agent_id": agent_id}
            )
            assert interrupted.status_code == 202, interrupted.text

            closed = _wait_pending(
                platform_db,
                session_id,
                lambda row: row["reply_id"] == reply_one
                and row["run_state"] == "terminal",
            )
            assert closed["close_finished_reason"] == "interrupted"
            assert closed["stop_reason"] is None  # interrupted 终态无 stop 原因
            assert closed["local_version"] > version_at_running  # 状态更新递增

            # 唯一结算行：finished_reason=interrupted（非空正文错误码路径）
            outbox = _outbox_rows(platform_db, reply_one)
            assert len(outbox) == 1  # 幂等：唯一结算批次
            assert json.loads(outbox[0])["finished_reason"] == "interrupted"
            assert "EMPTY_ASSISTANT_OUTPUT" not in outbox[0]

            # 竞态：末事件已落后重复打断——无新结算行（reply_id 幂等）
            duplicate = await c.post(
                f"/sessions/{session_id}/interrupt", params={"agent_id": agent_id}
            )
            assert duplicate.status_code == 202, duplicate.text
            assert _outbox_rows(platform_db, reply_one) == outbox

            # 打断后同会话可发新轮：send 新幂等键→新 reply_id 正常完成
            cmid_two = "22222222-2222-4222-8222-222222222222"
            again = await c.post(
                "/v1/chat/send",
                json={
                    "client_message_id": cmid_two,
                    "owner_type": "session",
                    "owner_id": session_id,
                    "payload": {"text": "再发一轮。", "model_id": "probe-small"},
                },
            )
            assert again.status_code == 200, again.text
            second = _wait_pending(
                platform_db,
                session_id,
                lambda row: row["reply_id"] != reply_one,
                timeout_s=60,
            )
            reply_two = second["reply_id"]
            closed_two = _wait_pending(
                platform_db,
                session_id,
                lambda row: row["reply_id"] == reply_two
                and row["run_state"] == "terminal",
                timeout_s=120,
            )
            assert closed_two["close_finished_reason"] == "completed"

            # 空闲会话打断：官方幂等 no-op（202），无新 pending
            idle = await c.post(
                f"/sessions/{session_id}/interrupt", params={"agent_id": agent_id}
            )
            assert idle.status_code == 202, idle.text
            assert len(_pending_rows(platform_db, session_id)) == 2
    finally:
        probe._stop_server(server)
        probe._stop_server(upstream)
        probe._stop_server(billing_cloud)


@pytest.mark.asyncio
async def test_kernel_interrupt_endpoint_returns_200_and_settles_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """R-19 收口：产品面 interrupt 200＋run_state=terminal＋outbox 恰一行＋幂等。"""
    data_root = tmp_path / "data-root"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = data_root / "accounts" / ACCOUNT
    upstream_app = _slow_fake_upstream()
    upstream = probe._start_server(upstream_app)
    upstream_base = f"http://127.0.0.1:{probe._get_port(upstream)}"
    billing_cloud = probe._start_server(_fake_billing_cloud())
    app = build_app(
        data_root,
        secret=SECRET,
        server_url=f"http://127.0.0.1:{probe._get_port(billing_cloud)}",
        account_id=ACCOUNT,
    )
    server = probe._start_server(app)
    base = f"http://127.0.0.1:{probe._get_port(server)}"
    ticket = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}
    platform_db = account_dir / "platform.db"
    try:
        async with httpx.AsyncClient(
            base_url=base, headers=ticket, trust_env=False, timeout=60
        ) as c:
            dev = await c.post(
                "/v1/device/identity",
                json={
                    "account_id": ACCOUNT,
                    "device_id": DEVICE_ID,
                    "public_key_fingerprint": "cd" * 32,
                },
            )
            assert dev.status_code == 200, dev.text
            armed = await c.put(
                "/v1/kernel/auth",
                json={"login_token": "interrupt-login", "gateway_token": "interrupt-gw"},
            )
            assert armed.status_code == 200, armed.text

            agent = await c.post("/agent/", json={"name": "agent-a07b"})
            agent_id = agent.json()["agent_id"]
            cred = await c.post(
                "/credential/",
                json={
                    "data": {
                        "type": "openai_credential",
                        "api_key": "sk-a07b",
                        "base_url": f"{upstream_base}/v1",
                    }
                },
            )
            assert cred.status_code == 201, cred.text
            session = await c.post(
                "/sessions/",
                json={
                    "agent_id": agent_id,
                    "name": "内核打断会话",
                    "workspace_id": "uwdraft_interrupt-2",
                    "chat_model_config": {
                        "type": "openai_credential",
                        "credential_id": cred.json()["credential_id"],
                        "model": "probe-small",
                        "parameters": {},
                    },
                },
            )
            assert session.status_code == 201, session.text
            session_id = session.json()["session_id"]
            spaces = SpaceWorkspaceManager(account_dir)
            spaces.bind_prepared(
                session_id,
                spaces.prepare_session_binding(
                    None,
                    owner_key="uwdraft_interrupt-2",
                    workspace_id="uwdraft_interrupt-2",
                ),
            )

            cmid = "33333333-3333-4333-8333-333333333333"
            sent = await c.post(
                "/v1/chat/send",
                json={
                    "client_message_id": cmid,
                    "owner_type": "session",
                    "owner_id": session_id,
                    "payload": {"text": "写慢一点。", "model_id": "probe-small"},
                },
            )
            assert sent.status_code == 200, sent.text
            running = _wait_pending(
                platform_db,
                session_id,
                lambda row: row["run_state"] == "running" and row["billable"] == 1,
                timeout_s=30,
            )
            reply_id = running["reply_id"]
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline and not upstream_app.state.calls:
                await asyncio.sleep(0.2)
            assert upstream_app.state.calls, "慢流上游未收到模型调用"
            await asyncio.sleep(1.5)  # 进入稳态流式窗口

            # 产品面 interrupt（Task 6 重写后）：200＋安全摘要，coordinator 已收口
            stopped = await c.post(
                f"/v1/chat/{session_id}/interrupt", json={"agent_id": agent_id}
            )
            assert stopped.status_code == 200, stopped.text
            assert stopped.json()["accepted"] is True
            assert stopped.json()["reply_id"] == reply_id
            assert stopped.json()["run_state"] == "terminal"

            closed = _wait_pending(
                platform_db,
                session_id,
                lambda row: row["reply_id"] == reply_id
                and row["run_state"] == "terminal",
            )
            assert closed["close_finished_reason"] == "interrupted"
            outbox = _outbox_rows(platform_db, reply_id)
            assert len(outbox) == 1  # 单 outbox 行（coordinator 幂等）
            assert json.loads(outbox[0])["finished_reason"] == "interrupted"

            # 重复打断幂等：仍 200，无新结算行、无新 pending
            repeat = await c.post(
                f"/v1/chat/{session_id}/interrupt", json={"agent_id": agent_id}
            )
            assert repeat.status_code == 200, repeat.text
            assert _outbox_rows(platform_db, reply_id) == outbox
            assert len(_pending_rows(platform_db, session_id)) == 1
    finally:
        probe._stop_server(server)
        probe._stop_server(upstream)
        probe._stop_server(billing_cloud)
