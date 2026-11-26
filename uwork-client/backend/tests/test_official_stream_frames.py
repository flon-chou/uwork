"""官方 SSE 字节夹具看守：真实内核＋仿真上游，防官方帧形状漂移。"""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import test_official_execution_probe as probe
from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse

from uwork_kernel.app import build_app
from uwork_kernel.identity import sign_ticket

SECRET = b"stream-fixture-secret-0123456789"
ACCOUNT = "qz4m2xk7ab3c"
FIXTURE = (
    Path(__file__).parents[2]
    / "frontend/src/main/__tests__/fixtures/official-stream-frames.sse"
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
            c.post(f"/v1/sessions/{session_id}/bind", json={})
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
                if key in ("reply_id", "block_id", "tool_call_id"):
                    value = "<id>"
                if key == "name" and frame.get("type") == "REPLY_START":
                    value = "<agent-id>"
                if key == "value" and frame.get("name") == "chat_input_started":
                    value = {"queue_item_id": "<queue-id>"}
                if key == "delta" and frame.get("type") == "TOOL_CALL_DELTA":
                    payload = json.loads(value)
                    payload["file_path"] = "<path>"
                    value = json.dumps(payload, ensure_ascii=False)
                result[key] = value
            return result

        frames = [stable(frame) for frame in frames]
        expected = [stable(frame) for frame in expected]
        assert frames == expected
    finally:
        server.should_exit = True
        upstream.should_exit = True
