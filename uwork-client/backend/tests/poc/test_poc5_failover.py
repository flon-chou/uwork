"""PoC-5 渠道内重试（§6.7）：渠道注入 5xx → 重试前守卫复检 → 同渠道重试。

两轮：仿真轮（本地仿真上游首试注入 500、次试成功，无密钥可执行）＋真实轮
（真实上游经网关渠道内可用，密钥缺失的家 skip 未执行·待密钥）。
判据：只在渠道内重试、每次实际尝试独立 retry_seq、失败尝试 is_billable=0 不计费、
仅成功尝试正常计费；重试前复检轮次/余额/额度（AttemptRunner）。
"""

from __future__ import annotations

import asyncio
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from tests.poc.conftest import _mysql_query, official_model, provider_key, user_msg


class _Upstream:
    """脚本化 OpenAI 上游：前 fail_times 次 POST 回 500（Retry-After: 0），之后回 200。"""

    def __init__(self, fail_times: int = 0) -> None:
        outer = self
        self.fail_times = fail_times
        self.hits = 0
        self._lock = threading.Lock()

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("content-length", 0))
                self.rfile.read(length)
                with outer._lock:
                    outer.hits += 1
                    fail = outer.hits <= outer.fail_times
                body = (
                    b'{"error":{"message":"injected","type":"server_error"}}'
                    if fail
                    else b'{"id":"c","choices":[{"index":0,"message":{"role":"assistant",'
                    b'"content":"retried-ok"},"finish_reason":"stop"}],'
                    b'"usage":{"prompt_tokens":10,"completion_tokens":2}}'
                )
                self.send_response(500 if fail else 200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(body)))
                if fail:
                    self.send_header("Retry-After", "0")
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
        self.server.server_close()


def test_poc5_仿真轮_注入5xx渠道内重试且失败尝试不计费(session) -> None:
    # 自定义渠道默认 RetryPolicy.DEFAULT_MAX_RETRIES=1：首试 500 后同渠道重试 1 次成功
    flaky = _Upstream(fail_times=1)
    try:
        model_id = session.seed_channel(
            "poc5-flaky", flaky.base_url, "sk-fake", "poc5-flaky-up"
        )
        session.seed_lot("100")
        session.seed_price(model_id)
        reply_id = session.unique_reply("reply-poc5-sim")
        session.precheck(reply_id, model_id)
        try:
            request_id = session.unique_request("req-poc5-sim")
            model = official_model(
                "openai", model_id, session.gateway_token, reply_id, request_id, stream=False,
            )
            result = asyncio.run(model(messages=[user_msg("hi")]))
            assert result is not None
            assert flaky.hits == 2, f"期望首试+1 次渠道内重试共 2 次上游命中，实际 {flaky.hits}"

            rows = _mysql_query(
                "SELECT retry_seq, status, is_billable FROM business_gateway_call_record"
                f" WHERE request_id = '{request_id}' ORDER BY retry_seq"
            ).splitlines()
            assert len(rows) == 2, rows
            seqs = [int(r.split("\t")[0]) for r in rows]
            assert seqs[0] < seqs[1], rows
            first = rows[0].split("\t")
            second = rows[1].split("\t")
            assert first[1] == "failed" and first[2] == "0", rows
            assert second[1] == "ended" and second[2] == "1", rows
        finally:
            session.close_round_safe(reply_id)
    finally:
        flaky.stop()


@pytest.mark.parametrize(
    "provider", ["dashscope", "deepseek", "zhipu", "moonshot", "minimax", "openai"]
)
def test_poc5_真实轮_真实上游经网关可用(provider: str, session) -> None:
    key = provider_key(provider)
    base_url = _base_url(provider)
    model_id = session.seed_channel(
        f"poc5-real-{provider}", base_url, key, _upstream(provider)
    )
    session.seed_lot("100")
    session.seed_price(model_id)
    reply_id = session.unique_reply(f"reply-poc5-{provider}")
    request_id = session.unique_request(f"req-poc5-{provider}")
    session.precheck(reply_id, model_id)
    try:
        model = official_model(
            provider, model_id, session.gateway_token, reply_id, request_id, stream=True,
        )
        chunks = asyncio.run(_collect(model))
        assert chunks, "真实上游经网关未返回事件"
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
