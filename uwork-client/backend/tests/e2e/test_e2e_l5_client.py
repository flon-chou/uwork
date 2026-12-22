"""L5 内核层扩链（T-d06；US-CLI-46；§5.6 三层拦截之内核层）。

真起 server＋内核＋仿真上游（形制沿 test_e2e_l1.py；独立栈
18082/uwork_e2e_l5c——不播体验套餐：注册零余额）。断言（R-18 口径：send 单次
幂等受理，无入口预检门；云端预检是登记语义不查余额，在官方 REPLY_START 后由
计费中间件轮内发起；零余额在逐调用守卫拒绝）：

- 零余额：``POST /v1/chat/send`` 正常受理（dispatch accepted），预检登记
  放行（batch_state=yes、admission accepted），首个模型调用被守卫拒绝 →
  pending 终态（stopped）、结算行 partial_due_to_credit/credit_exhausted
  settled=0/covered=0、outbox 恰一行、仿真上游零调用（三层拦截之内核拒）；
- 在途耗尽优雅收尾：仅已发出的单次模型调用完成（上游恰一次）、用户实扣
  封顶余额、尾差平台承担单列（partial_due_to_credit/credit_exhausted）；
- 充值后只能新建轮（send 新 client_message_id→新 reply_id，不复活旧轮、
  不补扣），新轮正常完成。
"""

import base64
import hashlib
import json
import os
import signal
import sqlite3
import subprocess
import time
import uuid
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
import pytest

from tests.e2e.test_e2e_l1 import KERNEL_SECRET, auth_headers, mail_code, wait_http
from tests.support import official_probe as probe
from tests.support.cloud_stack import (
    mysql_exec,
    mysql_query,
    ops_login,
    reset_database,
    start_server,
    stop_server,
)
from tests.support.paths import BACKEND

SERVER_PORT = 18082  # 与 L1（18080/18081）分栈；跑前查端口残留
KERNEL_PORT = 18897
SERVER_DB = "uwork_e2e_l5c"  # T-d06 隔离库：不播体验套餐（注册零余额）
SERVER_BASE = f"http://127.0.0.1:{SERVER_PORT}"
# 平台模型 ID 由服务端按「渠道供应商标识/上游模型 ID」生成（ADR-028）：渠道为 deepseek 供应商
UPSTREAM_MODEL_ID = "qwen-flash-upstream"
MODEL_ID = f"deepseek/{UPSTREAM_MODEL_ID}"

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
            str(BACKEND),
            "python",
            "-m",
            "uwork_kernel.assembly.app",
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
        # 分派：含「充值后的新轮」的上下文＝充值新轮 → 文本＋小 usage；
        # 其余（耗尽驱动首轮）→ Read 工具调用＋大 usage。新契约下旧轮在
        # TOOL_CALL_START 前被守卫拒绝，工具结果不入历史，role=tool 启发式失效。
        def _user_texts(message: dict) -> str:
            content = message.get("content")
            if isinstance(content, str):
                return content
            if isinstance(content, list):
                return "".join(
                    str(part.get("text") or "")
                    for part in content
                    if isinstance(part, dict) and part.get("type") == "text"
                )
            return ""

        kind = "first"
        if any(
            m.get("role") == "user" and "充值后的新轮" in _user_texts(m)
            for m in body.get("messages", [])
        ):
            kind = "final"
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
        "INSERT INTO business_provider_price_version (id, model_id, rate_version, currency,"
        " price_unit, input_uncached_state, input_uncached_price, cache_read_state,"
        " cache_read_price, cache_write_state, cache_write_price, output_state, output_price)"
        " VALUES ('ppvl5c000001', '" + MODEL_ID + "', 1, 'USD', '每百万tokens',"
        " 'priced', 1.7, 'priced', 0.17, 'priced', 2.0, 'priced', 5.1)"
        " ON DUPLICATE KEY UPDATE input_uncached_price = VALUES(input_uncached_price),"
        " output_price = VALUES(output_price)",
    )
    mysql_exec(
        SERVER_DB,
        "INSERT INTO business_model_price_version (id, model_id, rate_version, coefficient,"
        " exchange_ratio, input_uncached_credits_per_mtok, cache_read_credits_per_mtok,"
        " cache_write_credits_per_mtok, output_credits_per_mtok, min_charge_credits,"
        " effective_from)"
        " VALUES ('mpvl5c000001', '" + MODEL_ID + "', 1, 1, 1000, 1700, 170, 2000, 5100,"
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
        json={"models": [{"upstream_model_id": UPSTREAM_MODEL_ID}]},
        trust_env=False,
        timeout=30,
    )
    assert added.status_code == 200, added.text
    defaults = httpx.put(
        f"{SERVER_BASE}/api/v1/admin/models/defaults",
        params={"model_id": MODEL_ID},
        headers={"Authorization": authorization},
        json={"is_available": True, "default_level": "medium"},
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
    from uwork_kernel.assembly.app import build_app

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


def _send_round_message(c: httpx.Client, session_id: str, text: str) -> tuple[str, dict]:
    """经内核 ``POST /v1/chat/send`` 单次幂等发送（新契约唯一驱动面）。

    send 受理即返回（accepted）；官方轮后台执行，REPLY_START 后计费中间件
    轮内预检（§8.3）。返回 (client_message_id, dispatch 记录)。
    """
    client_message_id = str(uuid.uuid4())
    sent = c.post(
        "/v1/chat/send",
        json={
            "client_message_id": client_message_id,
            "owner_type": "session",
            "owner_id": session_id,
            "payload": {"text": text, "model_id": MODEL_ID},
        },
    )
    assert sent.status_code == 200, sent.text
    record = sent.json()
    assert record["status"] == "accepted", record  # 无入口预检门：send 即受理
    return client_message_id, record


def _pending_rows(data_root: Path, account_id: str, session_id: str) -> list[dict]:
    """读账号库 pending 行（新契约：run_state/batch_state/rejection_code）。"""
    db_path = data_root / "accounts" / account_id / "platform.db"
    with sqlite3.connect(db_path) as conn:
        rows = conn.execute(
            "SELECT reply_id, run_state, batch_state, admission_status,"
            " rejection_code, billable, local_version FROM business_pending_reply"
            " WHERE session_id=? ORDER BY started_at, reply_id",
            (session_id,),
        ).fetchall()
    keys = (
        "reply_id",
        "run_state",
        "batch_state",
        "admission_status",
        "rejection_code",
        "billable",
        "local_version",
    )
    return [dict(zip(keys, row, strict=False)) for row in rows]


def _wait_pending(
    data_root: Path, account_id: str, session_id: str, run_state: str, timeout_s: int = 60
) -> dict:
    """等待会话出现指定 run_state 的 pending 行并返回该行。"""
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        for row in _pending_rows(data_root, account_id, session_id):
            if row["run_state"] == run_state:
                return row
        time.sleep(1)
    raise AssertionError(
        f"会话 {session_id} {timeout_s}s 内未出现 run_state={run_state} 的"
        f" pending 行；当前行：{_pending_rows(data_root, account_id, session_id)}"
    )


def _wait_pending_any(
    data_root: Path, account_id: str, session_id: str, timeout_s: int = 60
) -> dict:
    """等待会话出现任一 pending 行（REPLY_START 已落行；轮可能快速终态化）。"""
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        rows = _pending_rows(data_root, account_id, session_id)
        if rows:
            return rows[0]
        time.sleep(1)
    raise AssertionError(
        f"会话 {session_id} {timeout_s}s 内未出现 pending 行"
    )


def _outbox_rows(data_root: Path, account_id: str, reply_id: str) -> list[str]:
    db_path = data_root / "accounts" / account_id / "platform.db"
    with sqlite3.connect(db_path) as conn:
        rows = conn.execute(
            "SELECT payload_json FROM business_settle_outbox WHERE reply_id=?",
            (reply_id,),
        ).fetchall()
    return [str(row[0]) for row in rows]


def test_l5c_zero_balance_kernel_layer_rejection(
    stack, upstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """零余额：send 正常受理（无入口门）；轮内守卫在触达上游前拒发（§11.4 积分耗尽）。"""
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
    data_root = stack["data_root"]
    account_id = account["account_id"]

    base, kernel_server = _armed_kernel(stack, monkeypatch, account)
    try:
        with httpx.Client(
            base_url=base,
            headers=auth_headers(account_id),
            trust_env=False,
            timeout=60,
        ) as c:
            view = _setup_session(c, account, gateway_token)
            # 无入口预检门：send 正常受理；云端预检为登记语义（零余额可登记，
            # §11.4 积分耗尽走逐调用守卫 stopped/partial_due_to_credit 终态）
            _cmid, _record = _send_round_message(c, view["session_id"], "零余额直接发送。")
            pending = _wait_pending(data_root, account_id, view["session_id"], "terminal")
            # 内核存活期内等封账（结算经 outbox worker 周期投递，间隔 30s）
            settled = _wait_round(pending["reply_id"], timeout_s=90)
            outbox = _outbox_rows(data_root, account_id, pending["reply_id"])
    finally:
        probe._stop_server(kernel_server)

    assert pending["billable"] == 1
    assert pending["batch_state"] == "yes"  # 预检登记成功（批次已建）
    assert pending["admission_status"] == "accepted"  # 拒绝不在准入，在逐调用守卫
    assert settled["finished_reason"] == "partial_due_to_credit"  # §11.4 积分耗尽
    assert settled["stop_reason"] == "credit_exhausted"
    assert settled["settled"] == 0
    assert settled["platform_covered"] == 0
    assert _UPSTREAM_CALLS == []  # 守卫前置：模型调用未触达上游
    assert len(outbox) == 1  # 唯一结算行
    assert "partial_due_to_credit" in outbox[0]
    assert "credit_exhausted" in outbox[0]


def test_l5c_inflight_exhaustion_graceful_close_and_recharge_new_round(
    stack, upstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """在途耗尽：仅已发出单次调用完成；充值后 send 新轮（不复活旧轮）。"""
    global _READ_TARGET
    stamp = int(time.time())
    _seed_channel(upstream)
    account = _register_via_kernel(
        stack["kernel"], stack["server_log"], f"l5c-burn-{stamp}@example.com"
    )
    account_id = account["account_id"]
    bearer = f"Bearer {account['access_token']}"
    gateway_token = _device_and_gateway_token(stack["kernel"], account)
    data_root = stack["data_root"]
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
            session_id = view["session_id"]
            # 工具循环目标：执行根内预置文件（首轮 Read → 二次模型调用触发守卫）
            read_target = Path(view["bound"]["execution_root"]) / "l5c-note.txt"
            read_target.parent.mkdir(parents=True, exist_ok=True)
            read_target.write_text("L5 优雅收尾证据文件", encoding="utf-8")
            _READ_TARGET = str(read_target)

            _cmid_one, _rec_one = _send_round_message(
                c, session_id, "读取执行根内的 l5c-note.txt 并总结。"
            )
            reply_one = _wait_pending_any(data_root, account_id, session_id)["reply_id"]
            # 内核存活期内等封账（结算经 outbox worker 周期投递，间隔 30s）
            settled_one = _wait_round(reply_one, timeout_s=90)

            # 充值 → send 新轮（新 client_message_id→新 reply_id）→ 新轮正常完成
            _seed_lot("lotl5ctop001", account_id, "50")
            _cmid_two, _rec_two = _send_round_message(c, session_id, "充值后的新轮。")
            deadline = time.time() + 60
            reply_two = None
            while time.time() < deadline and reply_two is None:
                for row in _pending_rows(data_root, account_id, session_id):
                    if row["reply_id"] != reply_one:
                        reply_two = row["reply_id"]
                        break
                if reply_two is None:
                    time.sleep(1)
            assert reply_two is not None, "充值后未产生新轮 pending"
            assert reply_two != reply_one  # 充值不复活旧轮：新轮新 reply_id
            settled_two = _wait_round(reply_two, timeout_s=90)
            deadline = time.time() + 60
            terminal_two = None
            while time.time() < deadline and terminal_two is None:
                for row in _pending_rows(data_root, account_id, session_id):
                    if row["reply_id"] == reply_two and row["run_state"] == "terminal":
                        terminal_two = row
                        break
                if terminal_two is None:
                    time.sleep(1)
            assert terminal_two is not None, "新轮 pending 未落 terminal"
    finally:
        probe._stop_server(kernel_server)

    kinds = [call["kind"] for call in _UPSTREAM_CALLS]
    # 旧轮仅已发出的单次模型调用完成：守卫在 TOOL_CALL_START 前拒发新执行
    # （§5.5.2-5，工具不再执行、无第二次调用）；充值新轮单次文本调用完成。
    assert kinds == ["first", "final"]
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
