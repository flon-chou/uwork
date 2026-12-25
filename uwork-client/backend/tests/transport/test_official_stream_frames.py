"""官方 SSE 字节夹具看守：真实内核＋仿真上游，防官方帧形状漂移。

夹具漂移时以 ``UWORK_REGEN_STREAM_FIXTURE=1`` 重生（比对断言保持不变）。
"""

from __future__ import annotations

import json
import os
from pathlib import Path

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse

from tests.support import official_probe as probe
from tests.support.paths import CLIENT
from uwork_kernel.assembly.app import build_app
from uwork_kernel.platform.identity import sign_ticket

SECRET = b"stream-fixture-secret-0123456789"
ACCOUNT = "qz4m2xk7ab3c"
FIXTURE = CLIENT / "frontend/src/main/__tests__/fixtures/official-stream-frames.sse"
FIXTURE_HEADER = (
    "# 官方 AgentScope 2.0.12 SSE 帧形状看守夹具\n"
    "# 由 tests/transport/test_official_stream_frames.py 起真实内核与仿真上游后生成；"
    "动态 ID 与路径在比对前归一。\n"
)


_ID_PLACEHOLDERS = {
    "session_id": "<session-id>",
    "reply_id": "<reply-id>",
    "block_id": "<block-id>",
    "tool_call_id": "<tool-call-id>",
}


def _mask_ids(value: object) -> object:
    """递归归一内嵌动态 ID（内核事件载荷里的会话/轮次/块/工具调用 ID）。"""
    if isinstance(value, dict):
        return {
            key: _ID_PLACEHOLDERS.get(key, _mask_ids(item))
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [_mask_ids(item) for item in value]
    return value


def _write_fixture(frames: list[dict[str, object]]) -> None:
    blocks = [
        "event: message\ndata: "
        + json.dumps(frame, ensure_ascii=False, separators=(",", ":"))
        for frame in frames
    ]
    FIXTURE.write_text(
        FIXTURE_HEADER + "\n" + "".join(block + "\n\n" for block in blocks),
        encoding="utf-8",
    )


def _upstream(read_target: Path) -> FastAPI:
    app = FastAPI()

    @app.post("/v1/chat/completions")
    async def completions(request: Request) -> StreamingResponse:
        body = await request.json()
        first_call = not any(message.get("role") == "tool" for message in body.get("messages", []))

        def frame(delta: dict, finish_reason: str | None = None) -> bytes:
            choice = {"index": 0, "delta": delta}
            if finish_reason is not None:
                choice["finish_reason"] = finish_reason
            payload = {
                "id": "chatcmpl-fixture",
                "object": "chat.completion.chunk",
                "created": 0,
                "model": "probe-small",
                "choices": [choice],
            }
            return f"data: {json.dumps(payload)}\n\n".encode()

        async def sse():
            if first_call:
                yield frame({"tool_calls": [{
                    "index": 0,
                    "id": "call-read",
                    "type": "function",
                    "function": {
                        "name": "Read",
                        "arguments": json.dumps({"file_path": str(read_target)}),
                    },
                }]})
            else:
                yield frame({"role": "assistant", "content": "fixture"})
            yield frame({}, "stop")
            yield b"data: [DONE]\n\n"

        return StreamingResponse(sse(), media_type="text/event-stream")

    return app


def test_official_stream_fixture_matches_kernel(tmp_path, monkeypatch):
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data"))
    read_target = tmp_path / "fixture-note.txt"
    read_target.write_text("fixture tool content", encoding="utf-8")
    upstream = probe._start_server(_upstream(read_target))
    upstream_base = f"http://127.0.0.1:{probe._get_port(upstream)}/v1"
    app = build_app(tmp_path / "data", secret=SECRET,
                    server_url="http://127.0.0.1:1", account_id=ACCOUNT)
    server = probe._start_server(app)
    base = f"http://127.0.0.1:{probe._get_port(server)}"
    headers = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}
    try:
        with httpx.Client(base_url=base, headers=headers, trust_env=False, timeout=30) as c:
            device = c.post("/v1/device/identity", json={
                "account_id": ACCOUNT, "device_id": "streamfixture1",
                "public_key_fingerprint": "ab" * 32,
            })
            assert device.status_code == 200, device.text
            agent = c.post("/agent/", json={"name": "fixture-agent"})
            agent_id = agent.json()["agent_id"]
            cred = c.post("/credential/", json={"data": {
                "type": "openai_credential", "api_key": "fixture-key", "base_url": upstream_base,
            }})
            session = c.post("/sessions/", json={
                "agent_id": agent_id, "chat_model_config": {
                    "type": "openai_credential", "credential_id": cred.json()["credential_id"],
                    "model": "probe-small", "parameters": {},
                },
            })
            session_id = session.json()["session_id"]
            triggered = c.post("/chat/", json={
                "agent_id": agent_id, "session_id": session_id,
                "input": probe._user_text("fixture"),
            })
            assert triggered.status_code == 200, triggered.text
            with c.stream("GET", f"/sessions/{session_id}/stream",
                          params={"agent_id": agent_id}) as response:
                assert response.status_code == 200
                chunks = []
                pending = b""
                for chunk in response.iter_bytes():
                    chunks.append(chunk)
                    pending += chunk
                    while b"\n" in pending:
                        line, pending = pending.split(b"\n", 1)
                        if line.startswith(b"data:"):
                            try:
                                if json.loads(line[5:].strip()).get("type") == "REPLY_END":
                                    break
                            except (ValueError, AttributeError):
                                pass
                    else:
                        continue
                    break
                raw = b"".join(chunks)
        frames = []
        for block in raw.decode().split("\n\n"):
            data = next((line[5:].strip() for line in block.splitlines()
                         if line.startswith("data:")), None)
            if data and data != "[DONE]":
                frame = json.loads(data)
                frames.append({key: frame[key] for key in (
                    "type", "reply_id", "block_id", "tool_call_id", "tool_call_name", "state",
                    "delta", "name", "value", "finished_reason") if key in frame})
        expected = []
        for block in FIXTURE.read_text().split("\n\n"):
            data = next((line[5:].strip() for line in block.splitlines()
                         if line.startswith("data:")), None)
            if data:
                frame = json.loads(data)
                expected.append({key: frame[key] for key in (
                    "type", "reply_id", "block_id", "tool_call_id", "tool_call_name", "state",
                    "delta", "name", "value", "finished_reason") if key in frame})
        keys = (
            "type", "reply_id", "block_id", "tool_call_id", "tool_call_name", "state",
            "delta", "name", "value", "finished_reason",
        )
        def stable(frame):
            result = {}
            for key in keys:
                if key not in frame:
                    continue
                value = frame[key]
                if key in _ID_PLACEHOLDERS:
                    value = _ID_PLACEHOLDERS[key]
                if key == "name" and frame.get("type") == "REPLY_START":
                    value = "<agent-id>"
                if key == "value" and frame.get("name") == "chat_input_started":
                    value = {"queue_item_id": "<queue-id>"}
                if key == "value" and frame.get("name") in (
                    "chat_dispatch_started", "chat_monitor_updated",
                ):
                    value = _mask_ids(value)
                    if isinstance(value, dict):
                        if value.get("started_at") is not None:
                            value["started_at"] = "<started-at>"
                        if (frame.get("name") == "chat_monitor_updated"
                                and value.get("segment_started_at") is not None):
                            value["segment_started_at"] = "<segment-started-at>"
                if key == "delta" and frame.get("type") == "TOOL_CALL_DELTA":
                    payload = json.loads(value)
                    payload["file_path"] = "<path>"
                    value = json.dumps(payload, ensure_ascii=False)
                result[key] = value
            return result

        frames = [stable(frame) for frame in frames]
        expected = [stable(frame) for frame in expected]
        if os.environ.get("UWORK_REGEN_STREAM_FIXTURE") == "1":
            _write_fixture(frames)
            return
        assert frames == expected
    finally:
        server.should_exit = True
        upstream.should_exit = True
