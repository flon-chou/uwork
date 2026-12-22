"""PoC-6 官方扩展点与归因链（§6.7；先行核证——公开钩子未核证或覆盖不全不得宣称通过）。

核证面（AgentScope 2.0.12 源码实证）：
- header 扩展：官方模型类 client_kwargs → openai.AsyncClient default_headers（公开 API），
  每调用携带 X-UWork-Reply-Id/X-UWork-Request-Id；
- 模型调用前守卫：MiddlewareBase.on_reasoning / on_model_call（洋葱模型 before 段）；
- 每次工具执行前守卫：MiddlewareBase.on_acting / on_check_permission。

判据（仿真上游可执行部分）：header 到达网关并完成四关联落痕；伪归属、旧轮与漏预检均拒绝；
耗尽后零新模型调用。本文件不依赖上游密钥。"""

from __future__ import annotations

import asyncio
import time

import pytest

from tests.poc.conftest import GATEWAY_BASE, GatewaySession, provider_key, user_msg  # noqa: F401


class _FakeUpstream:
    """本地 OpenAI 兼容仿真上游（P-8：被调的外部上游替身）。"""

    def __init__(self) -> None:
        import threading
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        outer = self
        self.hits = 0

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("content-length", 0))
                self.rfile.read(length)
                outer.hits += 1
                body = (
                    b'{"id":"c","choices":[{"index":0,"message":{"role":"assistant",'
                    b'"content":"ok"},"finish_reason":"stop"}],'
                    b'"usage":{"prompt_tokens":12,"completion_tokens":3}}'
                )
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self) -> None:  # noqa: N802
                body = b'{"object":"list","data":[]}'
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args: object) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.server.server_address[1]}/v1"

    def stop(self) -> None:
        self.server.shutdown()


@pytest.fixture(scope="module")
def fake_upstream():
    upstream = _FakeUpstream()
    yield upstream
    upstream.stop()


@pytest.fixture(scope="module")
def wired(session, fake_upstream):
    """账号＋批次＋价格＋仿真渠道＋预检就绪的链路（用毕关轮，防挤占 T06 并发上限）。"""
    model_id = session.seed_channel(
        "poc6-primary", fake_upstream.base_url, "sk-fake", "poc-model-a-up"
    )
    session.seed_lot("500")
    session.seed_price(model_id)
    reply_id = session.unique_reply("reply-poc6-1")
    session.precheck(reply_id, model_id)
    yield {"reply_id": reply_id, "model_id": model_id}
    session.close_round_safe(reply_id)


def test_poc6_header扩展到达网关并落归因三键(session, wired, fake_upstream):
    """官方模型类 default_headers → 网关 → 四关联落痕（reply/request 归因键到达）。"""
    from tests.poc.conftest import official_model

    model = official_model(
        "openai", wired["model_id"], session.gateway_token,
        wired["reply_id"], session.unique_request("req-poc6-1"), stream=False,
    )
    
    result = asyncio.run(model(messages=[user_msg("hi")]))
    assert fake_upstream.hits == 1
    record = session.call_record(session.unique_request("req-poc6-1"))
    assert record is not None
    assert record["reply_id"] == wired["reply_id"]
    assert record["request_id"] == session.unique_request("req-poc6-1")
    assert record["usage_precision"] == "measured"
    assert result is not None


def test_poc6_伪归属与漏预检均拒绝(session, wired, fake_upstream):
    from tests.poc.conftest import official_model

    
    # 伪归属：他人 reply_id（未预检）→ 官方类收到上游错误（网关拒绝，不触达仿真上游）
    model = official_model(
        "openai", wired["model_id"], session.gateway_token,
        session.unique_reply("reply-forged-poc6"),
        session.unique_request("req-poc6-2"),
        stream=False,
    )
    # 官方类把网关拒绝（非 2xx）映射为异常——判据＝拒绝；B017 关闭系判据语义即「抛错」
    with pytest.raises(Exception):  # noqa: B017 — 判据语义即「网关拒绝映射为抛错」
        asyncio.run(model(messages=[user_msg("hi")]))
    assert fake_upstream.hits == 1  # 未新增上游请求

    # 旧轮重放：closed 轮
    session.close_round(wired["reply_id"])
    session.precheck(session.unique_reply("reply-poc6-2"), wired["model_id"])
    model2 = official_model(
        "openai", wired["model_id"], session.gateway_token,
        wired["reply_id"], session.unique_request("req-poc6-3"), stream=False,
    )
    with pytest.raises(Exception):  # noqa: B017 — 判据语义即「网关拒绝映射为抛错」
        asyncio.run(model2(messages=[user_msg("hi")]))
    assert fake_upstream.hits == 1
    session.close_round(session.unique_reply("reply-poc6-2"))


def test_poc6_公开中间件钩子可挂云端守卫(session, wired):
    """on_reasoning（模型调用前）与 on_acting（工具执行前）可调用云端守卫（公开钩子覆盖核证）。"""
    from agentscope.middleware import MiddlewareBase

    calls: list[str] = []
    checkpoints: list[dict] = []

    class GuardMiddleware(MiddlewareBase):
        async def on_reasoning(self, agent, input_kwargs, next_handler):
            resp = session.http.post(
                f"/api/v1/billing/rounds/{wired['reply_id']}/checkpoint",
                headers=session.auth(),
            )
            checkpoints.append(resp.json())
            calls.append("before-model")
            async for event in next_handler():
                yield event
            calls.append("after-model")

        async def on_acting(self, agent, tool_call, next_handler):
            resp = session.http.post(
                f"/api/v1/billing/rounds/{wired['reply_id']}/checkpoint",
                headers=session.auth(),
            )
            checkpoints.append(resp.json())
            calls.append("before-tool")
            return await next_handler()

    # 直接驱动钩子（核证公开面可挂守卫；Agent 全链装配属阶段 5）
    middleware = GuardMiddleware()
    assert middleware.is_implemented("on_reasoning")
    assert middleware.is_implemented("on_acting")

    async def drive() -> None:
        async def model_events():
            yield "model-event"

        stream_events = middleware.on_reasoning(None, {}, model_events)

        async def tool_action() -> str:
            return "tool-done"

        collected = [event async for event in stream_events]
        assert collected == ["model-event"]
        acted = await middleware.on_acting(None, {}, tool_action)
        assert acted == "tool-done"

    asyncio.run(drive())
    assert calls[:2] == ["before-model", "after-model"]
    assert "before-tool" in calls
    assert all("should_stop" in checkpoint for checkpoint in checkpoints)


def test_poc6_耗尽后零新模型调用(stack, fake_upstream):
    """余额归零：守卫拒绝新模型调用（不触达上游），旧轮停止（独立零余额账号）。"""
    from tests.poc.conftest import official_model

    broke = GatewaySession(
        stack["mail_inbox"], f"poc6-broke-{int(time.time())}@example.com"
    )
    model_id = broke.seed_channel(
        "poc6-b", fake_upstream.base_url, "sk-fake", "poc6-b-up"
    )
    broke.seed_price(model_id)
    reply_id = broke.unique_reply("reply-poc6-3")
    # 零余额轮：预检可开（无批次），网关守卫拒绝
    broke.precheck(reply_id, model_id)
    try:
        model = official_model(
            "openai", model_id, broke.gateway_token,
            reply_id, broke.unique_request("req-poc6-4"), stream=False,
        )
        hits_before = fake_upstream.hits
        with pytest.raises(Exception):  # noqa: B017 — 判据语义即「网关拒绝映射为抛错」
            asyncio.run(model(messages=[user_msg("hi")]))
        assert fake_upstream.hits == hits_before
    finally:
        broke.close_round_safe(reply_id)
