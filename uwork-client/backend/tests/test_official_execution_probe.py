"""官方执行链装配探针（T01；底座整改计划 §5 T01 探针项）。

以真实官方 chat 服务（agentscope.app.create_app 装配）＋本地仿真 OpenAI 兼容上游，
运行复核 2.0.12 只读源码研究得出的公开扩展点结论（T03/T14 装配方式据此冻结）：

1. 一次用户消息触发「模型→工具→模型」连续请求（workspace 内置 Read 工具循环）；
2. 自动标题：主回复持久化之后的独立模型调用（generate_structured_output），
   best-effort、session 锁内（app/_service/_chat.py `_auto_name_session`）；
3. 上下文压缩：context 超阈值触发（agent `_compress_context_impl` 直调模型）；
4. 动态 request_id 与共同顶层归属：产品模型子类经 extra_headers 注入，
   `__call__` 与 `generate_structured_output` 两条路径逐调用生效；
5. 官方边界事实（防倒退红验）：标题/压缩调用不经过 on_model_call 中间件——
   只挂中间件的计量方案会漏记辅助调用；产品装配必须经
   `create_app(extra_credentials=...)` 注册产品 credential/模型子类
   （`CredentialFactory.register_credential` 公开面），归属经模型实例属性传递。
"""

import json
import threading
import time
from typing import Literal

import httpx
import uvicorn
from agentscope.credential import CredentialBase
from agentscope.middleware import MiddlewareBase
from agentscope.model import OpenAIChatModel
from fastapi import FastAPI, Request
from pydantic import SecretStr

from uwork_kernel.identity import sign_ticket

SECRET = b"probe-secret-0123456789abcdef"
ACCOUNT = "probeaccount01"  # 16 字符仅测试注入；票据验签不校验 base32 格式
PROBE_REPLY_ID = "probe-reply-0001"

# 上游调用记录：{request_id, reply_id, kind, tool_names}
_UPSTREAM_CALLS: list[dict] = []
_UPSTREAM_LOCK = threading.Lock()
# on_model_call 中间件计数（主链实际经过中间件的次数）
_MIDDLEWARE_MODEL_CALLS = [0]

_READ_TARGET = ""  # fixture 注入预置文件绝对路径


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
    if any(m.get("role") == "tool" for m in body.get("messages", [])):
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
            chunks.append(
                {
                    "delta": {
                        "tool_calls": [
                            {
                                "index": 0,
                                "id": "call-read",
                                "type": "function",
                                "function": {
                                    "name": "Read",
                                    "arguments": json.dumps({"file_path": _READ_TARGET}),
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


def test_official_execution_chain_probe(tmp_path):
    """真实官方 chat 服务：工具循环→标题→压缩；动态归属与中间件边界实证."""
    global _READ_TARGET
    from agentscope.app import create_app
    from agentscope.app.message_bus import InMemoryMessageBus
    from agentscope.app.storage import AsyncSQLAlchemyStorage
    from agentscope.app.workspace_manager import LocalWorkspaceManager

    from uwork_kernel.identity import ticket_middleware_entry

    data_root = tmp_path / "data"
    data_root.mkdir()
    read_target = data_root / "probe-note.txt"
    read_target.write_text("probe file content", encoding="utf-8")
    _READ_TARGET = str(read_target)
    _UPSTREAM_CALLS.clear()
    _MIDDLEWARE_MODEL_CALLS[0] = 0

    upstream = _start_server(_build_fake_upstream())
    upstream_base = f"http://127.0.0.1:{_get_port(upstream)}"

    app = create_app(
        storage=AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{data_root / 'engine.db'}"),
        message_bus=InMemoryMessageBus(),
        workspace_manager=LocalWorkspaceManager(basedir=str(data_root)),
        # T03 后探针为账号运行时形态（票据绑定主体账号）
        extra_middlewares=[ticket_middleware_entry(SECRET, expected_account=ACCOUNT)],
        extra_credentials=[ProbedCredential],
        extra_agent_middlewares=_probe_middleware_factory,
    )
    server = _start_server(app)
    base = f"http://127.0.0.1:{_get_port(server)}"
    ticket = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}

    try:
        with httpx.Client(base_url=base, headers=ticket, trust_env=False, timeout=30) as c:
            # 1. credential record（官方 storage；产品类型经公开注册面解析）
            cred = c.post(
                "/credential/",
                json={
                    "data": {
                        "type": "uwork_probe_credential",
                        "api_key": "sk-probe",
                        "base_url": f"{upstream_base}/v1",
                    }
                },
            )
            assert cred.status_code == 201, cred.text
            credential_id = cred.json()["credential_id"]

            # 2. agent（压缩阈值 0.55×100000：Read 大文件结果超阈值触发压缩）
            agent = c.post(
                "/agent/",
                json={
                    "name": "probe-agent",
                    "chat_config": {
                        "context_config": {
                            "trigger_ratio": 0.55,
                            "reserve_ratio": 0.1,
                        }
                    },
                },
            )
            assert agent.status_code == 201, agent.text
            agent_id = agent.json()["agent_id"]

            # 3. session（不带 name → naming.auto 生效，首个回复后自动标题）
            session = c.post(
                "/sessions/",
                json={
                    "agent_id": agent_id,
                    "chat_model_config": {
                        "type": "uwork_probe_credential",
                        "credential_id": credential_id,
                        "model": "probe-small",
                        "parameters": {},
                    },
                },
            )
            assert session.status_code == 201, session.text
            session_id = session.json()["session_id"]

            # 4. 第一轮：压缩（首次 reasoning 前，超长消息触发）→
            #    模型→Read 工具→模型→自动标题（主回复持久化之后）
            #    消息 ~60000 token：+tools(8611) 超阈值 0.55×100000=55000，
            #    压缩集（system+消息+prompt）< 100000 窗口，一次收敛。
            long_payload = "压缩探针素材。" * 12000  # 7字×3B×12000/4≈63000 token
            trigger = c.post(
                "/chat/",
                json={
                    "agent_id": agent_id,
                    "session_id": session_id,
                    "input": _user_text(
                        "请读取我留下的便签文件并告诉我内容。背景：" + long_payload
                    ),
                },
            )
            assert trigger.status_code == 200, trigger.text

            calls = _wait_calls(
                lambda cs: (
                    len([x for x in cs if x["kind"] == "first"]) >= 1
                    and len([x for x in cs if x["kind"] == "final"]) >= 1
                    and len([x for x in cs if x["kind"] == "structured"]) >= 2
                ),
                40,
                "第一轮压缩＋工具循环＋自动标题",
            )

            first = next(x for x in calls if x["kind"] == "first")
            final = next(x for x in calls if x["kind"] == "final")
            structured = [x for x in calls if x["kind"] == "structured"]
            first_idx = calls.index(first)
            final_idx = calls.index(final)
            # 连续模型请求（模型→工具→模型），request_id 逐调用唯一
            assert first_idx < final_idx
            assert first["request_id"] != final["request_id"]
            # 共同顶层归属：主链两条调用归属一致
            assert first["reply_id"] == final["reply_id"] == PROBE_REPLY_ID, calls
            # 压缩调用：first 之前（用户消息进 context 后、首次 reasoning 前，
            # 官方时序：Reasoning 分支内 compress_context）
            compact_candidates = [x for x in structured if calls.index(x) < first_idx]
            assert compact_candidates, ("压缩调用未发生在首次推理之前", calls)
            compact_call = compact_candidates[0]
            assert compact_call["reply_id"] == PROBE_REPLY_ID, (
                "压缩调用归属未传递",
                calls,
            )
            # 自动标题：主回复持久化之后的独立模型调用（时序在 final 之后）
            title_candidates = [x for x in structured if calls.index(x) > final_idx]
            assert title_candidates, ("标题调用未发生在最终回复之后", calls)
            title_call = title_candidates[0]
            assert title_call["reply_id"] == PROBE_REPLY_ID, (
                "标题调用归属未从模型实例属性读到",
                calls,
            )

            # 5. 压缩收敛：不循环压缩（structured 总数有限）
            assert len(structured) <= 4, ("压缩未收敛", calls)

            # 6. 第二轮：压缩后继续对话不失败
            before = len(calls)
            trigger2 = c.post(
                "/chat/",
                json={
                    "agent_id": agent_id,
                    "session_id": session_id,
                    "input": _user_text("压缩之后继续对话。"),
                },
            )
            assert trigger2.status_code == 200, trigger2.text
            calls = _wait_calls(
                lambda cs: len(cs) >= before + 1,
                40,
                "压缩后第二轮回复",
            )

            # 7. 全部调用 request_id 唯一（动态 request_id 生效）
            all_ids = [x["request_id"] for x in calls]
            assert len(all_ids) == len(set(all_ids)), calls

            # 8. 红验（官方边界事实）：标题/压缩不经 on_model_call——
            #    中间件计数只覆盖主链调用；只挂中间件会漏记辅助调用。
            main_chain = [x for x in calls if x["kind"] != "structured"]
            assert _MIDDLEWARE_MODEL_CALLS[0] == len(main_chain), (
                "主链调用数与中间件计数不一致",
                _MIDDLEWARE_MODEL_CALLS[0],
                len(main_chain),
            )
            assert len(main_chain) >= 3, calls
    finally:
        _stop_server(server)
        _stop_server(upstream)
