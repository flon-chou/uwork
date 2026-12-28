"""知识库测试用仿真云端：账号默认模型、统一嵌入出口与辅助轮计费端点。"""

from __future__ import annotations

import json
import threading
import time
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

DEFAULT_EMBEDDING_MODEL = "openai/text-embedding-3-small"
DEFAULT_DIMENSIONS = 1536


def vector_of(text: str, dimensions: int) -> list[float]:
    values = [0.0] * dimensions
    for index, char in enumerate(text):
        values[(ord(char) * 31 + index * 7) % dimensions] += 1.0
    norm = sum(value * value for value in values) ** 0.5 or 1.0
    return [value / norm for value in values]


class FakeCloud:
    """本地仿真云端（uvicorn 替身；零外部网络）。"""

    def __init__(self) -> None:
        self.defaults: dict[str, Any] = {
            "version": 3,
            "memory_model_id": "qwen3.8-flash",
            "embedding_model_id": DEFAULT_EMBEDDING_MODEL,
            "rerank_model_id": None,
            "updated_at": "2026-12-23T00:00:00Z",
        }
        self.catalog: list[dict[str, Any]] = [
            {
                "model_id": DEFAULT_EMBEDDING_MODEL,
                "is_available": True,
                "embedding_dimensions": DEFAULT_DIMENSIONS,
                "model_purpose": "embedding",
                "billing_profile": "embedding_input",
                "embedding_dimension_options": [512, 1024, 1536],
                "embedding_dimension_default": DEFAULT_DIMENSIONS,
                "capabilities": ["embedding"],
            }
        ]
        self._lock = threading.Lock()
        self.embedding_calls: list[dict[str, Any]] = []
        self.precheck_calls: list[dict[str, Any]] = []
        self.close_calls: list[dict[str, Any]] = []
        self.embedding_delay: float = 0.0
        # 记忆模型（平台对话模型）应答：None＝未启用（404）；字符串或 (请求体)->字符串
        self.chat_text: Any = None
        self.chat_calls: list[dict[str, Any]] = []
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self.base_url = ""

    def start(self) -> FakeCloud:
        cloud = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def _reply(self, status: int, payload: Any) -> None:
                body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _body(self) -> dict[str, Any]:
                length = int(self.headers.get("content-length") or 0)
                if length <= 0:
                    return {}
                try:
                    parsed = json.loads(self.rfile.read(length))
                except ValueError:
                    return {}
                return parsed if isinstance(parsed, dict) else {}

            def do_GET(self) -> None:  # noqa: N802
                path = self.path.split("?", 1)[0]
                if path == "/api/v1/model-defaults":
                    with cloud._lock:
                        payload = dict(cloud.defaults)
                    self._reply(200, payload)
                    return
                if path == "/api/v1/models":
                    with cloud._lock:
                        rows = [dict(row) for row in cloud.catalog]
                    self._reply(200, rows)
                    return
                if path.startswith("/api/v1/me/billing/rounds/"):
                    reply_id = path.rsplit("/", 1)[-1]
                    self._reply(
                        200,
                        {
                            "reply_id": reply_id,
                            "status": "closed",
                            "execution_state": "terminal",
                            "round_kind": "auxiliary",
                        },
                    )
                    return
                self._reply(404, {"detail": "not found"})

            def do_POST(self) -> None:  # noqa: N802
                path = self.path.split("?", 1)[0]
                body = self._body()
                if path == "/api/v1/model-gateway/v1/chat/completions":
                    if cloud.chat_text is None:
                        self._reply(404, {"detail": "not found"})
                        return
                    with cloud._lock:
                        cloud.chat_calls.append(
                            {"headers": dict(self.headers.items()), "body": body}
                        )
                    text = (
                        cloud.chat_text(body)
                        if callable(cloud.chat_text)
                        else str(cloud.chat_text)
                    )
                    self._reply(
                        200,
                        {
                            "id": "chatcmpl-fake",
                            "object": "chat.completion",
                            "created": 0,
                            "model": body.get("model") or "fake",
                            "choices": [
                                {
                                    "index": 0,
                                    "message": {"role": "assistant", "content": text},
                                    "finish_reason": "stop",
                                }
                            ],
                            "usage": {
                                "prompt_tokens": 10,
                                "completion_tokens": 5,
                                "total_tokens": 15,
                            },
                        },
                    )
                    return
                if path == "/api/v1/model-gateway/v1/embeddings":
                    inputs = body.get("input") or []
                    if isinstance(inputs, str):
                        inputs = [inputs]
                    dimensions = int(body.get("dimensions") or DEFAULT_DIMENSIONS)
                    with cloud._lock:
                        cloud.embedding_calls.append(
                            {
                                "headers": dict(self.headers.items()),
                                "inputs": list(inputs),
                                "model": body.get("model"),
                                "dimensions": dimensions,
                            }
                        )
                        delay = cloud.embedding_delay
                    if delay > 0:
                        time.sleep(delay)
                    self._reply(
                        200,
                        {
                            "object": "list",
                            "model": body.get("model") or "",
                            "data": [
                                {
                                    "object": "embedding",
                                    "index": position,
                                    "embedding": vector_of(str(text), dimensions),
                                }
                                for position, text in enumerate(inputs)
                            ],
                            "usage": {
                                "prompt_tokens": sum(len(str(t)) for t in inputs),
                                "total_tokens": sum(len(str(t)) for t in inputs),
                            },
                        },
                    )
                    return
                if path == "/api/v1/billing/rounds":
                    with cloud._lock:
                        cloud.precheck_calls.append(dict(body))
                    expires_at = (
                        datetime.now(UTC) + timedelta(hours=2)
                    ).isoformat()
                    self._reply(
                        200,
                        {
                            "state_version": 1,
                            "expires_at": expires_at,
                            "round_kind": body.get("round_kind") or "chat",
                        },
                    )
                    return
                if path.startswith("/api/v1/billing/rounds/") and path.endswith("/close"):
                    with cloud._lock:
                        cloud.close_calls.append(dict(body))
                    self._reply(200, {"status": "closed"})
                    return
                self._reply(404, {"detail": "not found"})

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.base_url = f"http://127.0.0.1:{self._server.server_port}"
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return self

    def stop(self) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
            self._server = None
        if self._thread is not None:
            self._thread.join(timeout=5)
            self._thread = None

    def embedding_snapshot(self) -> list[dict[str, Any]]:
        with self._lock:
            return list(self.embedding_calls)

    def precheck_snapshot(self) -> list[dict[str, Any]]:
        with self._lock:
            return list(self.precheck_calls)

    def close_snapshot(self) -> list[dict[str, Any]]:
        with self._lock:
            return list(self.close_calls)

    def chat_snapshot(self) -> list[dict[str, Any]]:
        with self._lock:
            return list(self.chat_calls)
