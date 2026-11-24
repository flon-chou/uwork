"""L1 后半链路（T-a08；内核侧 E2E）：体验套餐→默认空间会话→首轮对话→尾部消耗。

形制沿 test_e2e_l1.py（真起 server＋内核＋仿真上游；复用其会话级 stack 与
注册/登录代理链）。链路：首个运营账号（Flyway V3 种子）经运营登录端点登录
→ 经管理端建体验套餐与版本并发布（无种子前置，D-3；US-PLT-10 真实流程）
→ 注册即发放体验批次一次（source='trial'，TrialGrantIT 先例的 Python 侧消费）
→ 未选空间会话落默认空间（bind 省缺 space_id，D-09）
→ 选择模型经 ``POST /v1/chat/{id}/round`` 开轮（内核代发云端预检）→ 官方
``POST /chat/`` 首轮对话（模型出网只经云端模型网关，渠道指向仿真上游）→
回复尾部消耗与余额（只读视图，GET /api/v1/me/balance 与 /api/v1/me/ledger）
→ ``Σ流水=余额``（按页取全量求和；platform_covered 尾差行单列不计入——
平台承担不生成用户流水，§5.5.1）。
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

SERVER_PORT = 18081  # 与 L1 前半（18080）分栈；跑前查端口残留
KERNEL_PORT = 18998
SERVER_DB = "uwork_e2e_l1b"  # T-a08 隔离库：不复用前半库，可重置
SERVER_BASE = f"http://127.0.0.1:{SERVER_PORT}"
MODEL_ID = "model-a"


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


_UPSTREAM_CALLS: list[dict] = []


@pytest.fixture()
def upstream():
    _UPSTREAM_CALLS.clear()
    server = probe._start_server(_fake_upstream())
    yield server
    probe._stop_server(server)


def _fake_upstream() -> Any:
    """仿真上游：单文本回复＋usage 帧（网关实测计量→final 精度）。"""
    from fastapi import FastAPI, Request
    from fastapi.responses import StreamingResponse

    app = FastAPI()
    calls = _UPSTREAM_CALLS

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
    """经管理端建体验套餐与版本并发布（D-3：净库无体验套餐种子，发放由在售版本驱动）。"""
    headers = {"Authorization": bearer}
    plan = httpx.post(
        f"{SERVER_BASE}/api/v1/admin/plans",
        headers=headers,
        json={"code": "trial-default", "audience": "trial"},
        trust_env=False,
        timeout=30,
    )
    assert plan.status_code == 200, plan.text
    plan_id = plan.json()["plan_id"]
    version = httpx.post(
        f"{SERVER_BASE}/api/v1/admin/plans/{plan_id}/versions",
        headers=headers,
        json={
            "version": 1,
            "price": 0,
            "billing_cycle": "one_time",
            "credits_included": 1000,
            "bonus_credits": 0,
            "validity_days": 30,
        },
        trust_env=False,
        timeout=30,
    )
    assert version.status_code == 200, version.text
    published = httpx.post(
        f"{SERVER_BASE}/api/v1/admin/plans/{plan_id}/versions/1/publish",
        headers=headers,
        trust_env=False,
        timeout=30,
    )
    assert published.status_code == 200, published.text
    return plan_id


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
            "base_url": f"{upstream_base}/v1",
            "api_key": "sk-l1b",
            "retry_policy": {"max_retries": 0},
            "param_mapping": {
                "passthrough_fields": [
                    "model",
                    "messages",
                    "stream",
                    "stream_options",
                    "tools",
                    "tool_choice",
                    "temperature",
                    "top_p",
                    "max_tokens",
                    "enable_thinking",
                    "thinking_budget",
                    "reasoning_effort",
                ]
            },
            "model_catalog": [
                {"model_id": MODEL_ID, "upstream_model_id": f"{MODEL_ID}-upstream"}
            ],
        },
        trust_env=False,
        timeout=30,
    )
    assert channel.status_code == 200, channel.text
    mysql_exec(
        SERVER_DB,
        "INSERT INTO business_model_price (id, model_id, provider,"
        " cache_in_prompt_tokens, rate_version, input_credits_per_ktok,"
        " output_credits_per_ktok, cache_read_credits_per_ktok,"
        " cache_write_credits_per_ktok, min_charge_credits, effective_from)"
        " VALUES ('prcl1b000001', 'model-a', 'deepseek', 1, 1, 1.7, 5.1, 0.17, 2.0,"
        " 0.1, '2026-01-01 00:00:00')",
    )
    mysql_exec(
        SERVER_DB,
        "INSERT INTO business_provider_price (id, provider, model_id, currency,"
        " input_per_mtok, output_per_mtok, cache_read_per_mtok,"
        " cache_write_per_mtok, effective_from) VALUES ('pprl1b000001', 'deepseek',"
        " 'model-a', 'USD', 0.27, 1.1, 0.027, 0.27, '2026-01-01 00:00:00')"
        " ON DUPLICATE KEY UPDATE effective_from = VALUES(effective_from)",
    )
    # 体验套餐：净库无种子（DECISION-29 数值为运营建版参考）——经管理端建 trial 套餐与版本并发布
    # （D-3，US-PLT-10 真实流程；发放由配置驱动：published trial 版本存在即注册发放）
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
    from uwork_kernel.app import build_app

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

            # 选择模型开轮（内核代发云端预检）
            round_view = c.post(
                f"/v1/chat/{session_id}/round", json={"model_id": MODEL_ID}
            )
            assert round_view.status_code == 200, round_view.text
            reply_id = round_view.json()["reply_id"]

            # 首轮对话（模型出网经云端模型网关→仿真上游）
            triggered = c.post(
                "/chat/",
                json={
                    "agent_id": agent_id,
                    "session_id": session_id,
                    "input": probe._user_text("用一句话总结 L1 后半链路。"),
                },
            )
            assert triggered.status_code == 200, triggered.text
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
