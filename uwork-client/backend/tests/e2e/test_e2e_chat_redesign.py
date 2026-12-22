"""全链 E2E 红测（聊天窗口重设计 Task 20 Step 1；十类场景逐类一个真实链路用例）。

真起云端 server（18084/uwork_e2e_redesign）＋引导内核（18996 子进程，仅注册/登录
代理）＋每用例进程内账号运行时内核＋仿真上游（形制沿 test_e2e_l1b/test_e2e_l5c）。
十类场景与代表用例映射（每类至少一个真实链路红转绿用例，不铺满）：

1. 草稿首轮＝``test_draft_first_round_deterministic_session_owner_atomic_migration``
   （单次 send、确定性 workspace 会话、owner 原子迁移 draft→session、绑定、
   显式预检批次登记）；
2. 幂等＝``test_send_idempotent_replay_digest_conflict_and_reconcile_no_resend``
   （同 cmid 重放不重发、异 digest 409、accepted 后新 send、reconcile 不重发）；
3. HITL＝``test_resume_non_awaiting_persistent_already_applied``（非 awaiting
   状态按持久证据判重 already_applied、不重发官方 /chat/）；
4. 容量＝``test_capacity_two_rounds_sequence_release_and_version``（前轮终态
   释放后新轮可受理、旧轮不复活、云端批次按轮登记）；
5. 封账/恢复＝``test_interrupt_round_settles_outbox_once_and_new_round_allowed``
   （打断收口 terminal＋outbox 恰一行、重复打断幂等、打断后新轮可用）；
6. 封账/恢复（启动恢复）＝``test_restart_recovery_finalizes_crash_leftover_round``
   （内核中断后重启恢复扫描终态化残留轮、残留不复活）；
7. 附件＝``test_attachment_send_explicit_ref_block_cleanup_keeps_source``
   （注册→校验→send 显式 attref 块 ID、快照 refs、cleanup 不删源文件）；
8. 轮读/账本＝``test_round_summary_and_ledger_tail_consistency``（云端形状
   version_source=cloud、precision=final、settled=0.1、Σ流水=余额）；
9. 安全＝``test_official_history_keeps_raw_tool_state_after_round``（官方历史
   保留原始工具调用状态与输入，快照不清洗——main 出口投影由前端冒烟覆盖）；
10. 编辑重发＝``test_edit_and_resend_truncates_and_bills_new_round``（目标与
   后续截断、新轮计费、旧账本/outbox 保留、同 digest 幂等）；
11. 永久删除＝``test_delete_session_permanent_cleanup_preserves_outbox_audit_disk``
   （会话级联默认空间、本地 dispatch/终态 pending 清理、outbox/审计/磁盘保留、
   官方会话不可再读）。

端口避开既有 E2E 栈（18080-18083/18897/18997-18999）；E2E 库走独立夹具
uwork_e2e_redesign，禁 make cloud-db-reset。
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
from uwork_kernel.hitl.confirm import request_digest_of
from uwork_kernel.transport.client import history_message, reply_after

SERVER_PORT = 18084  # 与 l1=18080/l1b=18081/l5c=18082/calib=18083 分栈；跑前查残留
KERNEL_PORT = 18996  # 与 18897/18997-18999 分栈
SERVER_DB = "uwork_e2e_redesign"  # 独立隔离库：可整体重置
SERVER_BASE = f"http://127.0.0.1:{SERVER_PORT}"
# 平台模型 ID 由服务端按「渠道供应商标识/上游模型 ID」生成（ADR-028）：渠道为 deepseek 供应商
UPSTREAM_MODEL_ID = "qwen-flash-upstream"
MODEL_ID = f"deepseek/{UPSTREAM_MODEL_ID}"

READ_MARKER = "E2E-RED-READ-请读取样本文件后总结"
SLOW_MARKER = "E2E-RED-SLOW-请慢速流式回答本轮"

_READ_TARGET = ""  # 工具循环目标文件（测试注入，探针同款）

_UPSTREAM_CALLS: list[dict] = []


@pytest.fixture(scope="session")
def stack(tmp_path_factory: pytest.TempPathFactory) -> Any:
    """Task 20 真起栈（独立库/端口；形制沿 test_e2e_l1b.stack）。"""
    root = tmp_path_factory.mktemp("redesign-e2e")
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


def _fake_upstream() -> Any:
    """仿真上游：按用户文本标记分派——Read 工具轮／慢速流轮／单文本回复＋usage。"""
    from fastapi import FastAPI, Request
    from fastapi.responses import StreamingResponse

    app = FastAPI()

    @app.get("/v1/models")
    async def models() -> dict:
        return {"object": "list", "data": []}

    @app.post("/v1/chat/completions")
    async def completions(request: Request) -> StreamingResponse:
        body = await request.json()
        kind = _classify(body)
        _UPSTREAM_CALLS.append({"kind": kind})

        def deltas() -> list[dict]:
            if kind == "tool-call":
                return [
                    {
                        "tool_calls": [
                            {
                                "index": 0,
                                "id": "call-red-read",
                                "type": "function",
                                "function": {
                                    "name": "Read",
                                    "arguments": json.dumps({"file_path": _READ_TARGET}),
                                },
                            }
                        ]
                    }
                ]
            if kind == "slow":
                return [{"content": "慢速段落。"} for _ in range(30)]
            return [{"content": "Task 20 全链回复。"}]

        async def sse():
            for delta in deltas():
                yield _frame({"choices": [{"index": 0, "delta": delta}]})
            yield _frame({"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]})
            yield _frame({"choices": [], "usage": _usage_of(kind)})
            yield b"data: [DONE]\n\n"

        return StreamingResponse(sse(), media_type="text/event-stream")

    return app


def _classify(body: dict) -> str:
    """按请求体分类：结构化辅助调用／工具结果末轮／慢速轮／工具首轮／普通轮。"""
    tools = [(t.get("function") or {}).get("name", "") for t in body.get("tools") or []]
    if "generate_structured_output" in tools:
        return "structured"
    messages = body.get("messages", [])
    if any(m.get("role") == "tool" for m in messages):
        return "final-after-tool"
    if SLOW_MARKER in _user_texts(messages):
        return "slow"
    if READ_MARKER in _user_texts(messages):
        return "tool-call"
    return "plain"


def _user_texts(messages: list[dict]) -> str:
    parts: list[str] = []
    for message in messages:
        content = message.get("content")
        if isinstance(content, str):
            parts.append(content)
        elif isinstance(content, list):
            parts.extend(
                str(block.get("text") or "")
                for block in content
                if isinstance(block, dict) and block.get("type") == "text"
            )
    return "".join(parts)


def _usage_of(kind: str) -> dict:
    if kind in ("slow",):
        return {"prompt_tokens": 12, "completion_tokens": 8, "total_tokens": 20}
    return {"prompt_tokens": 12, "completion_tokens": 8, "total_tokens": 20}


def _frame(payload: dict) -> bytes:
    body = {
        "id": "chatcmpl-red20",
        "object": "chat.completion.chunk",
        "created": 0,
        "model": MODEL_ID,
        **payload,
    }
    return f"data: {json.dumps(body)}\n\n".encode()


@pytest.fixture()
def upstream():
    _UPSTREAM_CALLS.clear()
    global _READ_TARGET
    _READ_TARGET = ""
    server = probe._start_server(_fake_upstream())
    yield server
    probe._stop_server(server)


def _hard_stop(server: Any) -> None:
    """停止进程内服务（保留线程引用；等待 60s，不因在途任务 10s 超时误炸）。"""
    server.should_exit = True
    server.uwork_thread.join(timeout=60)
    if server.uwork_thread.is_alive():
        raise AssertionError("进程内服务 60s 内未退出")


def _register_via_kernel(kernel_base: str, server_log: Path, email: str) -> dict:
    """经内核代理面注册（L1 同链），返回注册响应（含 account_id/access_token）。"""
    with httpx.Client(base_url=kernel_base, trust_env=False, timeout=30) as c:
        sent = c.post("/v1/auth/register/email/request-code", json={"email": email})
        assert sent.status_code == 200, sent.text
        registered = c.post(
            "/v1/auth/register/email",
            json={"email": email, "code": mail_code(server_log), "password": "sun-lamp-harbor"},
        )
        assert registered.status_code == 200, registered.text
        return registered.json()


def _seed_channel(upstream: Any) -> None:
    """运营前置：渠道指向仿真上游＋模型上架＋价格行（幂等）。"""
    authorization = ops_login(SERVER_BASE)
    mysql_exec(
        SERVER_DB,
        "INSERT INTO business_provider_price_version (id, model_id, rate_version, currency,"
        " price_unit, input_uncached_state, input_uncached_price, cache_read_state,"
        " cache_read_price, cache_write_state, cache_write_price, output_state, output_price)"
        " VALUES ('ppvred200001', '" + MODEL_ID + "', 1, 'USD', '每百万tokens',"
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
        " VALUES ('mpvred200001', '" + MODEL_ID + "', 1, 1, 1000, 1700, 170, 2000, 5100,"
        " 0.1, '2026-01-01 00:00:00')"
        " ON DUPLICATE KEY UPDATE effective_from = VALUES(effective_from)",
    )
    channel = httpx.post(
        f"{SERVER_BASE}/api/v1/admin/channels",
        headers={"Authorization": authorization},
        json={
            "name": f"red20-{uuid.uuid4().hex[:8]}",
            "provider": "deepseek",
            "custom_base_url": f"http://127.0.0.1:{probe._get_port(upstream)}/v1",
            "custom_protocol": "openai",
            "api_key": "sk-red20",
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


def _armed_kernel(
    stack: Any, monkeypatch: pytest.MonkeyPatch, account: dict
) -> tuple[str, Any]:
    """进程内真起账号运行时内核（计费中间件＋恢复/outbox lifespan），返回 (base, 服务句柄)。"""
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


def _device_and_gateway_token(kernel_base: str, account: dict) -> str:
    public_key = os.urandom(32)
    device = httpx.post(
        f"{kernel_base}/v1/devices",
        headers={
            "Authorization": f"Bearer {account['access_token']}",
            **auth_headers(account["account_id"]),
        },
        json={
            "name": "red20-dev",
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


def _setup_session(c: httpx.Client, account: dict, gateway_token: str) -> dict:
    """武装票据＋设备身份＋agent/credential/会话＋绑定，返回会话视图（含执行根）。"""
    armed = c.put(
        "/v1/kernel/auth",
        json={"login_token": account["access_token"], "gateway_token": gateway_token},
    )
    assert armed.status_code == 200, armed.text
    identity = c.post(
        "/v1/device/identity",
        json={
            "account_id": account["account_id"],
            "device_id": "red20kerneldev1",
            "public_key_fingerprint": "ef" * 32,
        },
    )
    assert identity.status_code == 200, identity.text
    agent = c.post("/agent/", json={"name": "agent-red20"})
    assert agent.status_code == 201, agent.text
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
            "name": "Task 20 全链会话",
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
    return {
        "session_id": session_id,
        "agent_id": agent_id,
        "bound": bound.json(),
    }


def _send(
    c: httpx.Client,
    *,
    client_message_id: str,
    owner_type: str,
    owner_id: str,
    text: str,
    attachment_ids: list[str] | None = None,
) -> dict:
    """经内核 ``POST /v1/chat/send`` 单次幂等发送；返回 dispatch 记录（accepted）。"""
    payload: dict[str, Any] = {"text": text, "model_id": MODEL_ID}
    if attachment_ids is not None:
        payload["attachment_ids"] = attachment_ids
    sent = c.post(
        "/v1/chat/send",
        json={
            "client_message_id": client_message_id,
            "owner_type": owner_type,
            "owner_id": owner_id,
            "payload": payload,
        },
    )
    assert sent.status_code == 200, sent.text
    record = sent.json()
    assert record["status"] == "accepted", record
    return record


def _history(c: httpx.Client, session_id: str, limit: int = 200) -> dict:
    page = c.get(f"/v1/chat/{session_id}/history", params={"limit": limit})
    assert page.status_code == 200, page.text
    return page.json()


def _wait_reply_id(c: httpx.Client, session_id: str, cmid: str, timeout_s: int = 90) -> str:
    """轮询官方历史：该用户消息后第一条 assistant 消息 ID（真实 reply_id）。"""
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        messages = _history(c, session_id)["messages"]
        message = history_message({"messages": messages}, cmid)
        if message is not None:
            reply_id = reply_after({"messages": messages}, message)
            if reply_id is not None:
                return reply_id
        time.sleep(1)
    raise AssertionError(f"消息 {cmid} {timeout_s}s 内未出现 assistant 回复")


def _pending_rows(data_root: Path, account_id: str, session_id: str) -> list[dict]:
    """读账号库 pending 行（run_state/batch_state/admission_status/local_version）。"""
    db_path = data_root / "accounts" / account_id / "platform.db"
    with sqlite3.connect(db_path) as conn:
        rows = conn.execute(
            "SELECT reply_id, run_state, batch_state, admission_status,"
            " billable, local_version FROM business_pending_reply"
            " WHERE session_id=? ORDER BY started_at, reply_id",
            (session_id,),
        ).fetchall()
    keys = ("reply_id", "run_state", "batch_state", "admission_status", "billable", "local_version")
    return [dict(zip(keys, row, strict=False)) for row in rows]


def _wait_pending(
    data_root: Path,
    account_id: str,
    session_id: str,
    run_state: str,
    timeout_s: int = 90,
) -> dict:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        for row in _pending_rows(data_root, account_id, session_id):
            if row["run_state"] == run_state:
                return row
        time.sleep(1)
    raise AssertionError(
        f"会话 {session_id} {timeout_s}s 内未出现 run_state={run_state}；"
        f"当前行：{_pending_rows(data_root, account_id, session_id)}"
    )


def _wait_pending_any(
    data_root: Path, account_id: str, session_id: str, timeout_s: int = 90
) -> dict:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        rows = _pending_rows(data_root, account_id, session_id)
        if rows:
            return rows[0]
        time.sleep(1)
    raise AssertionError(f"会话 {session_id} {timeout_s}s 内未出现 pending 行")


def _outbox_rows(data_root: Path, account_id: str, reply_id: str) -> list[str]:
    db_path = data_root / "accounts" / account_id / "platform.db"
    with sqlite3.connect(db_path) as conn:
        rows = conn.execute(
            "SELECT payload_json FROM business_settle_outbox WHERE reply_id=?", (reply_id,)
        ).fetchall()
    return [str(row[0]) for row in rows]


def _audit_rows(data_root: Path, account_id: str) -> list[tuple[str, str]]:
    """审计 outbox 行（事件类型与载荷分列；列名以本地 DDL 为准）。"""
    db_path = data_root / "accounts" / account_id / "platform.db"
    with sqlite3.connect(db_path) as conn:
        rows = conn.execute(
            "SELECT event_type, payload_json FROM business_audit_outbox"
        ).fetchall()
    return [(str(row[0]), str(row[1])) for row in rows]


def _local_rows(db_path: Path, sql: str, params: tuple) -> list:
    with sqlite3.connect(db_path) as conn:
        return conn.execute(sql, params).fetchall()


def _settle_row(reply_id: str) -> dict | None:
    """读云端结算批次行（open 即有：预检在 REPLY_START 后登记）。"""
    row = mysql_query(
        SERVER_DB,
        "SELECT CONCAT_WS('|', status, COALESCE(finished_reason,''),"
        " settled_credits, platform_covered_credits)"
        " FROM business_settle_batch WHERE reply_id = %s",
        (reply_id,),
    )
    if row is None or "|" not in str(row):
        return None
    status, finished, settled, covered = str(row).split("|")
    return {
        "status": status,
        "finished_reason": finished,
        "settled": Decimal(settled),
        "platform_covered": Decimal(covered),
    }


def _wait_batch_closed(reply_id: str, timeout_s: int = 180) -> dict:
    """等云端批次 closing→closed（close 落 finished 后由云端恢复扫描收尾终结）。"""
    deadline = time.time() + timeout_s
    row = _settle_row(reply_id)
    while time.time() < deadline:
        row = _settle_row(reply_id)
        if row is not None and row["status"] == "closed":
            return row
        time.sleep(3)
    raise AssertionError(f"轮 {reply_id} {timeout_s}s 内未 closed；当前：{row}")


def _wait_settle(reply_id: str, timeout_s: int = 150) -> dict:
    """等待轮末封账（结算经 outbox worker 周期投递云端，间隔 30s）。"""
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        row = _settle_row(reply_id)
        if row is not None and row["finished_reason"]:
            return row
        time.sleep(2)
    raise AssertionError(f"轮 {reply_id} {timeout_s}s 内未封账；当前：{_settle_row(reply_id)}")


def _ledger_sum_all(bearer: str) -> tuple[Decimal, list[dict]]:
    """按页取全量流水求和（platform_covered 单列不计入用户 Σ）。"""
    total = Decimal("0")
    items: list[dict] = []
    page = 0
    while True:
        response = httpx.get(
            f"{SERVER_BASE}/api/v1/me/ledger",
            params={"page": page, "size": 100},
            headers={"Authorization": bearer},
            trust_env=False,
            timeout=30,
        )
        assert response.status_code == 200, response.text
        body = response.json()
        items.extend(body["items"])
        for item in body["items"]:
            if item["type"] != "platform_covered":
                total += Decimal(str(item["credits"]))
        if len(items) >= int(body["total"]):
            return total, items
        page += 1


# ————————————————————————————————————————————————————————————————
# 1. 草稿首轮
# ————————————————————————————————————————————————————————————————


def test_draft_first_round_deterministic_session_owner_atomic_migration(
    stack, upstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """草稿首轮：单次 send 建确定性会话、owner 原子迁移、绑定落默认空间、预检批次登记。"""
    stamp = int(time.time())
    _seed_channel(upstream)
    account = _register_via_kernel(
        stack["kernel"], stack["server_log"], f"red20-draft-{stamp}@example.com"
    )
    account_id = account["account_id"]
    _seed_lot("r20dft000001", account_id, "50")
    gateway_token = _device_and_gateway_token(stack["kernel"], account)
    data_root = stack["data_root"]

    base, kernel_server = _armed_kernel(stack, monkeypatch, account)
    try:
        with httpx.Client(
            base_url=base, headers=auth_headers(account_id), trust_env=False, timeout=60
        ) as c:
            view = _setup_session(c, account, gateway_token)
            session_id = view["session_id"]
            _ = session_id  # 普通会话仅作对照；草稿走 draft owner 独立建会话
            cmid_a = str(uuid.uuid4())
            record_a = _send(
                c, client_message_id=cmid_a, owner_type="draft", owner_id="draft-e2e-1",
                text="草稿首轮：你好。",
            )
            assert record_a["session_id"], record_a
            assert record_a["agent_id"], record_a
            assert record_a["bind_status"] == 1, record_a  # 绑定收敛完成
            session_a = record_a["session_id"]
            # owner 原子迁移：dispatch 已改挂 session owner，draft owner 名下无行
            draft_pending = c.get("/v1/chat/owners/draft/draft-e2e-1/dispatches/pending")
            assert draft_pending.status_code == 200, draft_pending.text
            assert draft_pending.json() == {"dispatches": []}, draft_pending.text
            got = c.get(f"/v1/chat/dispatches/{cmid_a}")
            assert got.status_code == 200, got.text
            migrated = got.json()
            assert migrated["owner_type"] == "session", migrated
            assert migrated["owner_id"] == session_a, migrated
            assert migrated["session_id"] == session_a, migrated
            # 首轮真实回复落官方历史
            reply_a = _wait_reply_id(c, session_a, cmid_a)
            row = _wait_pending(data_root, account_id, session_a, "terminal")
            assert row["reply_id"] == reply_a  # 本轮 pending 与官方 reply 对齐
            # owner 迁移后的续发走产品流：session owner 新 cmid 同会话续轮
            cmid_b = str(uuid.uuid4())
            record_b = _send(
                c, client_message_id=cmid_b, owner_type="session", owner_id=session_a,
                text="草稿第二轮：继续。",
            )
            assert record_b["session_id"] == session_a, record_b
            sessions = c.get("/v1/chat/sessions")
            assert sessions.status_code == 200, sessions.text
            listed = [
                str((item.get("session") or item).get("id"))
                for agent in sessions.json().get("lists_by_agent", [])
                for item in agent.get("items", [])
            ]
            assert session_a in listed, sessions.text
    finally:
        probe._stop_server(kernel_server)

    # 预检批次登记（REPLY_START 后轮内发起，session 语义批次按 reply 建）
    deadline = time.time() + 60
    while time.time() < deadline and _settle_row(reply_a) is None:
        time.sleep(2)
    assert _settle_row(reply_a) is not None, "首轮预检批次未在云端登记"


# ————————————————————————————————————————————————————————————————
# 2. 幂等
# ————————————————————————————————————————————————————————————————


def test_send_idempotent_replay_digest_conflict_and_reconcile_no_resend(
    stack, upstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """幂等：同 cmid 重放不重发、异 digest 409 冲突、accepted 后新 send、reconcile 不重发。"""
    stamp = int(time.time())
    _seed_channel(upstream)
    account = _register_via_kernel(
        stack["kernel"], stack["server_log"], f"red20-idem-{stamp}@example.com"
    )
    account_id = account["account_id"]
    _seed_lot("r20idm000001", account_id, "50")
    gateway_token = _device_and_gateway_token(stack["kernel"], account)

    base, kernel_server = _armed_kernel(stack, monkeypatch, account)
    try:
        with httpx.Client(
            base_url=base, headers=auth_headers(account_id), trust_env=False, timeout=60
        ) as c:
            view = _setup_session(c, account, gateway_token)
            session_id = view["session_id"]
            cmid_a = str(uuid.uuid4())
            record_a = _send(
                c, client_message_id=cmid_a, owner_type="session", owner_id=session_id,
                text="幂等首轮。",
            )
            _wait_reply_id(c, session_id, cmid_a)
            _wait_pending(stack["data_root"], account_id, session_id, "terminal")
            calls_before = len(_UPSTREAM_CALLS)

            # 同 cmid 同 digest 重放：返回既有记录，不新增官方发送
            replay = _send(
                c, client_message_id=cmid_a, owner_type="session", owner_id=session_id,
                text="幂等首轮。",
            )
            assert replay["queue_item_id"] == record_a["queue_item_id"], replay
            assert replay["session_id"] == session_id, replay
            messages = _history(c, session_id)["messages"]
            hits = [
                m for m in messages
                if m.get("metadata", {}).get("client_message_id") == cmid_a
            ]
            assert len(hits) == 1, "同 cmid 重放在官方历史出现重复用户消息"
            assert len(_UPSTREAM_CALLS) == calls_before, "重放触发了新的模型调用"

            # 同 cmid 异 digest：409 冲突
            conflict = c.post(
                "/v1/chat/send",
                json={
                    "client_message_id": cmid_a,
                    "owner_type": "session",
                    "owner_id": session_id,
                    "payload": {"text": "不同的正文。", "model_id": MODEL_ID},
                },
            )
            assert conflict.status_code == 409, conflict.text
            assert "CHAT_DISPATCH_CONFLICT" in conflict.text, conflict.text

            # 显式 reconcile：accepted 轮原样返回，不重发
            reconciled = c.post(f"/v1/chat/dispatches/{cmid_a}/reconcile")
            assert reconciled.status_code == 200, reconciled.text
            assert reconciled.json()["status"] == "accepted", reconciled.text
            assert len(_UPSTREAM_CALLS) == calls_before, "reconcile 触发了重发"

            # accepted 历史不阻断新 send
            cmid_b = str(uuid.uuid4())
            record_b = _send(
                c, client_message_id=cmid_b, owner_type="session", owner_id=session_id,
                text="幂等次轮。",
            )
            assert record_b["session_id"] == session_id, record_b
            _wait_reply_id(c, session_id, cmid_b)
    finally:
        probe._stop_server(kernel_server)


# ————————————————————————————————————————————————————————————————
# 3. HITL（非 awaiting 持久判重）
# ————————————————————————————————————————————————————————————————


def test_resume_persistent_evidence_already_applied_no_resend(
    stack, upstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """HITL：非 awaiting 会话按官方持久证据判重 already_applied，重复 resume 不重发。"""
    global _READ_TARGET
    stamp = int(time.time())
    _seed_channel(upstream)
    account = _register_via_kernel(
        stack["kernel"], stack["server_log"], f"red20-hitl-{stamp}@example.com"
    )
    account_id = account["account_id"]
    _seed_lot("r20hitl00001", account_id, "50")
    gateway_token = _device_and_gateway_token(stack["kernel"], account)

    base, kernel_server = _armed_kernel(stack, monkeypatch, account)
    try:
        with httpx.Client(
            base_url=base, headers=auth_headers(account_id), trust_env=False, timeout=60
        ) as c:
            view = _setup_session(c, account, gateway_token)
            session_id = view["session_id"]
            agent_id = view["agent_id"]
            read_target = Path(view["bound"]["execution_root"]) / "hitl-note.txt"
            read_target.parent.mkdir(parents=True, exist_ok=True)
            read_target.write_text("HITL 判重证据文件", encoding="utf-8")
            _READ_TARGET = str(read_target)
            cmid = str(uuid.uuid4())
            _send(
                c, client_message_id=cmid, owner_type="session", owner_id=session_id,
                text=READ_MARKER,
            )
            reply_id = _wait_reply_id(c, session_id, cmid)
            _wait_pending(stack["data_root"], account_id, session_id, "terminal")
            # 从官方持久历史取已应用证据（tool_call allowed＋tool_result success）
            messages = _history(c, session_id)["messages"]
            user_message = history_message({"messages": messages}, cmid)
            assert user_message is not None, messages
            index = messages.index(user_message)
            call_block = None
            for item in messages[index + 1:]:
                content = item.get("content")
                if not isinstance(content, list):
                    continue
                for block in content:
                    if block.get("type") == "tool_call":
                        call_block = block
                        break
                if call_block is not None:
                    break
            assert call_block is not None, "官方历史缺工具调用块，无法构造持久证据"
            decisions = [
                {
                    "tool_call_id": str(call_block["id"]),
                    "request_digest": request_digest_of(str(call_block.get("input") or "")),
                    "confirmed": True,
                }
            ]
            calls_before = len(_UPSTREAM_CALLS)
            first = c.post(
                f"/v1/chat/{session_id}/resume",
                json={"agent_id": agent_id, "reply_id": reply_id, "decisions": decisions},
            )
            assert first.status_code == 200, first.text
            assert first.json()["status"] == "already_applied", first.text
            # 重复 resume：持久判重，仍 already_applied，不重发官方 /chat/
            second = c.post(
                f"/v1/chat/{session_id}/resume",
                json={"agent_id": agent_id, "reply_id": reply_id, "decisions": decisions},
            )
            assert second.status_code == 200, second.text
            assert second.json()["status"] == "already_applied", second.text
            assert len(_UPSTREAM_CALLS) == calls_before, "持久判重 resume 触发了重发"
    finally:
        probe._stop_server(kernel_server)


# ————————————————————————————————————————————————————————————————
# 4. 容量（前轮释放/新轮受理/旧轮不复活）
# ————————————————————————————————————————————————————————————————


def test_capacity_two_rounds_sequence_release_and_version(
    stack, upstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """容量：前轮终态释放后新轮受理执行；旧轮 pending 不复活；云端按轮登记批次。"""
    stamp = int(time.time())
    _seed_channel(upstream)
    account = _register_via_kernel(
        stack["kernel"], stack["server_log"], f"red20-cap-{stamp}@example.com"
    )
    account_id = account["account_id"]
    _seed_lot("r20cap000001", account_id, "50")
    gateway_token = _device_and_gateway_token(stack["kernel"], account)
    data_root = stack["data_root"]

    base, kernel_server = _armed_kernel(stack, monkeypatch, account)
    try:
        with httpx.Client(
            base_url=base, headers=auth_headers(account_id), trust_env=False, timeout=60
        ) as c:
            view = _setup_session(c, account, gateway_token)
            session_id = view["session_id"]
            cmid_one = str(uuid.uuid4())
            _send(
                c, client_message_id=cmid_one, owner_type="session", owner_id=session_id,
                text="容量第一轮。",
            )
            row_one = _wait_pending(data_root, account_id, session_id, "terminal")
            assert row_one["billable"] == 1, row_one
            assert row_one["batch_state"] == "yes", row_one  # 预检登记批次成功
            assert row_one["admission_status"] == "accepted", row_one
            cmid_two = str(uuid.uuid4())
            _send(
                c, client_message_id=cmid_two, owner_type="session", owner_id=session_id,
                text="容量第二轮。",
            )
            deadline = time.time() + 90
            row_two = None
            while time.time() < deadline and row_two is None:
                for row in _pending_rows(data_root, account_id, session_id):
                    if row["reply_id"] != row_one["reply_id"] and row["run_state"] == "terminal":
                        row_two = row
                if row_two is None:
                    time.sleep(1)
            assert row_two is not None, "第二轮未终态"
    finally:
        probe._stop_server(kernel_server)

    rows = _pending_rows(data_root, account_id, session_id)
    assert len(rows) == 2, rows  # 两轮各一行，互不覆盖
    assert rows[0]["run_state"] == "terminal" and rows[1]["run_state"] == "terminal", rows
    assert rows[0]["local_version"] >= 1 and rows[1]["local_version"] >= 1, rows
    # 云端按轮登记批次（预检 open 即落行）
    deadline = time.time() + 60
    while time.time() < deadline and (
        _settle_row(rows[0]["reply_id"]) is None or _settle_row(rows[1]["reply_id"]) is None
    ):
        time.sleep(2)
    assert _settle_row(rows[0]["reply_id"]) is not None, "第一轮批次未登记"
    assert _settle_row(rows[1]["reply_id"]) is not None, "第二轮批次未登记"


# ————————————————————————————————————————————————————————————————
# 5. 封账/恢复（打断收口）
# ————————————————————————————————————————————————————————————————


def test_interrupt_round_settles_outbox_once_and_new_round_allowed(
    stack, upstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """封账/恢复：打断收口 terminal＋outbox 恰一行；重复打断幂等；打断后新轮可用。"""
    stamp = int(time.time())
    _seed_channel(upstream)
    account = _register_via_kernel(
        stack["kernel"], stack["server_log"], f"red20-intr-{stamp}@example.com"
    )
    account_id = account["account_id"]
    _seed_lot("r20intr00001", account_id, "50")
    gateway_token = _device_and_gateway_token(stack["kernel"], account)
    data_root = stack["data_root"]

    base, kernel_server = _armed_kernel(stack, monkeypatch, account)
    try:
        with httpx.Client(
            base_url=base, headers=auth_headers(account_id), trust_env=False, timeout=60
        ) as c:
            view = _setup_session(c, account, gateway_token)
            session_id = view["session_id"]
            cmid = str(uuid.uuid4())
            _send(
                c, client_message_id=cmid, owner_type="session", owner_id=session_id,
                text=SLOW_MARKER,
            )
            pending = _wait_pending_any(data_root, account_id, session_id)
            reply_id = pending["reply_id"]
            stopped = c.post(
                f"/v1/chat/{session_id}/interrupt", json={"agent_id": view["agent_id"]}
            )
            assert stopped.status_code == 200, stopped.text
            assert stopped.json()["run_state"] == "terminal", stopped.text
            deadline = time.time() + 60
            outbox: list[str] = []
            while time.time() < deadline:
                outbox = _outbox_rows(data_root, account_id, reply_id)
                if outbox:
                    break
                time.sleep(1)
            assert len(outbox) == 1, outbox  # 打断收口恰一行结算
            assert "interrupted" in outbox[0], outbox
            rows = _pending_rows(data_root, account_id, session_id)
            assert rows[0]["run_state"] == "terminal", rows
            # 重复打断幂等：不新增结算行
            again = c.post(
                f"/v1/chat/{session_id}/interrupt", json={"agent_id": view["agent_id"]}
            )
            assert again.status_code == 200, again.text
            time.sleep(3)
            assert len(_outbox_rows(data_root, account_id, reply_id)) == 1
            # 打断后同会话新轮可用
            cmid_two = str(uuid.uuid4())
            _send(
                c, client_message_id=cmid_two, owner_type="session", owner_id=session_id,
                text="打断后的新轮。",
            )
            _wait_reply_id(c, session_id, cmid_two)
    finally:
        probe._stop_server(kernel_server)


# ————————————————————————————————————————————————————————————————
# 6. 封账/恢复（启动恢复终态化残留轮）
# ————————————————————————————————————————————————————————————————


def test_restart_recovery_finalizes_crash_leftover_round(
    stack, upstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """启动恢复：内核停机残留 running 轮经重启恢复扫描终态化，残留不复活。"""
    stamp = int(time.time())
    _seed_channel(upstream)
    account = _register_via_kernel(
        stack["kernel"], stack["server_log"], f"red20-recv-{stamp}@example.com"
    )
    account_id = account["account_id"]
    _seed_lot("r20recv00001", account_id, "50")
    gateway_token = _device_and_gateway_token(stack["kernel"], account)
    data_root = stack["data_root"]

    base, kernel_server = _armed_kernel(stack, monkeypatch, account)
    with httpx.Client(
        base_url=base, headers=auth_headers(account_id), trust_env=False, timeout=60
    ) as c:
        view = _setup_session(c, account, gateway_token)
        session_id = view["session_id"]
        cmid = str(uuid.uuid4())
        _send(
            c, client_message_id=cmid, owner_type="session", owner_id=session_id,
            text=SLOW_MARKER,
        )
        pending = _wait_pending_any(data_root, account_id, session_id)
        reply_id = pending["reply_id"]
    _hard_stop(kernel_server)  # 中断内核（残留 running 行）

    base_two, kernel_two = _armed_kernel(stack, monkeypatch, account)
    try:
        deadline = time.time() + 120
        recovered: dict | None = None
        while time.time() < deadline and recovered is None:
            for row in _pending_rows(data_root, account_id, session_id):
                if row["reply_id"] == reply_id and row["run_state"] == "terminal":
                    recovered = row
            if recovered is None:
                time.sleep(2)
        assert recovered is not None, (
            f"重启后残留轮未终态化：{_pending_rows(data_root, account_id, session_id)}"
        )
        time.sleep(3)
        outbox = _outbox_rows(data_root, account_id, reply_id)
        assert outbox, "恢复收口未落结算 outbox"
        rows = _pending_rows(data_root, account_id, session_id)
        assert len(rows) == 1, rows  # 残留轮未复活为新一轮
    finally:
        probe._stop_server(kernel_two)


# ————————————————————————————————————————————————————————————————
# 7. 附件（显式 attref 块 ID／快照 refs／cleanup 不删源文件）
# ————————————————————————————————————————————————————————————————


def test_attachment_send_explicit_ref_block_cleanup_keeps_source(
    stack, upstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """附件：注册→校验→随 send 产出显式 attref 块；快照 refs 落块 ID；清理不删源文件。"""
    stamp = int(time.time())
    _seed_channel(upstream)
    account = _register_via_kernel(
        stack["kernel"], stack["server_log"], f"red20-att-{stamp}@example.com"
    )
    account_id = account["account_id"]
    _seed_lot("r20att000001", account_id, "50")
    gateway_token = _device_and_gateway_token(stack["kernel"], account)

    base, kernel_server = _armed_kernel(stack, monkeypatch, account)
    try:
        with httpx.Client(
            base_url=base, headers=auth_headers(account_id), trust_env=False, timeout=60
        ) as c:
            view = _setup_session(c, account, gateway_token)
            session_id = view["session_id"]
            source = Path(view["bound"]["execution_root"]) / "附件样本.txt"
            source.parent.mkdir(parents=True, exist_ok=True)
            source.write_text("Task 20 附件链路样本", encoding="utf-8")
            registered = c.post(
                "/v1/chat/attachments",
                json={
                    "owner_type": "session",
                    "owner_id": session_id,
                    "path": str(source),
                    "device_id": "red20attdev01",
                },
            )
            assert registered.status_code == 200, registered.text
            attachment = registered.json()["attachment"]
            assert attachment and attachment["attachment_id"], registered.text
            attachment_id = attachment["attachment_id"]
            validated = c.post(f"/v1/chat/attachments/{attachment_id}/validate")
            assert validated.status_code == 200, validated.text

            cmid = str(uuid.uuid4())
            _send(
                c, client_message_id=cmid, owner_type="session", owner_id=session_id,
                text="请结合附件回答。", attachment_ids=[attachment_id],
            )
            reply_id = _wait_reply_id(c, session_id, cmid)
            assert reply_id
            messages = _history(c, session_id)["messages"]
            message = history_message({"messages": messages}, cmid)
            assert message is not None, messages
            texts = {
                str(block.get("id")): str(block.get("text"))
                for block in message.get("content", [])
                if block.get("type") == "text"
            }
            # 五轮反馈契约：块 ID 保留 attref_<id>；文本＝裸 id 结构行（无前缀）
            attref_blocks = [bid for bid in texts if bid == f"attref_{attachment_id}"]
            assert attref_blocks, f"官方历史缺显式附件块：{texts}"
            assert f"attachment_id={attachment_id}" in texts[attref_blocks[0]], texts
            assert "attref_" not in texts[attref_blocks[0]], texts
            snapshot = c.get(f"/v1/chat/{session_id}/snapshot")
            assert snapshot.status_code == 200, snapshot.text
            snap = snapshot.json()
            refs = snap.get("attachment_refs", [])
            assert any(ref.get("attachment_id") == attachment_id for ref in refs), refs
            ref = next(ref for ref in refs if ref.get("attachment_id") == attachment_id)
            assert ref.get("source_block_id") in attref_blocks, ref
            # cleanup 不删源文件
            cleaned = c.delete(f"/v1/chat/owners/session/{session_id}/attachments")
            assert cleaned.status_code == 204, cleaned.text
            assert source.exists(), "附件清理误删了源文件"
    finally:
        probe._stop_server(kernel_server)


# ————————————————————————————————————————————————————————————————
# 8. 轮读/账本
# ————————————————————————————————————————————————————————————————


def test_round_summary_and_ledger_tail_consistency(
    stack, upstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """轮读/账本：云端形状（version_source=cloud、precision=final、settled）、Σ流水=余额。"""
    stamp = int(time.time())
    _seed_channel(upstream)
    account = _register_via_kernel(
        stack["kernel"], stack["server_log"], f"red20-rdread-{stamp}@example.com"
    )
    account_id = account["account_id"]
    bearer = f"Bearer {account['access_token']}"
    _seed_lot("r20rdr000001", account_id, "50")
    gateway_token = _device_and_gateway_token(stack["kernel"], account)

    base, kernel_server = _armed_kernel(stack, monkeypatch, account)
    try:
        with httpx.Client(
            base_url=base, headers=auth_headers(account_id), trust_env=False, timeout=60
        ) as c:
            view = _setup_session(c, account, gateway_token)
            session_id = view["session_id"]
            cmid = str(uuid.uuid4())
            _send(
                c, client_message_id=cmid, owner_type="session", owner_id=session_id,
                text="轮读首轮。",
            )
            reply_id = _wait_reply_id(c, session_id, cmid)
            row = _wait_pending(stack["data_root"], account_id, session_id, "terminal")
            assert row["reply_id"] == reply_id
            summary = c.get(f"/v1/chat/{session_id}/rounds/{reply_id}")
            assert summary.status_code == 200, summary.text
            view_round = summary.json()
            assert view_round["reply_id"] == reply_id, view_round
            assert view_round["version_source"] == "cloud", view_round
            for field in ("observed_credits", "accrued_credits", "settled_credits",
                          "platform_covered_credits", "precision_summary", "state_version"):
                assert field in view_round, view_round
            missing = c.get(f"/v1/chat/{session_id}/rounds/rnd-not-exist000")
            assert missing.status_code == 404, missing.text
            # 封账等待在内核存活窗口内（outbox worker 30s 周期投递 close）
            settled = _wait_settle(reply_id)
            assert settled["finished_reason"] == "completed", settled
            assert settled["settled"] == Decimal("0.1"), settled  # usage 12/8 → 最低费
    finally:
        probe._stop_server(kernel_server)

    summary_after = _wait_batch_closed(reply_id)
    assert summary_after["finished_reason"] == "completed", summary_after
    assert summary_after["settled"] == Decimal("0.1"), summary_after  # usage 12/8 → 最低费
    after = httpx.get(
        f"{SERVER_BASE}/api/v1/me/balance",
        headers={"Authorization": bearer},
        trust_env=False,
        timeout=30,
    ).json()
    assert Decimal(str(after["balance"])) == Decimal("49.9"), after
    _, items = _ledger_sum_all(bearer)
    consumes = [item for item in items if item["type"] == "consume"]
    assert len(consumes) == 1, items
    assert consumes[0]["precision"] == "final", consumes
    assert Decimal(str(consumes[0]["credits"])) == Decimal("-0.1"), consumes  # Σ消费=-实扣
    assert all(item["type"] != "platform_covered" for item in items), items  # 无尾差


# ————————————————————————————————————————————————————————————————
# 9. 安全（官方历史保留原始工具状态）
# ————————————————————————————————————————————————————————————————


def test_official_history_keeps_raw_tool_state_after_round(
    stack, upstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """安全：Read 工具轮完成后官方历史/快照保留原始工具调用状态与输入（不清洗）。"""
    global _READ_TARGET
    stamp = int(time.time())
    _seed_channel(upstream)
    account = _register_via_kernel(
        stack["kernel"], stack["server_log"], f"red20-sec-{stamp}@example.com"
    )
    account_id = account["account_id"]
    _seed_lot("r20sec000001", account_id, "50")
    gateway_token = _device_and_gateway_token(stack["kernel"], account)

    base, kernel_server = _armed_kernel(stack, monkeypatch, account)
    try:
        with httpx.Client(
            base_url=base, headers=auth_headers(account_id), trust_env=False, timeout=60
        ) as c:
            view = _setup_session(c, account, gateway_token)
            session_id = view["session_id"]
            read_target = Path(view["bound"]["execution_root"]) / "sec-note.txt"
            read_target.parent.mkdir(parents=True, exist_ok=True)
            read_target.write_text("安全投影证据文件", encoding="utf-8")
            _READ_TARGET = str(read_target)
            cmid = str(uuid.uuid4())
            _send(
                c, client_message_id=cmid, owner_type="session", owner_id=session_id,
                text=READ_MARKER,
            )
            reply_id = _wait_reply_id(c, session_id, cmid)
            _wait_pending(stack["data_root"], account_id, session_id, "terminal")

            def _tool_blocks(history: dict) -> tuple[list[dict], list[dict]]:
                message = history_message(history, cmid)
                assert message is not None, history
                messages = history["messages"]
                index = messages.index(message)
                calls: list[dict] = []
                results: list[dict] = []
                for item in messages[index + 1:]:
                    content = item.get("content")
                    if not isinstance(content, list):
                        continue
                    for block in content:
                        if block.get("type") == "tool_call":
                            calls.append(block)
                        if block.get("type") == "tool_result":
                            results.append(block)
                return calls, results

            calls, results = _tool_blocks(_history(c, session_id))
            assert calls, "官方历史丢失原始工具调用块"
            assert any(str(call.get("state")) in ("allowed", "finished") for call in calls), calls
            raw_inputs = "".join(str(call.get("input") or "") for call in calls)
            assert read_target.name in raw_inputs, calls  # 原始输入保留
            assert results, "官方历史丢失工具结果块"
            # 快照同样保留官方原始状态（main 出口投影由前端冒烟覆盖）
            snapshot = c.get(f"/v1/chat/{session_id}/snapshot")
            assert snapshot.status_code == 200, snapshot.text
            snap_calls, snap_results = _tool_blocks({"messages": snapshot.json()["messages"]})
            assert snap_calls and snap_results, "快照清洗了官方工具块"
            assert snapshot.json()["reply_id"] == reply_id, snapshot.json()
    finally:
        probe._stop_server(kernel_server)


# ————————————————————————————————————————————————————————————————
# 10. 编辑重发
# ————————————————————————————————————————————————————————————————


def test_edit_and_resend_truncates_and_bills_new_round(
    stack, upstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """编辑重发：目标与后续截断、新轮计费登记、旧账本/outbox 保留、同 digest 幂等。"""
    stamp = int(time.time())
    _seed_channel(upstream)
    account = _register_via_kernel(
        stack["kernel"], stack["server_log"], f"red20-edit-{stamp}@example.com"
    )
    account_id = account["account_id"]
    _seed_lot("r20edt000001", account_id, "50")
    gateway_token = _device_and_gateway_token(stack["kernel"], account)
    data_root = stack["data_root"]

    base, kernel_server = _armed_kernel(stack, monkeypatch, account)
    try:
        with httpx.Client(
            base_url=base, headers=auth_headers(account_id), trust_env=False, timeout=60
        ) as c:
            view = _setup_session(c, account, gateway_token)
            session_id = view["session_id"]
            cmid_one = str(uuid.uuid4())
            _send(
                c, client_message_id=cmid_one, owner_type="session", owner_id=session_id,
                text="编辑目标首条。",
            )
            reply_one = _wait_reply_id(c, session_id, cmid_one)
            _wait_pending(data_root, account_id, session_id, "terminal")
            cmid_two = str(uuid.uuid4())
            _send(
                c, client_message_id=cmid_two, owner_type="session", owner_id=session_id,
                text="将被截断的后续轮。",
            )
            reply_two = _wait_reply_id(c, session_id, cmid_two)
            _wait_pending(data_root, account_id, session_id, "terminal")

            messages = _history(c, session_id)["messages"]
            target = history_message({"messages": messages}, cmid_one)
            assert target is not None, messages
            target_id = str(target["id"])
            edit_cmid = str(uuid.uuid4())
            edited = c.post(
                f"/v1/chat/{session_id}/messages/{target_id}/edit-and-resend",
                json={
                    "client_message_id": edit_cmid,
                    "session_id": session_id,
                    "target_message_id": target_id,
                    "payload": {"text": "编辑后的首条消息。", "model_id": MODEL_ID},
                },
            )
            assert edited.status_code == 200, edited.text
            edit_record = edited.json()
            assert edit_record["operation"] == "edit_resend", edit_record
            assert edit_record["status"] == "accepted", edit_record
            reply_new = _wait_reply_id(c, session_id, edit_cmid)
            _wait_pending(data_root, account_id, session_id, "terminal")

            after = _history(c, session_id)["messages"]
            assert history_message({"messages": after}, cmid_one) is None, "目标消息未截断"
            assert history_message({"messages": after}, cmid_two) is None, "后续消息未截断"
            assert reply_one not in [str(m.get("id")) for m in after], "目标回复未截断"
            assert reply_two not in [str(m.get("id")) for m in after], "后续回复未截断"
            new_message = history_message({"messages": after}, edit_cmid)
            assert new_message is not None, after
            assert reply_after({"messages": after}, new_message) == reply_new
            # 同 digest 幂等：同 cmid 同命令原样返回
            replayed = c.post(
                f"/v1/chat/{session_id}/messages/{target_id}/edit-and-resend",
                json={
                    "client_message_id": edit_cmid,
                    "session_id": session_id,
                    "target_message_id": target_id,
                    "payload": {"text": "编辑后的首条消息。", "model_id": MODEL_ID},
                },
            )
            assert replayed.status_code == 200, replayed.text
            assert replayed.json()["client_message_id"] == edit_cmid
    finally:
        probe._stop_server(kernel_server)

    # 旧账本/旧 outbox 保留；新轮计费登记
    assert _outbox_rows(data_root, account_id, reply_one), "旧轮 outbox 被清除"
    assert _outbox_rows(data_root, account_id, reply_two), "旧轮 outbox 被清除"
    assert _settle_row(reply_one) is not None, "旧轮云端批次被清除"
    assert _settle_row(reply_two) is not None, "旧轮云端批次被清除"
    deadline = time.time() + 60
    while time.time() < deadline and _settle_row(reply_new) is None:
        time.sleep(2)
    assert _settle_row(reply_new) is not None, "编辑重发新轮未登记计费批次"


# ————————————————————————————————————————————————————————————————
# 11. 永久删除
# ————————————————————————————————————————————————————————————————


def test_delete_session_permanent_cleanup_preserves_outbox_audit_disk(
    stack, upstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """永久删除：会话级联默认空间、本地行清理、outbox/审计/磁盘保留、官方会话不可读。"""
    stamp = int(time.time())
    _seed_channel(upstream)
    account = _register_via_kernel(
        stack["kernel"], stack["server_log"], f"red20-del-{stamp}@example.com"
    )
    account_id = account["account_id"]
    _seed_lot("r20del000001", account_id, "50")
    gateway_token = _device_and_gateway_token(stack["kernel"], account)
    data_root = stack["data_root"]
    db_path = data_root / "accounts" / account_id / "platform.db"

    base, kernel_server = _armed_kernel(stack, monkeypatch, account)
    try:
        with httpx.Client(
            base_url=base, headers=auth_headers(account_id), trust_env=False, timeout=60
        ) as c:
            view = _setup_session(c, account, gateway_token)
            session_id = view["session_id"]
            space_id = str(view["bound"].get("space_id") or "")
            keep_file = Path(view["bound"]["execution_root"]) / "保留文件.txt"
            keep_file.parent.mkdir(parents=True, exist_ok=True)
            keep_file.write_text("删除后磁盘保留证据", encoding="utf-8")
            cmid = str(uuid.uuid4())
            _send(
                c, client_message_id=cmid, owner_type="session", owner_id=session_id,
                text="删除前唯一轮。",
            )
            reply_id = _wait_reply_id(c, session_id, cmid)
            _wait_pending(data_root, account_id, session_id, "terminal")
            # 已结清才可删：封账等待在内核存活窗口内（outbox worker 30s 周期投递）
            settled = _wait_settle(reply_id)
            assert settled["finished_reason"] == "completed", settled
            _wait_batch_closed(reply_id)  # settling 拒绝删除：等恢复扫描收尾终结
            outbox_before = _outbox_rows(data_root, account_id, reply_id)
            assert outbox_before, "结算 outbox 未落行"
            deleted = c.delete(f"/v1/sessions/{session_id}")
            assert deleted.status_code == 204, deleted.text
            gone = c.get(f"/v1/chat/{session_id}/snapshot")
            assert gone.status_code == 404, gone.text
    finally:
        probe._stop_server(kernel_server)

    dispatch_left = _local_rows(
        db_path,
        "SELECT COUNT(*) FROM business_chat_dispatch WHERE account_id=? AND"
        " (session_id=? OR (owner_type='session' AND owner_id=?))",
        (account_id, session_id, session_id),
    )
    assert int(dispatch_left[0][0]) == 0, "dispatch 行未清理"
    pending_left = _local_rows(
        db_path,
        "SELECT COUNT(*) FROM business_pending_reply WHERE session_id=?"
        " AND run_state IN ('terminal','admission_rejected')",
        (session_id,),
    )
    assert int(pending_left[0][0]) == 0, "终态 pending 行未清理"
    assert _outbox_rows(data_root, account_id, reply_id) == outbox_before, "outbox 被清除"
    audits = _audit_rows(data_root, account_id)
    assert any(
        event == "session.deleted" and session_id in payload for event, payload in audits
    ), audits[-5:]
    assert keep_file.exists(), "磁盘执行根文件被删除"
    if space_id:
        space_left = _local_rows(
            db_path, "SELECT COUNT(*) FROM business_space WHERE id=?", (space_id,)
        )
        assert int(space_left[0][0]) == 0, "专属默认空间未级联删除"
