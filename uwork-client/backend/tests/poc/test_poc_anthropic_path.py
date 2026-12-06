"""PoC Anthropic 链路（§6.9 2026-11-22：网关兼容 Anthropic 协议——用户裁定）。

方法：官方 MiniMaxChatModel（Anthropic 协议，钉版官方类）→ 本地网关 Anthropic 出口
（x-api-key 携带网关令牌）→ 本地仿真 Anthropic 上游（不依赖真实密钥，无钥可执行）。
判据：① 官方类思考参数（thinking_enable=True→thinking.type='adaptive'，§9.9 MiniMax 行）
经网关白名单原样到达上游；② 上游模型名替换；③ 官方事件流完整（思考块＋正文）；
④ Anthropic 分帧用量（message_start 持 input、message_delta 持 output）归并进计量域
（status=ended、input/output 实测落库）。真实 MiniMax 上游实测待账户配额（§9.5）。"""

from __future__ import annotations

import asyncio
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from tests.poc.conftest import ANTHROPIC_GATEWAY_BASE, user_msg

MODEL_ID = "poc-ant-a"
UPSTREAM_MODEL = "poc-ant-a-up"


class _AnthropicUpstream:
    """仿真 Anthropic 上游：捕获请求，回标准 Anthropic SSE 事件序列（含思考块与分帧用量）。"""

    def __init__(self) -> None:
        outer = self
        self.captured_body = ""
        self.captured_headers: dict[str, str] = {}

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("content-length", 0))
                outer.captured_body = self.rfile.read(length).decode("utf-8")
                outer.captured_headers = {k.lower(): v for k, v in self.headers.items()}
                frames = [
                    "event: message_start\n"
                    'data: {"type":"message_start","message":{"id":"msg_1","usage":'
                    '{"input_tokens":25,"output_tokens":1,"cache_read_input_tokens":4,'
                    '"cache_creation_input_tokens":2}}}\n\n',
                    "event: content_block_start\n"
                    'data: {"type":"content_block_start","index":0,"content_block":'
                    '{"type":"thinking","thinking":""}}\n\n',
                    "event: content_block_delta\n"
                    'data: {"type":"content_block_delta","index":0,"delta":'
                    '{"type":"thinking_delta","thinking":"先想一想"}}\n\n',
                    "event: content_block_stop\n"
                    'data: {"type":"content_block_stop","index":0}\n\n',
                    "event: content_block_start\n"
                    'data: {"type":"content_block_start","index":1,"content_block":'
                    '{"type":"text","text":""}}\n\n',
                    "event: content_block_delta\n"
                    'data: {"type":"content_block_delta","index":1,"delta":'
                    '{"type":"text_delta","text":"好"}}\n\n',
                    "event: content_block_stop\n"
                    'data: {"type":"content_block_stop","index":1}\n\n',
                    "event: message_delta\n"
                    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},'
                    '"usage":{"output_tokens":15}}\n\n',
                    "event: message_stop\n"
                    'data: {"type":"message_stop"}\n\n',
                ]
                payload = "".join(frames).encode("utf-8")
                self.send_response(200)
                self.send_header("content-type", "text/event-stream")
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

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
        # 渠道基址为 Anthropic 根（网关转发拼 {base_url}/v1/messages，§6.9）
        return f"http://127.0.0.1:{self.server.server_address[1]}"

    def stop(self) -> None:
        self.server.shutdown()


def test_poc_anthropic_官方类经网关思考透传并归并用量结算(session) -> None:
    upstream = _AnthropicUpstream()
    try:
        session.seed_lot("100")
        session.seed_price(MODEL_ID)
        session.seed_channel(
            "poc-ant-primary",
            upstream.base_url,
            "sk-ant-fake",
            MODEL_ID,
            UPSTREAM_MODEL,
            protocol="anthropic",
        )
        reply_id = session.unique_reply("reply-poc-ant")
        session.precheck(reply_id, MODEL_ID)
        try:
            request_id = session.unique_request("req-poc-ant")
            from agentscope.credential import MiniMaxCredential
            from agentscope.model import MiniMaxChatModel

            model = MiniMaxChatModel(
                credential=MiniMaxCredential(
                    api_key=session.gateway_token, base_url=ANTHROPIC_GATEWAY_BASE
                ),
                model=MODEL_ID,
                parameters=MiniMaxChatModel.Parameters(thinking_enable=True),
                stream=True,
                client_kwargs={
                    "default_headers": {
                        "X-UWork-Reply-Id": reply_id,
                        "X-UWork-Request-Id": request_id,
                    }
                },
            )

            async def collect() -> list:
                out = []
                response = await model(messages=[user_msg("回答一个字：好")])
                async for chunk in response:
                    out.append(chunk)
                return out

            chunks = asyncio.run(collect())
            assert chunks, "官方类未收到任何响应块"

            # 官方事件流完整：思考块与正文块均到达（§9.5：思考以官方思考块为证）
            blocks = [b for c in chunks for b in (getattr(c, "content", None) or [])]
            block_kinds = {type(b).__name__ for b in blocks}
            assert any("Thinking" in kind for kind in block_kinds), f"无思考块：{block_kinds}"
            assert any(getattr(b, "text", None) for b in blocks), "无正文"

            # 上游侧：模型名替换＋思考参数原样透传（thinking.type=adaptive，§9.9）＋协议头
            assert f'"{UPSTREAM_MODEL}"' in upstream.captured_body
            assert '"thinking"' in upstream.captured_body
            assert upstream.captured_headers.get("x-api-key") == "sk-ant-fake"
            assert upstream.captured_headers.get("anthropic-version") == "2023-06-01"

            # 分帧用量归并：message_start 持 input（含缓存读/写）＋message_delta 持 output
            record = session.call_record(request_id)
            assert record is not None
            assert record["status"] == "ended", f"调用未成功终结：{record}"
            assert record["input_tokens"] == 25
            assert record["output_tokens"] == 15
        finally:
            session.close_round_safe(reply_id)
    finally:
        upstream.stop()
