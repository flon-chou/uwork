"""附件单次输出上限校准门（chat-window-redesign-2026-11 计划 Task 1 Step 5）。

设计 §13.5：read_attachment 单次输出上限 1 MiB 为暂定产品常量，实施前必须用真实
模型/工具限制校准。本测试经产品同款发送链（内核 ``POST /v1/chat/send`` 单次
幂等受理→官方轮→「内核→云端模型网关→上游」出网）逐档发起真实官方轮，
载荷按 64 KiB→256 KiB→1 MiB→2 MiB→4 MiB 逐级倍增，测出链路完整接受且未被
截断/报错的最大字节数（R-13：每档一轮，弃旧开轮端点与直调 GatewayChatModel）。

测量机制：工具结果与用户文本在 OpenAI messages 请求体里走同一传输路径，故以
send 文本载荷模拟 read_attachment 单次输出体积；载荷自声明长度
（``CALIB:<size>:``）并带尾部哨兵（``:END``），仿真上游逐字节核对后回执
``CALIB-OK:<size>``（截断/缺失/畸形分别回执 CALIB-BAD/CALIB-ERR）；轮询官方
历史，只有回执原文完整出现在本轮 assistant 消息里才计该档「完整接受」。
任一档失败即止，取最后一个通过档为实测上界；五档全过则上界为梯顶 4 MiB
（下界语义：≥ 4 MiB）。每档新 client_message_id、一轮最低计费（R-13）。

装配沿 test_e2e_l1b 形制自建独立会话级 stack（真云端 server 18083＋subprocess
真内核 18997，隔离库 uwork_e2e_calib）与 test_official_execution_probe 仿真上游
形态，渠道经管理端指向校准上游；上游模型经 ``UWORK_CALIBRATION_MODEL_ID`` 选择
（缺省 ``uwork-calib-large``），平台模型 ID 由服务端生成为 ``deepseek/<upstream>``；
校准卡由本测试夹具在 ``GatewayChatModel.list_models`` 内注入 ``name=model_id``、
``context_size=2,000,000``（R-17：官方 ``get_model`` 按 ``card.name == config.model``
覆盖 ``context_size``，把压缩触发阈值压至约 6.4 MiB 载荷；仅测试期注入、fixture
结束自动还原，生产包不常驻测试卡）。独立端口/库是硬要求：
跨模块导入 session 级 fixture 会各自实例化，与 l1b 同场会在其栈仍存活
时二次 reset 同库并抢占 18081/18998。缺模型目录/凭证/栈起不起来＝装配或断言
直接失败，不 skip、不用 Recording/Stub。

实测记录（2026-11-30，本机全真栈：Spring server 18083＋真内核 18997＋uvicorn
仿真上游；校准模型经 deepseek/openai 渠道）：
- 五档（64 KiB/256 KiB/1 MiB/2 MiB/4 MiB）全部经真实官方轮（POST /v1/chat/send
  单次幂等→官方 agent→云端模型网关→仿真上游）完整到达并回执 CALIB-OK；
  measured = 4194304 字节（梯顶，≥ 4 MiB）。机制说明：校准卡（R-17）把该模型的
  压缩触发阈值压至约 6.4 MiB 载荷，生产在用模型的压缩行为不受影响。
- 结论：链路侧对 1 MiB 有 ≥ 4 倍余量，ATTACHMENT_OUTPUT_LIMIT_BYTES 维持
  1024 * 1024。
"""

import asyncio
import base64
import contextlib
import hashlib
import json
import os
import signal
import sqlite3
import subprocess
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse

from tests.e2e.test_e2e_l1 import KERNEL_SECRET, auth_headers, wait_http
from tests.e2e.test_e2e_l1b import _register_via_kernel
from tests.support import official_probe as probe
from tests.support.cloud_stack import (
    mysql_exec,
    mysql_query,
    ops_login,
    reset_database,
    start_server,
    stop_server,
)
from tests.support.mail_inbox import SmtpInbox, configure_smtp_mail
from tests.support.model_seed import PLATFORM_THINKING_LEVELS, seed_gateway_model
from tests.support.paths import BACKEND
from tests.support.session_setup import create_bound_session
from uwork_kernel.attachment.tool import ATTACHMENT_OUTPUT_LIMIT_BYTES
from uwork_kernel.model.gateway import GATEWAY_CREDENTIAL_TYPE
from uwork_kernel.platform.runtime_auth import GATEWAY_TOKEN_PLACEHOLDER
from uwork_kernel.transport.client import history_message, reply_after

_CALIB_PREFIX = "CALIB:"
_CALIB_SUFFIX = ":END"
# 梯子：设计 §13.5 暂定常量 1 MiB 的上/下邻域＋2 倍步进（64 KiB→4 MiB 逐级倍增）
_LADDER_BYTES = (64 * 1024, 256 * 1024, 1024 * 1024, 2 * 1024 * 1024, 4 * 1024 * 1024)
# 校准独立栈端口/库（l1＝18080/18999/uwork_e2e_l1、l1b＝18081/18998/uwork_e2e_l1b、
# l5＝18082/18897/uwork_e2e_l5c；跑前查端口残留）——独立实例是与 l1b 同场不撞栈的前提
SERVER_PORT = 18083
KERNEL_PORT = 18997
SERVER_DB = "uwork_e2e_calib"
SERVER_BASE = f"http://127.0.0.1:{SERVER_PORT}"


class CalibrationModel(Protocol):
    """校准探针协议（计划 Task 1 Step 5 形状）：模型标识＋实测安全上界。"""

    model_id: str

    async def measure_max_safe_tool_output_bytes(self) -> int:
        """逐档实测「内核→网关→上游」链路完整接受的最大工具输出字节数。"""
        ...


@dataclass
class _ProbeOutcome:
    """单档探测记录：档位字节、是否完整到达、证据（回执文本或异常摘要）。"""

    size: int
    ok: bool
    detail: str


@dataclass
class _GatewayCalibrationModel:
    """校准探针实现：每档经 ``POST /v1/chat/send`` 走真实官方轮逐档实测。

    与产品聊天同一条「内核→云端模型网关→上游」出网链（R-13）；每档新建独立
    会话（档间零累积，对齐旧直调形态的单档独立性），轮询官方历史核对回执
    原文完整性，不再直调 GatewayChatModel。
    """

    model_id: str
    client: httpx.Client
    agent_id: str
    credential_id: str
    account_id: str
    data_root: Path
    flush_settle: Callable[[], Awaitable[None]]
    log: list[_ProbeOutcome] = field(default_factory=list)

    async def measure_max_safe_tool_output_bytes(self) -> int:
        best = 0
        for size in _LADDER_BYTES:
            outcome = await self._probe_once(size)
            self.log.append(outcome)
            if not outcome.ok:
                break
            best = size
        return best

    def _new_session(self) -> str:
        """每档新建已绑默认空间的官方会话（同模型装配），避免档间上下文累积。"""
        view = create_bound_session(
            self.client,
            account_id=self.account_id,
            agent_id=self.agent_id,
            model_id=self.model_id,
            credential_id=self.credential_id,
            credential_type=GATEWAY_CREDENTIAL_TYPE,
        )
        return str(view["session_id"])

    async def _probe_once(self, size: int) -> _ProbeOutcome:
        """单档：发送恰为 size 字节的新官方轮，按回执原文完整性判定该档可用性。"""
        session_id = self._new_session()
        client_message_id = str(uuid.uuid4())  # 每档新幂等键（R-13）
        receipt = f"CALIB-OK:{size}"
        sent = self.client.post(
            "/v1/chat/send",
            json={
                "client_message_id": client_message_id,
                "owner_type": "session",
                "owner_id": session_id,
                "payload": {"text": _calibration_payload(size), "model_id": self.model_id},
            },
        )
        if sent.status_code != 200:  # 测量语义：链路任何拒绝都按该档不可用计
            return _ProbeOutcome(
                size, False, f"send 受理失败：{sent.status_code} {sent.text[:200]}"
            )
        if sent.json().get("status") != "accepted":
            return _ProbeOutcome(size, False, f"send 未受理：{sent.json()}")
        deadline = time.time() + 120
        while time.time() < deadline:
            page = self.client.get(f"/v1/chat/{session_id}/history", params={"limit": 200})
            if page.status_code == 200:
                messages = page.json()["messages"]
                message = history_message({"messages": messages}, client_message_id)
                if message is not None:
                    reply_id = reply_after({"messages": messages}, message)
                    if reply_id is not None:
                        closed, detail = await self._wait_round_closed(session_id, reply_id)
                        if not closed:
                            return _ProbeOutcome(size, False, detail)
                        latest = self.client.get(
                            f"/v1/chat/{session_id}/history", params={"limit": 200}
                        )
                        assert latest.status_code == 200, latest.text
                        return self._judge(size, receipt, latest.json()["messages"], reply_id)
            await asyncio.sleep(1)
        return _ProbeOutcome(size, False, f"轮 {client_message_id} 超时未在官方历史出现回复")

    async def _wait_round_closed(self, session_id: str, reply_id: str) -> tuple[bool, str]:
        """等本轮本地收口且 close 投递到云端释放 running 执行名额后再开下一档，防名额串档。"""
        db_path = self.data_root / "accounts" / self.account_id / "platform.db"
        deadline = time.time() + 60
        while time.time() < deadline:
            with sqlite3.connect(db_path) as conn:
                row = conn.execute(
                    "SELECT run_state, admission_status, rejection_code"
                    " FROM business_pending_reply WHERE reply_id=?",
                    (reply_id,),
                ).fetchone()
            if row is not None and row[1] == "rejected":
                return False, f"轮预检被拒：{row[2]}"
            if row is not None and row[0] == "terminal":
                await self.flush_settle()
                exec_state = await asyncio.to_thread(
                    mysql_query,
                    SERVER_DB,
                    "SELECT execution_state FROM business_settle_batch WHERE reply_id=%s",
                    (reply_id,),
                )
                if exec_state is not None and exec_state != "running":
                    return True, ""
            await asyncio.sleep(0.5)
        return False, f"轮 {reply_id} 60s 内未释放云端执行名额"

    def _judge(
        self, size: int, receipt: str, messages: list[dict[str, Any]], reply_id: str
    ) -> _ProbeOutcome:
        reply = next(
            (item for item in messages if str(item.get("id")) == reply_id), None
        )
        joined = (
            "".join(
                str(block.get("text") or "")
                for block in (reply or {}).get("content", [])
                if isinstance(block, dict) and block.get("type") == "text"
            )
            if reply is not None
            else ""
        )
        if receipt in joined:
            return _ProbeOutcome(size, True, f"回执 {joined!r}")
        return _ProbeOutcome(size, False, f"未收到完整回执：assistant 原文 {joined!r}")


def _calibration_payload(size: int) -> str:
    """构造恰为 size 字节的 ASCII 载荷：自声明长度＋尾部哨兵，供上游逐字节核对。"""
    head = f"{_CALIB_PREFIX}{size}:"
    return head + "x" * (size - len(head) - len(_CALIB_SUFFIX)) + _CALIB_SUFFIX


def _extract_last_user_text(body: dict[str, Any]) -> str | None:
    """取请求里最后一条校准载荷 user 文本（官方 agent 会在用户消息后追加
    ``<system-reminder>`` 等注入消息，须按 ``CALIB:`` 前缀识别真实载荷）。"""
    for message in reversed(body.get("messages") or []):
        if not isinstance(message, dict) or message.get("role") != "user":
            continue
        content = message.get("content")
        text = (
            content
            if isinstance(content, str)
            else "".join(
                str(part.get("text") or "")
                for part in content or []
                if isinstance(part, dict) and part.get("type") == "text"
            )
        )
        if text.startswith(_CALIB_PREFIX):
            return text
    return None


def _receipt_of(payload: str | None) -> str:
    """上游核对回执：CALIB-OK:<size>=完整到达；其余为截断/缺失/畸形证据。"""
    if payload is None or not payload.startswith(_CALIB_PREFIX):
        return "CALIB-ERR:no-calibration-payload"
    size_text = payload.partition(":")[2].split(":", 1)[0]
    try:
        expected = int(size_text)
    except ValueError:
        return "CALIB-ERR:malformed-payload"
    if len(payload) != expected or not payload.endswith(_CALIB_SUFFIX):
        return f"CALIB-BAD:got={len(payload)}:want={expected}"
    return f"CALIB-OK:{expected}"


def _build_calibration_upstream() -> FastAPI:
    """校准仿真上游（probe 形态扩展）：模型目录预检＋按字节核对回执＋usage 帧。

    与 l1b 单文本回复的差异仅在响应内容：回执由请求载荷实测核对结果决定，
    用于判定载荷是否完整通过「内核→网关→上游」链路（测试夹具，非生产代码）。
    """
    app = FastAPI()

    @app.get("/v1/models")
    async def models() -> dict[str, Any]:
        return {"object": "list", "data": []}

    @app.post("/v1/chat/completions")
    async def completions(request: Request) -> StreamingResponse:
        body = await request.json()
        receipt = _receipt_of(_extract_last_user_text(body))
        frames: tuple[dict[str, Any], ...] = (
            {"delta": {"content": receipt}},
            {"delta": {}, "finish": "stop"},
        )

        async def sse() -> Any:
            for frame in frames:
                choice: dict[str, Any] = {"index": 0, "delta": frame["delta"]}
                if frame.get("finish"):
                    choice["finish_reason"] = frame["finish"]
                yield (
                    "data: "
                    + json.dumps(
                        {
                            "id": "chatcmpl-calib",
                            "object": "chat.completion.chunk",
                            "created": 0,
                            "model": "calib-upstream",
                            "choices": [choice],
                        }
                    )
                    + "\n\n"
                ).encode()
            yield (
                "data: "
                + json.dumps(
                    {
                        "id": "chatcmpl-calib",
                        "object": "chat.completion.chunk",
                        "created": 0,
                        "model": "calib-upstream",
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


@pytest.fixture(scope="session")
def stack(tmp_path_factory: pytest.TempPathFactory, mail_inbox: SmtpInbox) -> Any:
    """校准独立真起栈（形制沿 test_e2e_l1b.stack；独立库/端口）。

    不跨模块导入 l1b 的 stack：跨模块导入 session 级 fixture 会按导入模块各自
    实例化，第二个实例会在首个仍存活时 reset 同库并抢占其固定端口。
    """
    root = tmp_path_factory.mktemp("calib-e2e")
    server_log = root / "server.log"
    reset_database(SERVER_DB)
    server = start_server(SERVER_DB, SERVER_PORT, server_log)
    configure_smtp_mail(SERVER_BASE, mail_inbox)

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
        "mail_inbox": mail_inbox,
    }

    kernel.send_signal(signal.SIGTERM)
    stop_server(server)


@pytest.fixture()
def upstream() -> Any:
    server = probe._start_server(_build_calibration_upstream())
    yield server
    probe._stop_server(server)


def _publish_calibration_trial_plan(operator_bearer: str, stamp: int) -> str:
    """经管理端创建并上架校准体验套餐（计划名带时间戳，避免与 l1b 同会话撞 code）。"""
    plan = httpx.post(
        f"{SERVER_BASE}/api/v1/admin/plans",
        headers={"Authorization": operator_bearer},
        json={
            "name": f"校准体验套餐-{stamp}",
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


@pytest.fixture()
def calibration_model(
    stack,
    upstream: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> Any:
    """沿 test_e2e_l1b 装配序搭全真链路（栈为本文件独立实例），返回校准探针。

    渠道指向上游→模型目录/默认可用/定价→体验套餐→经内核代理注册→设备与网关
    令牌→进程内账号运行时武装→credential/agent/会话与默认空间绑定→发送开轮；
    网关令牌走占位符经 runtime_auth 解析（产品同款装配路径），调用经云端网关准入计量。
    """
    upstream_model_id = (
        os.environ.get("UWORK_CALIBRATION_MODEL_ID") or "uwork-calib-large"
    ) + "-upstream"
    # 平台模型 ID 由服务端按「渠道供应商标识/上游模型 ID」生成（ADR-028）
    model_id = f"deepseek/{upstream_model_id}"
    from agentscope.model import ModelCard

    from uwork_kernel.model.gateway import GatewayChatModel

    original_list_models = GatewayChatModel.list_models

    def list_models_with_calib(cls: type, custom_yaml_dir: str | None = None) -> list[ModelCard]:
        cards = list(original_list_models(custom_yaml_dir))
        cards.append(
            ModelCard(
                name=model_id,
                label="校准大窗口测试卡",
                status="active",
                context_size=2_000_000,
                output_size=32_768,
                input_types=["text/plain"],
                output_types=["text/plain"],
                parameter_schema={},
                parameters_overrides={},
            )
        )
        return cards

    monkeypatch.setattr(GatewayChatModel, "list_models", classmethod(list_models_with_calib))
    inbox: SmtpInbox = stack["mail_inbox"]
    data_root = stack["data_root"]
    kernel_base = stack["kernel"]
    stamp = int(time.time())

    operator_bearer = ops_login(SERVER_BASE)
    upstream_base = f"http://127.0.0.1:{probe._get_port(upstream)}"
    _, seeded_model_id = seed_gateway_model(
        SERVER_BASE,
        channel_name=f"calib-primary-{stamp}",
        provider="deepseek",
        custom_base_url=f"{upstream_base}/v1",
        upstream_model_id=upstream_model_id,
        api_key="sk-calib",
        is_available=True,
        default_level="medium",
        thinking_levels=PLATFORM_THINKING_LEVELS,
    )
    assert seeded_model_id == model_id
    mysql_exec(
        SERVER_DB,
        "INSERT INTO business_provider_price_version (id, model_id, rate_version, currency,"
        " price_unit, input_uncached_state, input_uncached_price, cache_read_state,"
        " cache_read_price, cache_write_state, cache_write_price, output_state, output_price)"
        " VALUES ('ppvcalib0001', %s, 1, 'USD', '每百万tokens',"
        " 'priced', 1.7, 'priced', 0.17, 'priced', 2.0, 'priced', 5.1)"
        " ON DUPLICATE KEY UPDATE input_uncached_price = VALUES(input_uncached_price),"
        " output_price = VALUES(output_price)",
        (model_id,),
    )
    mysql_exec(
        SERVER_DB,
        "INSERT INTO business_model_price_version (id, model_id, rate_version, coefficient,"
        " exchange_ratio, input_uncached_credits_per_mtok, cache_read_credits_per_mtok,"
        " cache_write_credits_per_mtok, output_credits_per_mtok, min_charge_credits,"
        " effective_from)"
        " VALUES ('mpvcalib0001', %s, 1, 1, 1000, 1700, 170, 2000, 5100,"
        " 0.1, '2026-01-01 00:00:00') ON DUPLICATE KEY UPDATE"
        " input_uncached_credits_per_mtok = VALUES(input_uncached_credits_per_mtok),"
        " output_credits_per_mtok = VALUES(output_credits_per_mtok)",
        (model_id,),
    )
    _publish_calibration_trial_plan(operator_bearer, stamp)

    # —— 注册即发放体验批次（经内核代理注册链，沿 l1b）——
    user = _register_via_kernel(kernel_base, inbox, f"calib-user-{stamp}@example.com")
    account_id = user["account_id"]
    user_bearer = f"Bearer {user['access_token']}"
    public_key = os.urandom(32)
    device = httpx.post(
        f"{kernel_base}/v1/devices",
        headers={"Authorization": user_bearer, **auth_headers(account_id)},
        json={
            "name": "calib-dev",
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

    # —— 账号运行时内核（进程内真起，沿 l1b）——
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    from uwork_kernel.assembly.app import build_app

    app = build_app(
        data_root,
        secret=KERNEL_SECRET,
        server_url=SERVER_BASE,
        account_id=account_id,
    )
    kernel_loops: list[asyncio.AbstractEventLoop] = []
    original_lifespan = app.router.lifespan_context

    @contextlib.asynccontextmanager
    async def _lifespan_with_loop(app_arg: Any) -> Any:
        kernel_loops.append(asyncio.get_running_loop())
        async with original_lifespan(app_arg) as state:
            yield state

    app.router.lifespan_context = _lifespan_with_loop
    server = probe._start_server(app)

    async def flush_settle() -> None:
        fut = asyncio.run_coroutine_threadsafe(
            app.state.settle_worker.run_once(), kernel_loops[0]
        )
        await asyncio.wrap_future(fut)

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
                    "device_id": "calibkerndev1",
                    "public_key_fingerprint": "ab" * 32,
                },
            )
            assert identity.status_code == 200, identity.text
            agent = c.post("/agent/", json={"name": "agent-calib"})
            assert agent.status_code == 201, agent.text
            credential = c.post(
                "/credential/",
                json={
                    "data": {
                        "type": GATEWAY_CREDENTIAL_TYPE,
                        "api_key": GATEWAY_TOKEN_PLACEHOLDER,
                        "base_url": f"{SERVER_BASE}/api/v1/model-gateway/v1",
                    }
                },
            )
            assert credential.status_code == 201, credential.text
            # 探针＝产品同款发送链：每档新建已绑会话并经 POST /v1/chat/send 走真实官方轮
            # （REPLY_START 后计费中间件轮内预检；网关令牌占位符经 runtime_auth
            # 解析，与产品装配同路径），轮询官方历史核对回执。
            calibration = _GatewayCalibrationModel(
                model_id=model_id,
                client=c,
                agent_id=agent.json()["agent_id"],
                credential_id=credential.json()["credential_id"],
                account_id=account_id,
                data_root=data_root,
                flush_settle=flush_settle,
            )
            yield calibration
    finally:
        probe._stop_server(server)


async def test_attachment_output_limit_matches_real_model_tool_limits(
    calibration_model: CalibrationModel,
) -> None:
    """校准门：实测链路安全上界 ≥ 1 MiB，且常量不高于实测值（计划 Task 1 Step 5）。"""
    measured = await calibration_model.measure_max_safe_tool_output_bytes()
    assert measured >= 1024 * 1024, (
        f"实测安全上界 {measured} 字节 < 1 MiB 下限；逐档记录：{calibration_model.log}"
    )
    assert ATTACHMENT_OUTPUT_LIMIT_BYTES <= measured, (
        f"常量 {ATTACHMENT_OUTPUT_LIMIT_BYTES} 字节高于实测上界 {measured} 字节；"
        f"逐档记录：{calibration_model.log}"
    )
