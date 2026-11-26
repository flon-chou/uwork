"""L5 内核层扩链（T-d06；US-CLI-46；§5.6 三层拦截之内核层）。

真起 server＋内核＋仿真上游（形制沿 test_e2e_l1.py；独立栈
18082/uwork_e2e_l5c——不播体验套餐：注册零余额）。断言：

- 零余额直调内核无预检 → ``POST /chat/`` 409 ``BILLING_PRECHECK_REQUIRED``
  （绕过前端直调内核被拒——三层拦截之内核拒）；
- 开轮后零余额：逐调用守卫（checkpoint）在触达上游前拒发——仿真上游零调用、
  批次 stop_reason=credit_exhausted、finished_reason=partial_due_to_credit；
- 在途耗尽优雅收尾：仅已发出的单次模型调用完成（上游恰一次）、用户实扣
  封顶余额、尾差平台承担单列、旧轮封账后直调再拒；
- 充值后只能新建轮（新 reply_id），新轮正常完成（不复活旧轮、不补扣）。
"""

import base64
import hashlib
import json
import os
import signal
import subprocess
import time
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
import pytest
import test_official_execution_probe as probe
from cloud_stack import (
    mysql_exec,
    mysql_query,
    ops_login,
    reset_database,
    start_server,
    stop_server,
)
from test_e2e_l1 import KERNEL_SECRET, auth_headers, mail_code, wait_http

SERVER_PORT = 18082  # 与 L1（18080/18081）分栈；跑前查端口残留
KERNEL_PORT = 18897
SERVER_DB = "uwork_e2e_l5c"  # T-d06 隔离库：不播体验套餐（注册零余额）
SERVER_BASE = f"http://127.0.0.1:{SERVER_PORT}"
MODEL_ID = "qwen-flash"

_UPSTREAM_CALLS: list[dict] = []
_READ_TARGET = ""  # 工具循环目标文件（测试注入，探针同款）


@pytest.fixture(scope="session")
def stack(tmp_path_factory: pytest.TempPathFactory) -> Any:
    """L5 内核层真起栈（独立库/端口；形制沿 test_e2e_l1.stack）。"""
    root = tmp_path_factory.mktemp("l5c-e2e")
    server_log = root / "server.log"
    reset_database(SERVER_DB)
    server = start_server(SERVER_DB, SERVER_PORT, server_log)

    data_root = root / "data-root"
    data_root.mkdir()
    env = dict(os.environ)
    env["UWORK_KERNEL_SECRET"] = base64.b64encode(KERNEL_SECRET).decode()
    env["UWORK_DATA_ROOT"] = str(data_root)
    env["UWORK_SERVER_URL"] = SERVER_BASE
    kernel = subprocess.Popen(
        [
            "uv",
            "run",
            "--project",
            str(Path(__file__).resolve().parents[2] / "backend"),
            "python",
            "-m",
            "uwork_kernel.app",
            "--port",
            str(KERNEL_PORT),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=env,
    )
    wait_http(
        f"http://127.0.0.1:{KERNEL_PORT}/health", 90, headers=auth_headers("healthchk")
    )

    yield {
        "server_log": server_log,
        "data_root": data_root,
        "kernel": f"http://127.0.0.1:{KERNEL_PORT}",
    }

    kernel.send_signal(signal.SIGTERM)
    stop_server(server)


@pytest.fixture()
def upstream():
    _UPSTREAM_CALLS.clear()
    server = probe._start_server(_fake_upstream())
    yield server
    probe._stop_server(server)


def _fake_upstream() -> Any:
    """仿真上游：首轮＝Read 工具调用＋大 usage（耗尽驱动）；末轮＝文本＋小 usage。"""
    from fastapi import FastAPI, Request
    from fastapi.responses import StreamingResponse

    app = FastAPI()

    @app.get("/v1/models")
    async def models() -> dict:
        return {"object": "list", "data": []}

    @app.post("/v1/chat/completions")
    async def completions(request: Request) -> StreamingResponse:
        body = await request.json()
        tools = [(t.get("function") or {}).get("name", "") for t in body.get("tools") or []]
        kind = (
            "final"
            if any(m.get("role") == "tool" for m in body.get("messages", []))
            else "first"
        )
        if "generate_structured_output" in tools:
            kind = "structured"
        _UPSTREAM_CALLS.append({"kind": kind})

        def deltas() -> list[dict]:
            if kind == "first":
                return [
                    {
                        "tool_calls": [
                            {
                                "index": 0,
                                "id": "call-l5c-read",
                                "type": "function",
                                "function": {
                                    "name": "Read",
                                    "arguments": json.dumps({"file_path": _READ_TARGET}),
                                },
                            }
                        ]
                    }
                ]
            if kind == "structured":
                return [{"content": "{}"}]
            return [{"content": "L5 收尾后的新轮回复。"}]

        usage = (
            {"prompt_tokens": 10000, "completion_tokens": 2000, "total_tokens": 12000}
            if kind == "first"
            else {"prompt_tokens": 12, "completion_tokens": 8, "total_tokens": 20}
        )

        async def sse():
            for delta in deltas():
                yield _frame({"choices": [{"index": 0, "delta": delta}]})
            yield _frame({"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]})
            yield _frame({"choices": [], "usage": usage})
            yield b"data: [DONE]\n\n"

        return StreamingResponse(sse(), media_type="text/event-stream")

    return app


def _frame(payload: dict) -> bytes:
    body = {
        "id": "chatcmpl-l5c",
        "object": "chat.completion.chunk",
        "created": 0,
        "model": MODEL_ID,
        **payload,
    }
    return f"data: {json.dumps(body)}\n\n".encode()


def _register_via_kernel(kernel_base: str, server_log: Path, email: str) -> dict:
    with httpx.Client(base_url=kernel_base, trust_env=False, timeout=30) as c:
        sent = c.post("/v1/auth/register/email/request-code", json={"email": email})
        assert sent.status_code == 200, sent.text
        registered = c.post(
            "/v1/auth/register/email",
            json={
                "email": email,
                "code": mail_code(server_log),
                "password": "sun-lamp-harbor",
            },
        )
        assert registered.status_code == 200, registered.text
        return registered.json()


def _seed_channel(upstream: Any) -> None:
    # 运营前置：首个运营账号经运营登录端点登录（管理端只认 admin 会话域）
    authorization = ops_login(SERVER_BASE)
    mysql_exec(
        SERVER_DB,
        "INSERT INTO business_provider_price (id, provider, model_id, currency,"
        " input_per_mtok, output_per_mtok, cache_read_per_mtok,"
        " cache_write_per_mtok, effective_from) VALUES ('pprl5c000001', 'deepseek',"
        " 'qwen-flash', 'USD', 0.27, 1.1, 0.027, 0.27, '2026-01-01 00:00:00')"
        " ON DUPLICATE KEY UPDATE effective_from = VALUES(effective_from)",
    )
    mysql_exec(
        SERVER_DB,
        "INSERT INTO business_model_price (id, model_id, provider,"
        " cache_in_prompt_tokens, rate_version, input_credits_per_ktok,"
        " output_credits_per_ktok, cache_read_credits_per_ktok,"
        " cache_write_credits_per_ktok, min_charge_credits, effective_from)"
        " VALUES ('prcl5c000001', 'qwen-flash', 'deepseek', 1, 1, 1.7, 5.1, 0.17, 2.0,"
        " 0.1, '2026-01-01 00:00:00')"
        " ON DUPLICATE KEY UPDATE effective_from = VALUES(effective_from)",
    )
    channel = httpx.post(
        f"{SERVER_BASE}/api/v1/admin/channels",
        headers={"Authorization": authorization},
        json={
            "name": "l5c-primary",
            "provider": "deepseek",
            "custom_base_url": f"http://127.0.0.1:{probe._get_port(upstream)}/v1",
            "custom_protocol": "openai",
            "api_key": "sk-l5c",
        },
        trust_env=False,
        timeout=30,
    )
    assert channel.status_code == 200, channel.text
    channel_id = channel.json()["id"]
    added = httpx.post(
        f"{SERVER_BASE}/api/v1/admin/channels/{channel_id}/models",
        headers={"Authorization": authorization},
        json={"models": [{"model_id": MODEL_ID, "upstream_model_id": f"{MODEL_ID}-upstream"}]},
        trust_env=False,
        timeout=30,
    )
    assert added.status_code == 200, added.text
    defaults = httpx.put(
        f"{SERVER_BASE}/api/v1/admin/models/{MODEL_ID}/defaults",
        headers={"Authorization": authorization},
        json={"is_available": True, "default_level": "medium", "default_window_ratio": 0.5},
        trust_env=False,
        timeout=30,
    )
    assert defaults.status_code == 200, defaults.text


def _seed_lot(lot_id: str, account_id: str, amount: str) -> None:
    mysql_exec(
        SERVER_DB,
        "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
        " remaining, rate_snapshot) VALUES (%s, 'account', %s, 'purchase', %s, %s, '{}')",
        (lot_id, account_id, amount, amount),
    )


def _wait_round(reply_id: str, timeout_s: int = 60) -> dict:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        row = mysql_query(
            SERVER_DB,
            "SELECT CONCAT_WS('|', COALESCE(finished_reason,''),"
            " COALESCE(stop_reason,''), settled_credits, platform_covered_credits)"
            " FROM business_settle_batch WHERE reply_id = %s",
            (reply_id,),
        )
        if row is not None and str(row).split("|")[0]:
            finished, stop, settled, covered = str(row).split("|")
            return {
                "finished_reason": finished,
                "stop_reason": stop,
                "settled": Decimal(settled),
                "platform_covered": Decimal(covered),
            }
        time.sleep(1)
    raise AssertionError(f"轮 {reply_id} {timeout_s}s 内未封账")


def _armed_kernel(
    stack: Any, monkeypatch: pytest.MonkeyPatch, account: dict
) -> tuple[str, Any]:
    """进程内真起账号运行时内核（计费门武装），返回 (base, 探针服务句柄)。"""
    monkeypatch.setenv("UWORK_DATA_ROOT", str(stack["data_root"]))
    from uwork_kernel.app import build_app

    app = build_app(
        stack["data_root"],
        secret=KERNEL_SECRET,
        server_url=SERVER_BASE,
        account_id=account["account_id"],
    )
    server = probe._start_server(app)
    return f"http://127.0.0.1:{probe._get_port(server)}", server


def _setup_session(c: httpx.Client, account: dict, gateway_token: str) -> dict:
    armed = c.put(
        "/v1/kernel/auth",
        json={"login_token": account["access_token"], "gateway_token": gateway_token},
    )
    assert armed.status_code == 200, armed.text
    identity = c.post(
        "/v1/device/identity",
        json={
            "account_id": account["account_id"],
            "device_id": "l5ckerneldev1",
            "public_key_fingerprint": "cd" * 32,
        },
    )
    assert identity.status_code == 200, identity.text
    agent = c.post("/agent/", json={"name": "agent-l5c"})
    agent_id = agent.json()["agent_id"]
    credential = c.post(
        "/credential/",
        json={
            "data": {
                "type": "uwork_gateway_credential",
                "api_key": "uwork-runtime-gateway-token",
                "base_url": f"{SERVER_BASE}/api/v1/model-gateway/v1",
            }
        },
    )
    assert credential.status_code == 201, credential.text
    session = c.post(
        "/sessions/",
        json={
            "agent_id": agent_id,
            "name": "L5 内核层会话",
            "chat_model_config": {
                "type": "uwork_gateway_credential",
                "credential_id": credential.json()["credential_id"],
                "model": MODEL_ID,
                "parameters": {},
            },
        },
    )
    assert session.status_code == 201, session.text
    session_id = session.json()["session_id"]
    bound = c.post(f"/v1/sessions/{session_id}/bind", json={})
    assert bound.status_code == 200, bound.text
    return {"session_id": session_id, "agent_id": agent_id, "bound": bound.json()}


def _device_and_gateway_token(kernel_base: str, account: dict) -> str:
    public_key = os.urandom(32)
    device = httpx.post(
        f"{kernel_base}/v1/devices",
        headers={
            "Authorization": f"Bearer {account['access_token']}",
            **auth_headers(account["account_id"]),
        },
        json={
            "name": "l5c-dev",
            "platform": "darwin",
            "public_key": base64.b64encode(public_key).decode(),
            "public_key_fingerprint": hashlib.sha256(public_key).hexdigest(),
        },
        trust_env=False,
        timeout=30,
    )
    assert device.status_code == 200, device.text
    token = httpx.post(
        f"{SERVER_BASE}/api/v1/gateway-tokens",
        headers={"Authorization": f"Bearer {account['access_token']}"},
        json={"device_id": device.json()["device_id"]},
        trust_env=False,
        timeout=30,
    )
    assert token.status_code == 200, token.text
    return token.json()["token"]


def _chat(c: httpx.Client, view: dict, text: str) -> httpx.Response:
    return c.post(
        "/chat/",
        json={
            "agent_id": view["agent_id"],
            "session_id": view["session_id"],
            "input": probe._user_text(text),
        },
    )


def test_l5c_zero_balance_kernel_layer_rejection(
    stack, upstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """零余额：无预检直调 409；开轮后守卫在触达上游前拒发。"""
    stamp = int(time.time())
    _seed_channel(upstream)
    account = _register_via_kernel(
        stack["kernel"], stack["server_log"], f"l5c-zero-{stamp}@example.com"
    )
    balance = httpx.get(
        f"{SERVER_BASE}/api/v1/me/balance",
        headers={"Authorization": f"Bearer {account['access_token']}"},
        trust_env=False,
        timeout=30,
    ).json()
    assert Decimal(str(balance["balance"])) == 0  # 未播体验套餐：注册零余额
    gateway_token = _device_and_gateway_token(stack["kernel"], account)

    base, kernel_server = _armed_kernel(stack, monkeypatch, account)
    try:
        with httpx.Client(
            base_url=base,
            headers=auth_headers(account["account_id"]),
            trust_env=False,
            timeout=60,
        ) as c:
            view = _setup_session(c, account, gateway_token)

            # 直调内核无预检 → 409 BILLING_PRECHECK_REQUIRED（内核层拒绝）
            naked = _chat(c, view, "零余额直接发送。")
            assert naked.status_code == 409, naked.text
            assert naked.json()["code"] == "BILLING_PRECHECK_REQUIRED"
            assert _UPSTREAM_CALLS == []

            # 开轮（零余额：云端预检可开轮——拦截在守卫）→ 守卫在触达上游前拒发
            round_view = c.post(
                f"/v1/chat/{view['session_id']}/round", json={"model_id": MODEL_ID}
            )
            assert round_view.status_code == 200, round_view.text
            reply_id = round_view.json()["reply_id"]
            accepted = _chat(c, view, "零余额开轮后发送。")
            assert accepted.status_code == 200, accepted.text
            settled = _wait_round(reply_id)
    finally:
        probe._stop_server(kernel_server)

    assert _UPSTREAM_CALLS == []  # 守卫前置：模型调用未触达上游
    assert settled["finished_reason"] == "partial_due_to_credit"  # §5.6 收尾语义
    assert settled["stop_reason"] == "credit_exhausted"
    assert settled["settled"] == 0
    assert settled["platform_covered"] == 0


def test_l5c_inflight_exhaustion_graceful_close_and_recharge_new_round(
    stack, upstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """在途耗尽：仅已发出单次调用完成；充值后只能新建轮。"""
    global _READ_TARGET
    stamp = int(time.time())
    _seed_channel(upstream)
    account = _register_via_kernel(
        stack["kernel"], stack["server_log"], f"l5c-burn-{stamp}@example.com"
    )
    account_id = account["account_id"]
    bearer = f"Bearer {account['access_token']}"
    gateway_token = _device_and_gateway_token(stack["kernel"], account)
    _seed_lot("lotl5cburn01", account_id, "10")  # 首轮调用实计 27.2 → 实扣 10、尾差 17.2

    base, kernel_server = _armed_kernel(stack, monkeypatch, account)
    try:
        with httpx.Client(
            base_url=base,
            headers=auth_headers(account_id),
            trust_env=False,
            timeout=60,
        ) as c:
            view = _setup_session(c, account, gateway_token)
            # 工具循环目标：执行根内预置文件（首轮 Read → 二次模型调用触发守卫）
            read_target = Path(view["bound"]["execution_root"]) / "l5c-note.txt"
            read_target.parent.mkdir(parents=True, exist_ok=True)
            read_target.write_text("L5 优雅收尾证据文件", encoding="utf-8")
            _READ_TARGET = str(read_target)

            round_one = c.post(
                f"/v1/chat/{view['session_id']}/round", json={"model_id": MODEL_ID}
            )
            assert round_one.status_code == 200, round_one.text
            reply_one = round_one.json()["reply_id"]
            accepted = _chat(c, view, "读取执行根内的 l5c-note.txt 并总结。")
            assert accepted.status_code == 200, accepted.text
            settled_one = _wait_round(reply_one)

            # 旧轮封账后直调再拒（充值不复活旧轮；须重新开轮）
            rejected = _chat(c, view, "旧轮已封账，直接再发。")
            assert rejected.status_code == 409, rejected.text
            assert rejected.json()["code"] == "BILLING_PRECHECK_REQUIRED"

            # 充值 → 新建轮（新 reply_id）→ 新轮正常完成
            _seed_lot("lotl5ctop001", account_id, "50")
            round_two = c.post(
                f"/v1/chat/{view['session_id']}/round", json={"model_id": MODEL_ID}
            )
            assert round_two.status_code == 200, round_two.text
            reply_two = round_two.json()["reply_id"]
            assert reply_two != reply_one
            again = _chat(c, view, "充值后的新轮。")
            assert again.status_code == 200, again.text
            settled_two = _wait_round(reply_two)
    finally:
        probe._stop_server(kernel_server)

    kinds = [call["kind"] for call in _UPSTREAM_CALLS]
    assert kinds == ["first", "final"]  # 仅已发出的单次调用完成＋新轮一次
    assert settled_one["finished_reason"] == "partial_due_to_credit"
    assert settled_one["stop_reason"] == "credit_exhausted"
    assert settled_one["settled"] == Decimal("10")  # 实扣封顶余额
    assert settled_one["platform_covered"] == Decimal("17.2")  # 尾差平台承担单列
    assert settled_two["finished_reason"] == "completed"
    assert settled_two["settled"] == Decimal("0.1")  # 新轮小 usage → 最低费

    final_balance = httpx.get(
        f"{SERVER_BASE}/api/v1/me/balance",
        headers={"Authorization": bearer},
        trust_env=False,
        timeout=30,
    ).json()
    assert Decimal(str(final_balance["balance"])) == Decimal("49.9")  # 60-10-0.1
