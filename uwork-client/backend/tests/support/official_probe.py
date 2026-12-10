"""官方执行链探针夹具：仿真 OpenAI 兼容上游＋产品 credential/模型/中间件探针形态。

由 tests/transport/test_official_execution_probe.py 消费，其余跨域测试经
``from tests.support import official_probe as probe`` 复用同一套仿真上游。
"""

import asyncio
import hashlib
import json
import threading
import time
from typing import Literal

import uvicorn
from agentscope.credential import CredentialBase
from agentscope.message import TextBlock
from agentscope.middleware import MiddlewareBase
from agentscope.model import OpenAIChatModel
from agentscope.permission import PermissionBehavior, PermissionContext, PermissionDecision
from agentscope.tool import ToolBase, ToolChunk
from fastapi import FastAPI, Request
from pydantic import SecretStr

from uwork_kernel.platform.assembly_timing import mark_assembly

SECRET = b"probe-secret-0123456789abcdef"
ACCOUNT = "probeaccount01"  # 16 字符仅测试注入；票据验签不校验 base32 格式
PROBE_REPLY_ID = "probe-reply-0001"

# 上游调用记录：{request_id, reply_id, kind, tool_names}
_UPSTREAM_CALLS: list[dict] = []
_UPSTREAM_LOCK = threading.Lock()
# on_model_call 中间件计数（主链实际经过中间件的次数）
_MIDDLEWARE_MODEL_CALLS = [0]

_READ_TARGET = ""  # fixture 注入预置文件绝对路径
_FIRST_TOOL_NAME = "Read"  # 首轮模型请求返回的工具名（探针可切换）
_FIRST_TOOL_ARGS: dict | None = None  # None＝按 Read 目标文件生成
_TOOL_GATE: threading.Event | None = None  # 工具执行闸门（None＝不阻塞）
# 探针注入的提示命中标记：只记录命中与否（布尔语义），不保存提示正文。
_SYSTEM_MARKERS: list[str] = []
_TOOL_ENTERED = threading.Event()  # 工具已进入执行（测试等待点）


def _kind_of(body: dict) -> str:
    """请求分类：structured（标题/压缩）/ first（首轮）/ final（工具结果后）."""
    tool_choice = body.get("tool_choice") or {}
    if isinstance(tool_choice, dict):
        name = (tool_choice.get("function") or {}).get("name", "")
        if name == "generate_structured_output":
            return "structured"
    tools = [(t.get("function") or {}).get("name", "") for t in (body.get("tools") or [])]
    if tools == ["generate_structured_output"]:
        return "structured"
    messages = body.get("messages", [])
    last_user = -1
    for index, message in enumerate(messages):
        if message.get("role") == "user":
            last_user = index
    if any(m.get("role") == "tool" for m in messages[last_user + 1:]):
        return "final"
    return "first"


def _fake_args_for_schema(schema: dict) -> str:
    """按请求内嵌 JSON schema 生成满足 required 字段的参数串."""
    props = schema.get("properties") or {}
    required = schema.get("required") or list(props)
    return json.dumps({k: "probe-value" for k in required if k in props})


def _build_fake_upstream() -> FastAPI:
    app = FastAPI()

    @app.get("/v1/models")
    async def models():
        return {"object": "list", "data": []}

    @app.post("/v1/chat/completions")
    async def completions(request: Request):
        body = await request.json()
        headers = request.headers
        kind = _kind_of(body)
        with _UPSTREAM_LOCK:
            _UPSTREAM_CALLS.append(
                {
                    "request_id": headers.get("x-uwork-request-id", ""),
                    "reply_id": headers.get("x-uwork-reply-id", ""),
                    "kind": kind,
                    "tool_names": [
                        (t.get("function") or {}).get("name", "") for t in (body.get("tools") or [])
                    ],
                    # W2a 证据门：只记摘要/名称/关联，不存提示或消息正文。
                    "tool_schema_digest": hashlib.sha256(
                        json.dumps(body.get("tools") or [], sort_keys=True).encode("utf-8")
                    ).hexdigest(),
                    "system_prompt_digest": hashlib.sha256(
                        str(body.get("messages") or "").encode("utf-8")
                    ).hexdigest(),
                    "system_mentions": [
                        name for name in ("AskUser", "AskUserQuestions")
                        if any(
                            name in str((m or {}).get("content") or "")
                            for m in body.get("messages") or []
                            if isinstance(m, dict) and m.get("role") == "system"
                        )
                    ],
                    "system_contains": [
                        marker for marker in _SYSTEM_MARKERS
                        if any(
                            marker in str((m or {}).get("content") or "")
                            for m in body.get("messages") or []
                            if isinstance(m, dict)
                        )
                    ],
                    "prompt_ask_recommendation": any(
                        "每道问题必须给出且只给出一个推荐项" in str((m or {}).get("content") or "")
                        for m in body.get("messages") or []
                        if isinstance(m, dict) and m.get("role") == "system"
                    ),
                }
            )

        chunks = []
        if kind == "structured":
            args = _fake_args_for_schema(
                (body.get("tools") or [{}])[0].get("function", {}).get("parameters", {})
            )
            chunks.append(
                {
                    "delta": {
                        "tool_calls": [
                            {
                                "index": 0,
                                "id": "call-structured",
                                "type": "function",
                                "function": {
                                    "name": "generate_structured_output",
                                    "arguments": args,
                                },
                            }
                        ]
                    }
                }
            )
        elif kind == "first":
            args = _FIRST_TOOL_ARGS if _FIRST_TOOL_ARGS is not None else {
                "file_path": _READ_TARGET,
            }
            chunks.append(
                {
                    "delta": {
                        "tool_calls": [
                            {
                                "index": 0,
                                "id": "call-probe-tool",
                                "type": "function",
                                "function": {
                                    "name": _FIRST_TOOL_NAME,
                                    "arguments": json.dumps(args),
                                },
                            }
                        ]
                    }
                }
            )
        else:
            chunks.append({"delta": {"content": "probe-final-answer"}})

        async def sse():
            for chunk in chunks:
                yield (
                    "data: "
                    + json.dumps(
                        {
                            "id": "chatcmpl-probe",
                            "object": "chat.completion.chunk",
                            "created": 0,
                            "model": "probe-small",
                            "choices": [{"index": 0, "delta": chunk["delta"]}],
                        }
                    )
                    + "\n\n"
                )
            yield (
                "data: "
                + json.dumps(
                    {
                        "id": "chatcmpl-probe",
                        "object": "chat.completion.chunk",
                        "created": 0,
                        "model": "probe-small",
                        "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                    }
                )
                + "\n\n"
            )
            yield (
                "data: "
                + json.dumps(
                    {
                        "id": "chatcmpl-probe",
                        "object": "chat.completion.chunk",
                        "created": 0,
                        "model": "probe-small",
                        "choices": [],
                        "usage": {
                            "prompt_tokens": 12,
                            "completion_tokens": 8,
                            "total_tokens": 20,
                        },
                    }
                )
                + "\n\n"
            )
            yield "data: [DONE]\n\n"

        return _sse_response(sse())

    return app


def _sse_response(iterator):
    from fastapi.responses import StreamingResponse

    return StreamingResponse(iterator, media_type="text/event-stream")


class ProbedCredential(CredentialBase):
    """产品 credential 探针形态：官方公开注册面（extra_credentials）."""

    model_config = {"title": "UWork Probe API"}

    type: Literal["uwork_probe_credential"] = "uwork_probe_credential"
    api_key: SecretStr
    base_url: str | None = None
    organization: str | None = None  # OpenAIChatModel.__init__ 读取，须对齐官方字段面

    @classmethod
    def get_chat_model_class(cls):
        return ProbedChatModel


class ProbedChatModel(OpenAIChatModel):
    """产品模型子类探针形态：两条公开调用路径注入动态 header.

    - `__call__`（主链推理/工具循环/重试，经 on_model_call 中间件）
    - `generate_structured_output`（标题/压缩，服务与 agent 直调，不经中间件）
    归属经实例属性 reply_hint 传递（产品中间件在 on_reply 洋葱入口种入，
    覆盖 reply 内的主链/压缩与 reply 持久化后的标题调用）。
    """

    type: str = "uwork_probe_model"
    reply_hint: str = "unattributed"
    _seq = 0
    _seq_lock = threading.Lock()

    def __init__(self, **kwargs):
        mark_assembly("model")
        # 探针压缩窗口：须显著大于 system+工具 schema 估算（~8600 token，
        # 过小会使压缩无法收敛而循环）；压缩由大工具结果超阈值触发。
        # 官方 get_model 不传 context_size，构造默认 128000 压过子类字段默认，
        # 故在构造参数层固定（与官方 get_model 内 card 覆盖同型）。
        kwargs.setdefault("context_size", 100000)
        super().__init__(**kwargs)

    def _probe_headers(self) -> dict:
        with ProbedChatModel._seq_lock:
            ProbedChatModel._seq += 1
            seq = ProbedChatModel._seq
        return {
            "X-UWork-Request-Id": f"probe-req-{seq:04d}",
            "X-UWork-Reply-Id": self.reply_hint,
        }

    async def __call__(self, messages, tools=None, tool_choice=None, **kwargs):
        headers = self._probe_headers()
        return await super().__call__(
            messages,
            tools=tools,
            tool_choice=tool_choice,
            extra_headers=headers,
            **kwargs,
        )

    async def generate_structured_output(self, messages, structured_model, **kwargs):
        headers = self._probe_headers()
        return await super().generate_structured_output(
            messages,
            structured_model,
            extra_headers=headers,
            **kwargs,
        )


class ProbeMiddleware(MiddlewareBase):
    """产品中间件探针形态：主链接入点 + 归属种入（on_reply 洋葱入口）.

    on_reply 为异步生成器钩子（透传事件流），归属在进入洋葱时种入
    模型实例属性——reply 内的主链/压缩与 reply 后的标题调用均生效。
    """

    async def on_reply(self, agent, input_kwargs, next_handler):
        model = getattr(agent, "model", None)
        if isinstance(model, ProbedChatModel):
            model.reply_hint = PROBE_REPLY_ID
        async for item in next_handler(**input_kwargs):
            yield item

    async def on_model_call(self, agent, input_kwargs, next_handler):
        _MIDDLEWARE_MODEL_CALLS[0] += 1
        return await next_handler(**input_kwargs)


async def _probe_middleware_factory(user_id, agent_id, session_id, workspace):
    """AgentMiddlewareFactory 公开签名（create_app extra_agent_middlewares）."""
    return [ProbeMiddleware()]


class SlowProbeTool(ToolBase):
    """探针慢工具：进入执行后等待闸门，用于锁轮中 checkpoint 不变性."""

    name = "ProbeSlow"
    description = "Probe slow tool used to hold a round in tool execution."
    input_schema = {"type": "object", "properties": {}, "required": []}
    is_concurrency_safe = True
    is_read_only = True

    async def call(self, **kwargs):
        _TOOL_ENTERED.set()
        gate = _TOOL_GATE
        if gate is not None:
            await asyncio.to_thread(gate.wait, 30)
        return ToolChunk(content=[TextBlock(text="probe-slow-done")], is_last=True)

    async def check_permissions(
        self,
        tool_input: dict,
        context: PermissionContext,
    ) -> PermissionDecision:
        return PermissionDecision(
            behavior=PermissionBehavior.ALLOW,
            message="probe slow tool is read-only",
            decision_reason="probe fixture",
        )


async def _probe_tool_factory(user_id, agent_id, session_id):
    """AgentToolFactory 公开签名（create_app extra_agent_tools）."""
    return [SlowProbeTool()]


def enable_tool_gate() -> threading.Event:
    """安装下一次工具执行的闸门并复位进入标记；返回闸门供测试释放."""
    global _TOOL_GATE
    _TOOL_ENTERED.clear()
    _TOOL_GATE = threading.Event()
    return _TOOL_GATE


def release_tool_gate() -> None:
    global _TOOL_GATE
    if _TOOL_GATE is not None:
        _TOOL_GATE.set()


def reset_tool_gate() -> None:
    global _TOOL_GATE
    release_tool_gate()
    _TOOL_GATE = None
    _TOOL_ENTERED.clear()


def _start_server(app, port=0):
    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error", lifespan="on")
    )
    thread = threading.Thread(target=server.run, daemon=True)
    server.uwork_thread = thread  # T14：保留线程引用，停止以真实 join 完成为准
    thread.start()
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline and not server.started:
        time.sleep(0.05)
    if not server.started:
        raise AssertionError("仿真服务 20s 内未启动")
    return server


def _stop_server(server):
    server.should_exit = True
    server.uwork_thread.join(timeout=10)
    if server.uwork_thread.is_alive():
        raise AssertionError("10s 内未退出")



def _get_port(server):
    return server.servers[0].sockets[0].getsockname()[1]


def _wait_calls(predicate, timeout_s: float, what: str) -> list[dict]:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        with _UPSTREAM_LOCK:
            snapshot = list(_UPSTREAM_CALLS)
        if predicate(snapshot):
            return snapshot
        time.sleep(0.5)
    raise AssertionError(f"{what} 未在 {timeout_s}s 内出现；当前记录：{snapshot}")


def _user_text(text: str) -> dict:
    return {
        "name": "user",
        "role": "user",
        "content": [{"type": "text", "text": text}],
    }
