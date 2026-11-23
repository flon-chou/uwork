"""打断当前轮判据（T-a07；US-CLI-53；§8.13 interrupt 行/P-10e 核证）。

真实链路：官方 chat 运行中（仿真上游慢速流式）→ 产品打断端点透传官方
``ChatService.interrupt`` → 已产生 usage 的在途 reply 收尾（结算批次
``finished_reason='interrupted'``）→ 竞态 reply_id 幂等不重复结算 → 打断后
同会话可发新轮 → 打断不产生空正文错误码（与 ``EMPTY_ASSISTANT_OUTPUT``
区分）。

``business_pending_reply`` 在途行由计费中间件在轮起时落（泳道 d）；本测试
按该契约种行，验证打断收尾面的闭合。
"""

from __future__ import annotations

import asyncio
import json
import sqlite3
import time
from pathlib import Path

import httpx
import pytest
import test_official_execution_probe as probe

from uwork_kernel.app import build_app
from uwork_kernel.identity import sign_ticket

SECRET = b"t-a07-interrupt-secret-01234567"
ACCOUNT = "qz4m2xk7ab3c"
DEVICE_ID = "interruptdev01"


def _slow_fake_upstream() -> probe.FastAPI:  # type: ignore[name-defined]
    """慢速流式上游：首响慢流（留打断窗口），后续即时收尾。"""
    from fastapi import FastAPI, Request
    from fastapi.responses import StreamingResponse

    app = FastAPI()
    calls: list[dict] = []
    app.state.calls = calls

    @app.post("/v1/chat/completions")
    async def completions(request: Request) -> StreamingResponse:
        body = await request.json()
        kind = (
            "structured"
            if any(
                (t.get("function") or {}).get("name") == "generate_structured_output"
                for t in body.get("tools") or []
            )
            else "first"
        )
        calls.append({"kind": kind})

        async def sse() -> AsyncIterator[bytes]:
            if kind == "structured":
                schema = (body.get("tools") or [{}])[0].get("function", {}).get(
                    "parameters", {}
                )
                props = schema.get("properties") or {}
                required = schema.get("required") or list(props)
                args = json.dumps({k: "v" for k in required if k in props})
                payload = {
                    "id": "chatcmpl-slow",
                    "object": "chat.completion.chunk",
                    "created": 0,
                    "model": "probe-small",
                    "choices": [
                        {
                            "index": 0,
                            "delta": {
                                "tool_calls": [
                                    {
                                        "index": 0,
                                        "id": "call-structured",
                                        "type": "function",
                                        "function": {
                                            "name": "generate_structured_output",
                                            "arguments": args,
                                        },
                                    }
                                ]
                            },
                        }
                    ],
                }
                yield f"data: {json.dumps(payload)}\n\n".encode()
            else:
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


from collections.abc import AsyncIterator  # noqa: E402


@pytest.mark.asyncio
async def test_interrupt_running_round_settles_and_allows_new_round(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """打断收尾：usage 结算 interrupted＋幂等＋可发新轮＋无空正文错误码。"""
    data_root = tmp_path / "data-root"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = data_root / "accounts" / ACCOUNT
    upstream = probe._start_server(_slow_fake_upstream())
    upstream_base = f"http://127.0.0.1:{probe._get_port(upstream)}"
    app = build_app(
        data_root, secret=SECRET, server_url="http://127.0.0.1:1", account_id=ACCOUNT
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
            armed = await c.put(
                "/v1/kernel/auth", json={"login_token": "interrupt-login"}
            )
            assert armed.status_code == 200, armed.text
            bound = await c.post("/v1/sessions/s-a07/bind", json={})
            assert bound.status_code == 200, bound.text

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
            bind = await c.post(
                f"/v1/sessions/{session_id}/bind", json={}
            )
            assert bind.status_code == 200, bind.text

            # 种在途 reply 行并注册正式预检轮
            reply_id = "reply-a07-0001"
            app.state.round_registry.open(
                session_id, reply_id, bind.json()["space_id"], "probe-small"
            )
            with sqlite3.connect(platform_db) as conn:
                conn.execute(
                    "INSERT INTO business_pending_reply"
                    " (reply_id, session_id, space_id, started_at, status,"
                    "  billed_msg_ids) VALUES (?, ?, ?, ?, 'pending', '[]')",
                    (
                        reply_id,
                        session_id,
                        bind.json()["space_id"],
                        "2026-11-23T00:00:00+00:00",
                    ),
                )
                conn.commit()

            trigger = await c.post(
                "/chat/",
                json={
                    "agent_id": agent_id,
                    "session_id": session_id,
                    "input": probe._user_text("请慢慢写一篇长文。"),
                },
            )
            assert trigger.status_code == 200, trigger.text
            await asyncio.sleep(1.0)  # 进入慢速流式窗口

            interrupted = await c.post(
                f"/v1/chat/{session_id}/interrupt", json={"agent_id": agent_id}
            )
            assert interrupted.status_code == 200, interrupted.text
            body = interrupted.json()
            assert body["accepted"] is True
            assert body["reply_id"] == reply_id
            assert body["settled"] is True  # 首次打断：收尾结算落账

            # 竞态：末事件已落后重复打断/结算——reply_id 幂等不重复结算
            duplicate = await c.post(
                f"/v1/chat/{session_id}/interrupt", json={"agent_id": agent_id}
            )
            assert duplicate.status_code == 200, duplicate.text
            assert duplicate.json()["settled"] is False
            assert duplicate.json()["reply_id"] is None  # 无在途轮（已闭合）

            with sqlite3.connect(platform_db) as conn:
                pending = conn.execute(
                    "SELECT status FROM business_pending_reply WHERE reply_id=?",
                    (reply_id,),
                ).fetchone()
                outbox = conn.execute(
                    "SELECT reply_id, payload_json FROM business_settle_outbox"
                    " WHERE reply_id=?",
                    (reply_id,),
                ).fetchall()
            assert pending is not None and pending[0] == "interrupted"
            assert len(outbox) == 1  # 幂等：唯一结算批次
            payload = json.loads(outbox[0][1])
            assert payload["finished_reason"] == "interrupted"
            assert "EMPTY_ASSISTANT_OUTPUT" not in outbox[0][1]  # 非空正文错误码路径

            # 打断后同会话可发新轮：该单测无真实云端，直接注册下一预检轮
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                listed = await c.get("/sessions/", params={"agent_id": agent_id})
                assert listed.status_code == 200, listed.text
                app.state.round_registry.open(
                    session_id, "reply-a07-0002", bind.json()["space_id"], "probe-small"
                )
                again = await c.post(
                    "/chat/",
                    json={
                        "agent_id": agent_id,
                        "session_id": session_id,
                        "input": probe._user_text("再发一轮。"),
                    },
                )
                if again.status_code == 200:
                    break
                await asyncio.sleep(1.0)
            assert again.status_code == 200, again.text

            # 空闲会话打断：官方幂等 no-op，产品面 200（无在途轮）
            idle = await c.post(
                f"/v1/chat/{session_id}/interrupt", json={"agent_id": agent_id}
            )
            assert idle.status_code == 200, idle.text
            assert idle.json()["accepted"] is True
            assert idle.json()["settled"] is False
    finally:
        probe._stop_server(server)
        probe._stop_server(upstream)
