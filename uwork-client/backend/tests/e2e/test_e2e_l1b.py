"""L1 后半链路（T-a08；内核侧 E2E）：体验套餐→默认空间会话→首轮对话→尾部消耗。

形制沿 test_e2e_l1.py（真起 server＋内核＋仿真上游；复用其会话级 stack 与
注册/登录代理链）。链路：首个运营账号（Flyway V3 种子）经运营登录端点登录
→ 经管理端创建并上架体验套餐（无种子前置，D-3；US-PLT-10 真实流程）
→ 注册即发放体验批次一次（source='trial'，TrialGrantIT 先例的 Python 侧消费）
→ 未选空间会话落默认空间（bind 省缺 space_id，D-09）
→ 经内核 ``POST /v1/chat/send`` 单次幂等发送（云端预检在官方 REPLY_START 后
由计费中间件轮内发起，§8.3）→ 轮询官方历史获取真实 reply_id（模型出网只经
云端模型网关，渠道指向仿真上游）→ 回复尾部消耗与余额（只读视图，
GET /api/v1/me/balance 与 /api/v1/me/ledger）→ ``Σ流水=余额``（按页取全量
求和；platform_covered 尾差行单列不计入——平台承担不生成用户流水，§5.5.1）。
"""

import base64
import hashlib
import json
import os
import signal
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
from uwork_kernel.transport.client import history_message, reply_after

SERVER_PORT = 18081  # 与 L1 前半（18080）分栈；跑前查端口残留
KERNEL_PORT = 18998
SERVER_DB = "uwork_e2e_l1b"  # T-a08 隔离库：不复用前半库，可重置
SERVER_BASE = f"http://127.0.0.1:{SERVER_PORT}"
# 平台模型 ID 由服务端按「渠道供应商标识/上游模型 ID」生成（ADR-028）：渠道为 deepseek 供应商
UPSTREAM_MODEL_ID = "qwen-flash-upstream"
MODEL_ID = f"deepseek/{UPSTREAM_MODEL_ID}"


@pytest.fixture(scope="session")
def stack(tmp_path_factory: pytest.TempPathFactory) -> Any:
    """L1 后半真起栈（形制沿 test_e2e_l1.stack；独立库/端口——pytest 跨模块导入
    fixture 会各自实例化，共用 18080 会撞端口）。"""
    root = tmp_path_factory.mktemp("l1b-e2e")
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


_UPSTREAM_CALLS: list[dict] = []


@pytest.fixture()
def upstream():
    _UPSTREAM_CALLS.clear()
    server = probe._start_server(_fake_upstream())
    yield server
    probe._stop_server(server)


def _fake_upstream() -> Any:
    """仿真上游：模型目录预检＋单文本回复＋usage 帧（网关实测计量→final 精度）。"""
    from fastapi import FastAPI, Request
    from fastapi.responses import StreamingResponse

    app = FastAPI()
    calls = _UPSTREAM_CALLS

    @app.get("/v1/models")
    async def models() -> dict:
        return {"object": "list", "data": []}

    @app.post("/v1/chat/completions")
    async def completions(request: Request) -> StreamingResponse:
        calls.append({"body": await request.json()})

        async def sse():
            for chunk in (
                {"delta": {"content": "L1 后半链路首轮回复。"}},
                {"delta": {}, "finish_reason": "stop"},
            ):
                yield (
                    "data: "
                    + json.dumps(
                        {
                            "id": "chatcmpl-l1b",
                            "object": "chat.completion.chunk",
                            "created": 0,
                            "model": MODEL_ID,
                            "choices": [{"index": 0, "delta": chunk["delta"]}]
                            + (
                                [{"index": 0, "delta": {}, "finish_reason": "stop"}]
                                if chunk.get("finish_reason")
                                else []
                            ),
                        }
                    )
                    + "\n\n"
                ).encode()
            yield (
                "data: "
                + json.dumps(
                    {
                        "id": "chatcmpl-l1b",
                        "object": "chat.completion.chunk",
                        "created": 0,
                        "model": MODEL_ID,
                        "choices": [],
                        "usage": {
                            "prompt_tokens": 12,
                            "completion_tokens": 8,
                            "total_tokens": 20,
                        },
                    }
                )
                + "\n\n"
            ).encode()
            yield b"data: [DONE]\n\n"

        return StreamingResponse(sse(), media_type="text/event-stream")

    return app


def _register_via_kernel(kernel_base: str, server_log: Path, email: str) -> dict:
    """经内核代理面注册（L1 前半同链），返回注册响应（含 account_id/access_token）。"""
    with httpx.Client(base_url=kernel_base, trust_env=False, timeout=30) as c:
        sent = c.post("/v1/auth/register/email/request-code", json={"email": email})
        assert sent.status_code == 200, sent.text
        code = mail_code(server_log)
        registered = c.post(
            "/v1/auth/register/email",
            json={"email": email, "code": code, "password": "sun-lamp-harbor"},
        )
        assert registered.status_code == 200, registered.text
    return registered.json()


def _publish_trial_plan(bearer: str) -> str:
    """经管理端创建并上架体验套餐。"""
    headers = {"Authorization": bearer}
    plan = httpx.post(
        f"{SERVER_BASE}/api/v1/admin/plans",
        headers=headers,
        json={
            "name": "L1 体验套餐",
            "audience": "trial",
            "price": 0,
            "billing_cycle": "one_time",
            "credits_included": 1000,
            "bonus_credits": 0,
            "validity_days": 30,
            "status": "active",
        },
        trust_env=False,
        timeout=30,
    )
    assert plan.status_code == 200, plan.text
    return plan.json()["plan_id"]


def _send_round_message(
    c: httpx.Client, session_id: str, text: str
) -> tuple[str, dict]:
    """经内核 ``POST /v1/chat/send`` 单次幂等发送（新契约唯一驱动面）。

    返回 (client_message_id, dispatch 记录)；send 受理即返回（accepted），
    官方轮在后台执行，REPLY_START 后计费中间件轮内预检（§8.3）。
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
    assert record["session_id"] == session_id
    assert record["queue_item_id"], record
    return client_message_id, record


def _wait_reply_id(c: httpx.Client, session_id: str, cmid: str, timeout_s: int = 90) -> str:
    """轮询官方历史：用户消息落库后取其后第一条 assistant 消息 ID（真实 reply_id）。"""
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        page = c.get(f"/v1/chat/{session_id}/history", params={"limit": 200})
        assert page.status_code == 200, page.text
        messages = page.json()["messages"]
        message = history_message({"messages": messages}, cmid)
        if message is not None:
            reply_id = reply_after({"messages": messages}, message)
            if reply_id is not None:
                return reply_id
        time.sleep(1)
    raise AssertionError(f"消息 {cmid} {timeout_s}s 内未在官方历史出现 assistant 回复")


def _wait_round_finished(reply_id: str, timeout_s: int = 60) -> dict:
    """轮末封账落库等待（finished_reason 由 close 同步写入；closed 由恢复扫描终态化）。"""
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        row = mysql_query(
            SERVER_DB,
            "SELECT CONCAT_WS('|', status, COALESCE(finished_reason,''),"
            " settled_credits, platform_covered_credits)"
            " FROM business_settle_batch WHERE reply_id = %s",
            (reply_id,),
        )
        if row is not None and "|" in str(row) and str(row).split("|")[1]:
            status, finished, settled, covered = str(row).split("|")
            return {
                "status": status,
                "finished_reason": finished,
                "settled": Decimal(settled),
                "platform_covered": Decimal(covered),
            }
        time.sleep(1)
    raise AssertionError(f"轮 {reply_id} {timeout_s}s 内未封账")


def _ledger_sum_all(bearer: str) -> tuple[Decimal, list[dict]]:
    """按页取全量流水求和（platform_covered 尾差行单列不计入用户 Σ，§5.5.1）。"""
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


def test_l1_second_half_trial_default_space_round_consumption(
    stack,  # noqa: F811 （复用 L1 前半真起栈）
    upstream,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    server_log = stack["server_log"]
    data_root = stack["data_root"]
    kernel_base = stack["kernel"]
    stamp = int(time.time())

    # —— 运营前置：首个运营账号经运营登录端点登录（管理端只认 admin 会话域）——
    operator_bearer = ops_login(SERVER_BASE)
    upstream_base = f"http://127.0.0.1:{probe._get_port(upstream)}"
    channel = httpx.post(
        f"{SERVER_BASE}/api/v1/admin/channels",
        headers={"Authorization": operator_bearer},
        json={
            "name": "l1b-primary",
            "provider": "deepseek",
            "custom_base_url": f"{upstream_base}/v1",
            "custom_protocol": "openai",
            "api_key": "sk-l1b",
        },
        trust_env=False,
        timeout=30,
    )
    assert channel.status_code == 200, channel.text
    channel_id = channel.json()["id"]
    added = httpx.post(
        f"{SERVER_BASE}/api/v1/admin/channels/{channel_id}/models",
        headers={"Authorization": operator_bearer},
        json={"models": [{"upstream_model_id": UPSTREAM_MODEL_ID}]},
        trust_env=False,
        timeout=30,
    )
    assert added.status_code == 200, added.text
    defaults = httpx.put(
        f"{SERVER_BASE}/api/v1/admin/models/defaults",
        params={"model_id": MODEL_ID},
        headers={"Authorization": operator_bearer},
        json={"is_available": True, "default_level": "medium"},
        trust_env=False,
        timeout=30,
    )
    assert defaults.status_code == 200, defaults.text
    mysql_exec(
        SERVER_DB,
        "INSERT INTO business_provider_price_version (id, model_id, rate_version, currency,"
        " price_unit, input_uncached_state, input_uncached_price, cache_read_state,"
        " cache_read_price, cache_write_state, cache_write_price, output_state, output_price)"
        " VALUES ('ppvl1b000001', '" + MODEL_ID + "', 1, 'USD', '每百万tokens',"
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
        " VALUES ('mpvl1b000001', '" + MODEL_ID + "', 1, 1, 1000, 1700, 170, 2000, 5100,"
        " 0.1, '2026-01-01 00:00:00')",
    )
    # 体验套餐：净库无种子——创建并上架后注册发放。
    _publish_trial_plan(operator_bearer)

    # —— 注册即发放一次（source='trial'；经内核代理注册链）——
    user = _register_via_kernel(
        kernel_base, server_log, f"l1b-user-{stamp}@example.com"
    )
    account_id = user["account_id"]
    user_bearer = f"Bearer {user['access_token']}"
    balance = httpx.get(
        f"{SERVER_BASE}/api/v1/me/balance",
        headers={"Authorization": user_bearer},
        trust_env=False,
        timeout=30,
    )
    assert balance.status_code == 200, balance.text
    balance_view = balance.json()
    assert [lot["source"] for lot in balance_view["lots"]] == ["trial"]
    assert Decimal(str(balance_view["balance"])) == Decimal("1000")
    _, ledger_initial = _ledger_sum_all(user_bearer)
    grants = [item for item in ledger_initial if item["type"] == "grant"]
    assert len(grants) == 1  # 注册即发放一次（幂等键 trial:<account> 单行）
    assert Decimal(str(grants[0]["credits"])) == Decimal("1000")

    # —— 设备与网关令牌（云端设备经内核代理注册：登录会话绑定设备）——
    public_key = os.urandom(32)
    device = httpx.post(
        f"{kernel_base}/v1/devices",
        headers={"Authorization": user_bearer, **auth_headers(account_id)},
        json={
            "name": "l1b-dev",
            "platform": "darwin",
            "public_key": base64.b64encode(public_key).decode(),
            "public_key_fingerprint": hashlib.sha256(public_key).hexdigest(),
        },
        trust_env=False,
        timeout=30,
    )
    assert device.status_code == 200, device.text
    gateway_token = httpx.post(
        f"{SERVER_BASE}/api/v1/gateway-tokens",
        headers={"Authorization": user_bearer},
        json={"device_id": device.json()["device_id"]},
        trust_env=False,
        timeout=30,
    )
    assert gateway_token.status_code == 200, gateway_token.text

    # —— 账号运行时内核（进程内真起：票据同密钥；认证经正式端点推送）——
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    from uwork_kernel.assembly.app import build_app

    app = build_app(
        data_root,
        secret=KERNEL_SECRET,
        server_url=SERVER_BASE,
        account_id=account_id,
    )
    server = probe._start_server(app)
    base = f"http://127.0.0.1:{probe._get_port(server)}"
    ticket = auth_headers(account_id)
    try:
        with httpx.Client(base_url=base, headers=ticket, trust_env=False, timeout=60) as c:
            armed = c.put(
                "/v1/kernel/auth",
                json={
                    "login_token": user["access_token"],
                    "gateway_token": gateway_token.json()["token"],
                },
            )
            assert armed.status_code == 200, armed.text
            identity = c.post(
                "/v1/device/identity",
                json={
                    "account_id": account_id,
                    "device_id": "l1bkerneldev1",
                    "public_key_fingerprint": "ab" * 32,
                },
            )
            assert identity.status_code == 200, identity.text

            agent = c.post("/agent/", json={"name": "agent-l1b"})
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
            # 未选空间创建会话（官方 POST /sessions/，具名抑制自动标题调用）
            session = c.post(
                "/sessions/",
                json={
                    "agent_id": agent_id,
                    "name": "L1 后半链路会话",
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
            assert bound.json()["kind"] == "default"  # 落按会话默认空间（D-09）
            assert bound.json()["space_name"].startswith("默认空间")

            # 单次幂等发送（云端预检在官方 REPLY_START 后轮内发起；§8.3）
            client_message_id, _record = _send_round_message(
                c, session_id, "用一句话总结 L1 后半链路。"
            )
            # 轮询官方历史获取真实 reply_id（模型出网经云端模型网关→仿真上游）
            reply_id = _wait_reply_id(c, session_id, client_message_id)
        # 轮末封账等待（内核存活期内收尾，避免拆服务截断在途运行）
        settled_view = _wait_round_finished(reply_id)
    finally:
        probe._stop_server(server)

    assert settled_view["finished_reason"] == "completed"
    assert settled_view["settled"] == Decimal("0.1")  # usage 12/8 → 0.0612 → 最低费 0.1
    assert _UPSTREAM_CALLS, "仿真上游未被触达（模型调用未过网关渠道）"
    call_rows = int(
        mysql_query(
            SERVER_DB,
            "SELECT COUNT(*) FROM business_gateway_call_record WHERE reply_id=%s",
            (reply_id,),
        )
        or 0
    )
    assert call_rows >= 1  # 调用经网关准入计量

    # —— 尾部消耗与余额（只读视图）＋ Σ流水=余额 ——
    after = httpx.get(
        f"{SERVER_BASE}/api/v1/me/balance",
        headers={"Authorization": user_bearer},
        trust_env=False,
        timeout=30,
    ).json()
    assert Decimal(str(after["balance"])) == Decimal("1000") - settled_view["settled"]
    ledger_total, items = _ledger_sum_all(user_bearer)
    consumes = [item for item in items if item["type"] == "consume"]
    assert len(consumes) >= 1
    assert all(item["precision"] == "final" for item in consumes)  # 实测精度
    assert sum(
        (Decimal(str(item["credits"])) for item in consumes), Decimal("0")
    ) == -settled_view["settled"]  # 尾部展示（settled）与流水一致
    assert abs(ledger_total - Decimal(str(after["balance"]))) < Decimal("0.0001")
