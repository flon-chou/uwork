"""官方 API 存在性哨兵：45 项（基础 30 + 2.0.12 采纳面 11 + 游标面 2
+ 公开 AskUser 装配 1 + S2b 沙箱/生命周期 1，架构 §8）。

符号→模块映射为 2026-11-18 对 agentscope==2.0.12 的实测结果。
含私有模块的项（S-12/S-24/N-01）仅哨兵测试允许导入；
产品层（uwork_kernel 包）由 scripts/guardrails/dep-direction.py 拦截私有导入。
S-31~S-33/N-08 为 Task 8 增补：官方 Toolkit 工具基面、消息块面、权限规则面
与 create_app extra_agent_tools 装配参数（read_attachment 注入通道）。
S-42 为公开 AskUser 经 extra_agent_tools 全量装配的符号锁定。
"""

import importlib
import inspect
from pathlib import Path

import pytest
from starlette.routing import WebSocketRoute

SYMBOL_ITEMS = [
    ("S-01", [("agentscope.app", "create_app")]),
    ("S-02", [("agentscope.app", "SubAgentTemplate")]),
    ("S-03", [("agentscope.agent", "ContextConfig")]),
    ("S-04", [("agentscope.workspace", "Offloader")]),
    ("S-05", [("agentscope.workspace", "LocalWorkspace")]),
    ("S-06", [("agentscope.app.workspace_manager", "LocalWorkspaceManager")]),
    ("S-07", [("agentscope.permission", "PermissionEngine")]),
    ("S-08", [("agentscope.app.storage", "TeamRecord")]),
    ("S-09", [("agentscope.pipeline", "TeamMember")]),
    ("S-10", [("agentscope.pipeline", "TeamPipeline")]),
    (
        "S-11",
        [
            ("agentscope.middleware", "ReMeMiddleware"),
            ("agentscope.middleware", "MiddlewareBase"),
        ],
    ),
    ("S-12", [("agentscope.app._manager", "SchedulerManager")]),
    (
        "S-13",
        [
            ("agentscope.rag", "KnowledgeBase"),
            ("agentscope.rag", "QdrantStore"),
            ("agentscope.middleware", "RAGMiddleware"),
        ],
    ),
    ("S-14", [("agentscope.app.storage", "AsyncSQLAlchemyStorage")]),
    ("S-15", [("agentscope.app.storage", "SessionConfig")]),
    ("S-16", [("agentscope.app.message_bus", "InMemoryMessageBus")]),
    ("S-17", [("agentscope.middleware", "TracingMiddleware")]),
    ("S-18", [("agentscope.event", "ModelCallEndEvent")]),
    ("S-19", [("agentscope.message", "ThinkingBlock")]),
    ("S-20", [("agentscope.app.access", "ResourceAccessPolicyBase")]),
    (
        "S-21",
        [
            ("agentscope.model", "ModelCard"),
            ("agentscope.model", "AnthropicChatModel"),
        ],
    ),
    ("S-22", [("agentscope.model", "ChatModelBase")]),
    (
        "S-23",
        [
            ("agentscope.credential", "CredentialFactory"),
            ("agentscope.credential", "AnthropicCredential"),
        ],
    ),
    ("S-24", [("agentscope.app._service", "get_model")]),
    ("S-25", [("agentscope.app.deps", "get_current_user_id")]),
    ("S-26", [("agentscope.skill", "LocalSkillLoader")]),
    ("S-27", [("agentscope.mcp", "MCPClient")]),
    (
        "S-28",
        [
            ("agentscope.tool", "Toolkit"),
            ("agentscope.tool", "FunctionTool"),
            ("agentscope.tool", "MCPTool"),
        ],
    ),
    (
        "S-31",
        [
            ("agentscope.tool", "ToolBase"),
            ("agentscope.tool", "ToolChunk"),
            ("agentscope.tool", "ParamsBase"),
        ],
    ),
    (
        "S-32",
        [
            ("agentscope.message", "ToolResultState"),
            ("agentscope.message", "DataBlock"),
            ("agentscope.message", "Base64Source"),
        ],
    ),
    (
        "S-33",
        [
            ("agentscope.permission", "PermissionBehavior"),
            ("agentscope.permission", "PermissionRule"),
            ("agentscope.permission", "PermissionContext"),
        ],
    ),
    ("S-42", [("agentscope.tool", "AskUser")]),
    (
        "S-43",
        [
            ("agentscope.classifier", "ClassifierModelBase"),
            ("agentscope.classifier", "BinaryQuestion"),
            ("agentscope.classifier", "ChoiceQuestion"),
            ("agentscope.classifier", "ScoreQuestion"),
            ("agentscope.classifier", "BinaryAnswer"),
            ("agentscope.classifier", "ChoiceAnswer"),
            ("agentscope.classifier", "ScoreAnswer"),
            ("agentscope.classifier", "RefusalAnswer"),
            ("agentscope.classifier", "ClassifierResponse"),
            ("agentscope.classifier", "ClassifierUsage"),
        ],
    ),
    (
        "S-46",
        [
            ("agentscope.tool", "BackendBase"),
            ("agentscope.tool", "LocalBackend"),
            ("agentscope.tool", "ExecResult"),
            ("agentscope.event", "ReplyEndEvent"),
            ("agentscope.types", "ReplyFinishedReason"),
            ("agentscope.message", "HintBlock"),
        ],
    ),
]

# 2026-12-05 全生命周期整改新增依赖的官方 protected/公开成员面（子类覆写与混入截获点）。
# 仅断言公开类上的成员存在/签名，不导入私有模块；钉版升级时此处暴露符号漂移。
MEMBER_ITEMS = [
    ("S-34", "agentscope.workspace", "LocalWorkspace",
     ["_data_dir", "_skills_dir", "_sessions_dir", "_mcp_file", "get_instructions"]),
    ("S-35", "agentscope.app.workspace_manager", "LocalWorkspaceManager",
     ["_pop_expired", "_safe_close", "get_workspace", "close"]),
    ("S-36", "agentscope.model", "OpenAIChatModel", ["_call_api"]),
    ("S-37", "agentscope.model", "AnthropicChatModel", ["_call_api"]),
    ("S-38", "agentscope.middleware", "MiddlewareBase",
     ["on_system_prompt", "on_model_call"]),
    ("S-39", "agentscope.app.message_bus", "MessageBusKeys",
     ["session_events", "SESSION_REPLAY_MAX_LEN"]),
    ("S-40", "agentscope.app.workspace_manager", "IsolationPolicy", ["PER_SESSION"]),
    ("S-41", "agentscope.workspace", "LocalWorkspace", ["list_skills"]),
    ("S-44", "agentscope.permission", "PermissionDecision", ["bypass_immune"]),
    ("S-45", "agentscope.middleware", "MiddlewareBase", ["on_check_permission"]),
]


@pytest.mark.parametrize(
    "item_id,module_name,class_name,members", MEMBER_ITEMS, ids=[i[0] for i in MEMBER_ITEMS]
)
def test_official_member_exists(item_id, module_name, class_name, members):
    module = importlib.import_module(module_name)
    cls = getattr(module, class_name)
    for member in members:
        assert hasattr(cls, member), f"{item_id}: {class_name}.{member} 不存在"


def test_workspace_manager_isolation_param():
    from agentscope.app.workspace_manager import LocalWorkspaceManager

    assert "isolation" in inspect.signature(LocalWorkspaceManager.__init__).parameters


def test_local_workspace_instructions_param():
    from agentscope.workspace import LocalWorkspace

    assert "instructions" in inspect.signature(LocalWorkspace.__init__).parameters


def test_local_workspace_list_skills_signature():
    """自持技能目录经覆写公开 list_skills 供官方装配（§3.2.1），签名须与官方一致。"""
    from agentscope.workspace import LocalWorkspace

    params = inspect.signature(LocalWorkspace.list_skills).parameters
    assert params["agent_id"].kind is inspect.Parameter.KEYWORD_ONLY
    assert params["agent_id"].default is None


ASSEMBLY_ITEMS = ["S-29:skill_paths", "S-30:default_mcps"]


@pytest.mark.parametrize(
    "item_id,imports", SYMBOL_ITEMS, ids=[i[0] for i in SYMBOL_ITEMS]
)
def test_symbol_exists(item_id, imports):
    for module_name, symbol in imports:
        module = importlib.import_module(module_name)
        assert hasattr(module, symbol), f"{item_id}: {module_name}.{symbol} 不存在"


@pytest.mark.parametrize("item", ASSEMBLY_ITEMS, ids=lambda i: i.split(":")[0])
def test_assembly_param_exists(item):
    from agentscope.app.workspace_manager import LocalWorkspaceManager

    param = item.split(":")[1]
    params = inspect.signature(LocalWorkspaceManager.__init__).parameters
    assert param in params


def test_chat_model_base_has_parameters():
    from agentscope.model import ChatModelBase

    assert hasattr(ChatModelBase, "Parameters")


def test_sentinel_registry_count():
    # 注册项＋独立哨兵测试（workspace_manager 隔离参数、LocalWorkspace instructions 参数、
    # LocalWorkspace list_skills 签名、ChatModelBase.Parameters、N-01～N-09、
    # ConfirmResult.rules、官方部分确认语义）
    assert len(SYMBOL_ITEMS) + len(ASSEMBLY_ITEMS) + len(MEMBER_ITEMS) + 16 == 62


def walk_routes(routes):
    for route in routes:
        included = getattr(route, "original_router", None)
        if included is not None and getattr(included, "routes", None) is not None:
            yield from walk_routes(included.routes)
            continue
        inner = getattr(route, "routes", None)
        if inner is not None:
            yield from walk_routes(inner)
            continue
        yield route


def test_n01_client_external_tools_field():
    from agentscope.app._router._schema import ChatRequest
    from agentscope.event import ExternalExecutionResultEvent  # noqa: F401

    assert "client_external_tools" in ChatRequest.model_fields


def test_n08_create_app_extra_agent_tools_param():
    """Task 8：read_attachment 经官方 extra_agent_tools 工厂注入 Toolkit。"""
    import inspect

    from agentscope.app import create_app

    assert "extra_agent_tools" in inspect.signature(create_app).parameters


def test_n02_builtin_ask_user_name():
    import agentscope.app._client_external_tool as module

    source = Path(module.__file__).read_text(encoding="utf-8")
    assert '"AskUser"' in source


def test_n03_chat_queue_endpoints(official_app):
    paths = official_app.openapi()["paths"]
    assert "get" in paths["/chat/queue"]
    assert "patch" in paths["/chat/queue/order"]
    assert {"patch", "delete"} <= set(paths["/chat/queue/{item_id}"])
    assert "post" in paths["/chat/queue/{item_id}/steer"]


def test_n04_steering_symbols():
    from agentscope.middleware import SteeringInput, SteeringMiddleware  # noqa: F401


def test_n05_asr_face(official_app):
    from agentscope.asr import DashScopeASRModel, DashScopeRealtimeASRModel  # noqa: F401

    paths = official_app.openapi()["paths"]
    assert "post" in paths["/asr/transcriptions"]
    assert "post" in paths["/asr/realtime/token"]
    ws_paths = {
        route.path
        for route in walk_routes(official_app.routes)
        if isinstance(route, WebSocketRoute)
    }
    assert "/asr/realtime" in ws_paths


def test_n06_skill_replacement_endpoints(official_app):
    paths = official_app.openapi()["paths"]
    assert "get" in paths["/workspace/skill"]
    assert "delete" in paths["/workspace/skill/{skill_name}"]


def test_n07_background_task_readonly_endpoints(official_app):
    paths = official_app.openapi()["paths"]
    assert "get" in paths["/background-tasks"]
    assert "get" in paths["/background-tasks/{task_id}"]
    assert set(paths["/background-tasks"]) == {"get"}


def test_n10_messages_event_cursor_field(official_app):
    """阶段1：ListMessagesResponse.event_cursor 官方公开面（OpenAPI 机器可读面）."""
    spec = official_app.openapi()
    response = spec["paths"]["/sessions/{session_id}/messages"]["get"]["responses"]["200"]
    schema = response["content"]["application/json"]["schema"]
    ref = schema["$ref"]
    name = ref.rsplit("/", 1)[-1]
    properties = spec["components"]["schemas"][name]["properties"]
    assert "event_cursor" in properties


def test_n11_stream_after_param(official_app):
    """阶段1：官方 stream 端点 after 查询参数公开面（续订游标入口）."""
    spec = official_app.openapi()
    parameters = spec["paths"]["/sessions/{session_id}/stream"]["get"].get(
        "parameters", [],
    )
    assert "after" in {param["name"] for param in parameters}


def test_n09_askuser_public_extra_agent_tools_assembly():
    """AskUser 走官方公开符号与 extra_agent_tools 装配，不再声明 client_builtin_tools。

    产品侧断言＝官方 AskUser 公开符号存在且由生产 extra_agent_tools 工厂装配
    （send/resume/answer 与官方 inbox 唤醒共用同一装配面）；客户端不再发送
    client_builtin_tools（避免同名重复注册与请求级声明双轨）。
    """
    import inspect

    from agentscope.app import create_app
    from agentscope.tool import AskUser, ToolBase

    tool_instance = AskUser()
    assert isinstance(tool_instance, ToolBase)
    assert tool_instance.name == "AskUser"
    assert tool_instance.is_external_tool is True
    assert "extra_agent_tools" in inspect.signature(create_app).parameters

    import uwork_kernel.assembly.app as assembly_app
    import uwork_kernel.assembly.connectors as wiring
    import uwork_kernel.transport.client as kernel_client

    assert "AskUser" in Path(wiring.__file__).read_text(encoding="utf-8")
    assert "extra_agent_tools" in Path(assembly_app.__file__).read_text(encoding="utf-8")
    assert not hasattr(kernel_client, "CLIENT_BUILTIN_TOOLS")
    assert '"client_builtin_tools"' not in Path(
        kernel_client.__file__
    ).read_text(encoding="utf-8")


def test_confirm_result_rules_field_accepts_official_rules():
    """D4 依据：ConfirmResult.rules 携官方 PermissionRule（确认后经引擎沉淀）。"""
    from agentscope.event import ConfirmResult
    from agentscope.message import ToolCallBlock
    from agentscope.permission import PermissionRule

    assert "rules" in ConfirmResult.model_fields
    rule = PermissionRule(
        tool_name="Bash", rule_content="npm install",
        behavior="allow", source="userSettings",
    )
    result = ConfirmResult(
        confirmed=True,
        tool_call=ToolCallBlock(id="call-1", name="Bash", input="{}"),
        rules=[rule],
    )
    assert result.model_dump(mode="json")["rules"] == [rule.model_dump(mode="json")]


async def test_official_partial_confirmation_accepts_subset_rejects_extra():
    """D3 依据：官方 _check_incoming_event 只拒多余 id——子集合法、剩余再挂起。"""
    from agentscope.agent import Agent
    from agentscope.credential import OpenAICredential
    from agentscope.event import ConfirmResult, UserConfirmResultEvent
    from agentscope.message import Msg, TextBlock, ToolCallBlock
    from agentscope.model import OpenAIChatModel

    agent = Agent(
        name="sentinel-agent",
        system_prompt="",
        model=OpenAIChatModel(
            credential=OpenAICredential(api_key="sk-sentinel"), model="gpt-4o"
        ),
    )
    asking = [
        ToolCallBlock(id="call-1", name="demo", input='{"path": "/tmp/a.txt"}',
                      state="asking"),
        ToolCallBlock(id="call-2", name="demo", input='{"path": "/tmp/b.txt"}',
                      state="asking"),
    ]
    agent.state.context.append(
        Msg(
            name="sentinel-agent", role="assistant", id="r-1",
            content=[TextBlock(type="text", text=""), *asking],
        )
    )
    agent.state.reply_id = "r-1"

    def event(*call_ids: str) -> UserConfirmResultEvent:
        return UserConfirmResultEvent(
            reply_id="r-1",
            confirm_results=[
                ConfirmResult(
                    confirmed=True,
                    tool_call=ToolCallBlock(id=call_id, name="demo", input="{}"),
                )
                for call_id in call_ids
            ],
        )

    assert await agent._check_incoming_event(event("call-1")) is True
    with pytest.raises(ValueError, match="not waiting for confirmation"):
        await agent._check_incoming_event(event("call-1", "call-9"))
