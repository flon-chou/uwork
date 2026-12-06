"""PoC-5 渠道故障转移（§6.7）：候选渠道注入 5xx → 切换前守卫复检 → 等权候选快照切换成功。

两轮：仿真轮（本地注入 5xx 的仿真上游→健康仿真上游，无密钥可执行）＋真实轮
（仿真 5xx 主渠道→真实上游备渠道，密钥缺失的家 skip 未执行·待密钥）。"""

from __future__ import annotations

import asyncio
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from tests.poc.conftest import official_model, provider_key, user_msg


class _Upstream:
    def __init__(self, status: int = 200) -> None:
        outer = self
        self.status = status
        self.hits = 0

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("content-length", 0))
                self.rfile.read(length)
                outer.hits += 1
                body = (
                    b'{"id":"c","choices":[{"index":0,"message":{"role":"assistant",'
                    b'"content":"switched"},"finish_reason":"stop"}],'
                    b'"usage":{"prompt_tokens":10,"completion_tokens":2}}'
                )
                self.send_response(outer.status)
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


@pytest.fixture()
def upstreams():
    broken = _Upstream(status=500)
    healthy = _Upstream(status=200)
    yield {"broken": broken, "healthy": healthy}
    broken.stop()
    healthy.stop()


def test_poc5_仿真轮_注入5xx按候选快照切换且失败尝试不计费(session, upstreams) -> None:
    model_id = f"poc5-sim-{session.account_id}"
    session.seed_lot("100")
    session.seed_price(model_id)
    session.seed_channel(
        "poc5-broken", upstreams["broken"].base_url, "sk-fake", model_id, "poc5-up"
    )
    session.seed_channel(
        "poc5-healthy", upstreams["healthy"].base_url, "sk-fake", model_id, "poc5-up"
    )
    reply_id = session.unique_reply("reply-poc5-sim")
    session.precheck(reply_id, model_id)
    try:
        request_id = session.unique_request("req-poc5-sim")
        model = official_model(
            "openai", model_id, session.gateway_token, reply_id, request_id, stream=False,
        )
        result = asyncio.run(model(messages=[user_msg("hi")]))
        assert upstreams["healthy"].hits == 1
        from tests.poc.conftest import _mysql_query

        rows = _mysql_query(
            "SELECT retry_seq, status, is_billable FROM business_gateway_call_record"
            f" WHERE request_id = '{request_id}' ORDER BY retry_seq"
        ).splitlines()
        if upstreams["broken"].hits:
            assert upstreams["broken"].hits == 1
            assert len(rows) == 2
            assert rows[0].split("\t")[1] == "failed"
            assert rows[0].split("\t")[2] == "0"
        else:
            assert len(rows) == 1
            assert rows[0].split("\t")[1] == "success"
        assert result is not None
    finally:
        session.close_round_safe(reply_id)


@pytest.mark.parametrize(
    "provider", ["dashscope", "deepseek", "zhipu", "moonshot", "minimax", "openai"]
)
def test_poc5_真实轮_真实上游在等权候选中可用(provider: str, session, upstreams) -> None:
    key = provider_key(provider)
    model_id = f"poc5-{provider}-{session.account_id}"
    base_url = _base_url(provider)
    session.seed_lot("100")
    session.seed_price(model_id)
    session.seed_channel(
        "poc5-broken-real", upstreams["broken"].base_url, "sk-fake", model_id, _upstream(provider)
    )
    session.seed_channel(
        f"poc5-real-{provider}", base_url, key, model_id, _upstream(provider)
    )
    reply_id = session.unique_reply(f"reply-poc5-{provider}")
    request_id = session.unique_request(f"req-poc5-{provider}")
    session.precheck(reply_id, model_id)
    try:
        model = official_model(
            provider, model_id, session.gateway_token, reply_id, request_id, stream=True,
        )
        chunks = asyncio.run(_collect(model))
        assert chunks, "切换真实上游后未收到事件"
        assert session.call_record(request_id) is not None
    finally:
        session.close_round_safe(reply_id)


async def _collect(model) -> list:
    out = []
    response = await model(messages=[user_msg("回答一个字：好")])
    async for chunk in response:
        out.append(chunk)
    return out


def _base_url(provider: str) -> str:
    return {
        "dashscope": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "deepseek": "https://api.deepseek.com/v1",
        "zhipu": "https://open.bigmodel.cn/api/paas/v4",
        "moonshot": "https://api.moonshot.cn/v1",
        "minimax": "https://api.minimax.chat/v1",
        "openai": "https://api.openai.com/v1",
    }[provider]


def _upstream(provider: str) -> str:
    # 2026-11-21 实测换现役模型（旧名已下线/无访问，见计划 T15 留痕）
    return {
        "dashscope": "qwen-flash",
        "deepseek": "deepseek-chat",
        "zhipu": "glm-4-flash",
        "moonshot": "moonshot-v1-8k",
        "minimax": "MiniMax-M2.5",
        "openai": "gpt-4o-mini",
    }[provider]
