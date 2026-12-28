"""tool_profile 操作语义投影（§3.20.8）：五投影按 defined operation，非工具名。"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from agentscope.message import TextBlock, ToolCallBlock, ToolResultState
from agentscope.permission import PermissionBehavior, PermissionDecision
from agentscope.tool import Bash, Edit, ExecResult, PowerShell, Read, ToolBase, ToolResponse, Write

from uwork_kernel.capability.hooks_manifest import Handler
from uwork_kernel.capability.hooks_middleware import HooksMiddleware
from uwork_kernel.capability.hooks_registry import HookRegistry
from uwork_kernel.capability.hooks_runtime import HookBinding, HookInvocation
from uwork_kernel.capability.tool_profile import (
    ToolProfile,
    is_read_only_invocation,
    project_tool_profile,
    project_tool_result,
)
from uwork_kernel.web_fetch.tool import WebFetchTool


class _CustomTool(ToolBase):
    name: str = "Custom"
    description: str = ""
    input_schema: dict[str, Any] = {"type": "object", "properties": {}}
    is_concurrency_safe: bool = True
    is_read_only: bool = False

    async def call(self, **kwargs: Any) -> Any:
        return None

    async def check_permissions(
        self, tool_input: dict[str, Any], context: Any
    ) -> PermissionDecision:
        return PermissionDecision(PermissionBehavior.PASSTHROUGH, "passthrough")


class _FakeMcpTool(ToolBase):
    name: str = "mcp__srv__lookup"
    description: str = ""
    input_schema: dict[str, Any] = {"type": "object", "properties": {}}
    is_concurrency_safe: bool = False
    is_read_only: bool = True
    is_mcp: bool = True
    mcp_name: str | None = "srv"

    async def call(self, **kwargs: Any) -> Any:
        return None

    async def check_permissions(
        self, tool_input: dict[str, Any], context: Any
    ) -> PermissionDecision:
        return PermissionDecision(PermissionBehavior.PASSTHROUGH, "passthrough")


class _MyBash(Bash):
    pass


def test_mcp_profile_uses_arguments_projection() -> None:
    profile = project_tool_profile(_FakeMcpTool(), {"q": "天气", "n": 2})
    assert profile == ToolProfile("mcp", {"name": "lookup", "arguments": {"q": "天气", "n": 2}})
    empty = project_tool_profile(_FakeMcpTool(), {})
    assert empty == ToolProfile("mcp", {"name": "lookup", "arguments": {}})


def test_shell_profile_for_bash_and_powershell() -> None:
    assert project_tool_profile(Bash(), {"command": "ls -la"}) == ToolProfile(
        "shell", {"command": "ls -la"}
    )
    assert project_tool_profile(PowerShell(), {"command": "Get-ChildItem"}) == ToolProfile(
        "shell", {"command": "Get-ChildItem"}
    )
    assert project_tool_profile(_MyBash(), {"command": "pwd"}) == ToolProfile(
        "shell", {"command": "pwd"}
    )
    assert project_tool_profile(Bash(), {}) is None
    assert project_tool_profile(Bash(), {"command": 123}) is None


def test_file_read_and_modify_profiles() -> None:
    assert project_tool_profile(Read(), {"file_path": "/tmp/a.txt"}) == ToolProfile(
        "file.read", {"path": "/tmp/a.txt"}
    )
    write_profile = project_tool_profile(
        Write(), {"file_path": "/tmp/a.txt", "content": "x"}
    )
    assert write_profile == ToolProfile(
        "file.modify", {"operations": [{"kind": "write", "path": "/tmp/a.txt"}]}
    )
    assert project_tool_profile(Edit(), {"file_path": "/tmp/a.txt", "old_string": "a"}) == (
        ToolProfile("file.modify", {"operations": [{"kind": "edit", "path": "/tmp/a.txt"}]})
    )
    assert project_tool_profile(Read(), {"file_path": "relative.txt"}) is None
    assert project_tool_profile(Write(), {}) is None


def test_web_fetch_profile_and_no_web_search_mapping() -> None:
    assert project_tool_profile(WebFetchTool(), {"url": "https://example.com/a"}) == ToolProfile(
        "web.fetch", {"url": "https://example.com/a"}
    )
    assert project_tool_profile(WebFetchTool(), {"url": "file:///etc/passwd"}) is None
    started = project_tool_profile(
        WebFetchTool(), {"url": "https://example.com/a", "start_index": 2}
    )
    assert started == ToolProfile("web.fetch", {"url": "https://example.com/a"})
    search_tool = _CustomTool()
    search_tool.name = "WebSearch"
    assert project_tool_profile(search_tool, {"query": "x"}) is None


def test_projection_by_operation_semantics_not_name() -> None:
    fake_read = _CustomTool()
    fake_read.name = "Read"
    # 同名但 defined operation 不是单文件读取 → 不投影
    assert project_tool_profile(fake_read, {"file_path": "/tmp/a.txt"}) is None
    fake_bash = _CustomTool()
    fake_bash.name = "Bash"
    assert project_tool_profile(fake_bash, {"command": "ls"}) is None
    fake_fetch = _CustomTool()
    fake_fetch.name = "WebFetch"
    assert project_tool_profile(fake_fetch, {"url": "https://example.com"}) is None
    assert project_tool_profile(_FakeMcpTool(), {"file_path": "/tmp/a.txt"}) == ToolProfile(
        "mcp", {"name": "lookup", "arguments": {"file_path": "/tmp/a.txt"}}
    )


async def test_read_only_uses_official_dynamic_check() -> None:
    assert await is_read_only_invocation(Bash(), {"command": "ls -la"}) is True
    assert await is_read_only_invocation(Bash(), {"command": "touch x"}) is False
    assert await is_read_only_invocation(Bash(), {"command": "ls $(rm -rf /)"}) is False
    assert await is_read_only_invocation(Read(), {"file_path": "/tmp/a"}) is True
    assert await is_read_only_invocation(Write(), {"file_path": "/tmp/a"}) is False


def test_result_projection_shapes() -> None:
    modify = ToolProfile("file.modify", {"operations": [{"kind": "write", "path": "/tmp/a"}]})
    ok = ToolResponse(content=[], state=ToolResultState.SUCCESS)
    assert project_tool_result(modify, ok) == ToolProfile(
        modify.name, modify.input, {}
    )
    failed = ToolResponse(
        content=[TextBlock(text="Edit failed: no match")], state=ToolResultState.ERROR
    )
    assert project_tool_result(modify, failed) == ToolProfile(
        modify.name, modify.input, {"error": "Edit failed: no match"}
    )

    read = ToolProfile("file.read", {"path": "/tmp/a"})
    read_ok = ToolResponse(
        content=[TextBlock(text="line1\nline2")], state=ToolResultState.SUCCESS
    )
    assert project_tool_result(read, read_ok) == ToolProfile(
        "file.read",
        {"path": "/tmp/a"},
        {"content": [{"type": "text", "text": "line1\nline2"}]},
    )

    mcp = ToolProfile("mcp", {"name": "lookup", "arguments": {}})
    mcp_ok = ToolResponse(content=[TextBlock(text="result")], state=ToolResultState.SUCCESS)
    assert project_tool_result(mcp, mcp_ok) == ToolProfile(
        "mcp",
        mcp.input,
        {"content": [{"type": "text", "text": "result"}], "isError": False},
    )

    shell = ToolProfile("shell", {"command": "echo hi"})
    assert project_tool_result(
        shell, ToolResponse(content=[TextBlock(text="hi")], state=ToolResultState.SUCCESS)
    ) is None  # 退出码不可得：整份省略
    with_exit = ToolResponse(
        content=[TextBlock(text="hi")], state=ToolResultState.SUCCESS, metadata={"exit_code": 0}
    )
    assert project_tool_result(shell, with_exit) == ToolProfile(
        "shell", shell.input, {"output": "hi", "exit_code": 0}
    )

    fetch = ToolProfile("web.fetch", {"url": "https://example.com"})
    assert project_tool_result(fetch, mcp_ok) is None  # 状态码不可得：省略
    with_status = ToolResponse(
        content=[TextBlock(text="page")],
        state=ToolResultState.SUCCESS,
        metadata={"status_code": 404},
    )
    assert project_tool_result(fetch, with_status) == ToolProfile(
        "web.fetch",
        {"url": "https://example.com"},
        {"status_code": 404, "content": [{"type": "text", "text": "page"}]},
    )
    assert ToolProfile("mcp", {"name": "x", "arguments": {}}).to_payload() == {
        "name": "mcp",
        "input": {"name": "x", "arguments": {}},
    }
    assert ToolProfile("mcp", {}, {"isError": False}).to_payload() == {
        "name": "mcp",
        "input": {},
        "result": {"isError": False},
    }


async def test_middleware_emits_tool_profile_in_pre_and_post(tmp_path: Path) -> None:
    captured: list[HookInvocation] = []

    async def runner(invocation: HookInvocation) -> ExecResult:
        captured.append(invocation)
        event = json.loads(invocation.stdin)
        if event["hook_event_name"] == "PreToolUse":
            return ExecResult(0, b'{"decision":"allow"}', b"")
        return ExecResult(0, b'{"additional_context":"ctx"}', b"")

    registry = HookRegistry.from_bindings({
        "PreToolUse": [HookBinding("p", tmp_path, tmp_path / "d", Handler("./hooks/x"))],
        "PostToolUse": [HookBinding("p", tmp_path, tmp_path / "d", Handler("./hooks/x"))],
    })

    class _State:
        session_id = "session-1"

        def append_context(self, name: str, blocks: list[Any]) -> None:
            return None

    read_tool = Read()

    class _Toolkit:
        async def check_tool_available(self, name: str, groups: Any) -> Any:
            return read_tool

    agent = SimpleNamespace(
        name="agent",
        state=_State(),
        toolkit=_Toolkit(),
        react_config=SimpleNamespace(max_iters=8),
    )
    mw = HooksMiddleware(lambda: registry, cwd=str(tmp_path), runner=runner)

    async def base(**_kwargs: Any) -> PermissionDecision:
        return PermissionDecision(PermissionBehavior.ASK, "ask", decision_reason="Mode: default")

    call = ToolCallBlock(id="c1", name="Bash", input='{"command":"ls"}')
    decision = await mw.on_check_permission(
        agent, {"tool_call": call, "tool": Bash(), "tool_input": {"command": "ls"}}, base
    )
    assert decision.behavior == PermissionBehavior.ALLOW
    pre = json.loads(captured[0].stdin)
    assert pre["tool_profile"] == {"name": "shell", "input": {"command": "ls"}}

    read_call = ToolCallBlock(id="c2", name="Read", input='{"file_path":"/tmp/a.txt"}')
    response = ToolResponse(content=[TextBlock(text="body")], state=ToolResultState.SUCCESS)

    async def acting(**_kwargs: Any) -> Any:
        yield response

    _ = [item async for item in mw.on_acting(agent, {"tool_call": read_call}, acting)]
    post = json.loads(captured[1].stdin)
    assert post["tool_profile"] == {
        "name": "file.read",
        "input": {"path": "/tmp/a.txt"},
        "result": {"content": [{"type": "text", "text": "body"}]},
    }

    # 未映射工具（自定义同名假工具）省略 tool_profile
    fake = _CustomTool()
    fake.name = "Read"
    decision2 = await mw.on_check_permission(
        agent,
        {"tool_call": call, "tool": fake, "tool_input": {"file_path": "/tmp/a"}},
        base,
    )
    assert decision2.behavior == PermissionBehavior.ALLOW
    pre2 = json.loads(captured[2].stdin)
    assert "tool_profile" not in pre2
