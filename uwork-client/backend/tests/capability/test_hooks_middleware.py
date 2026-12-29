"""五事件运行时挂点：PreToolUse 决策替换、PostToolUse 上下文、Stop 续轮与官方限制。"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from agentscope.event import ReplyEndEvent
from agentscope.message import HintBlock, TextBlock, ToolCallBlock, ToolResultState
from agentscope.permission import PermissionBehavior, PermissionDecision
from agentscope.tool import ToolResponse
from agentscope.types import ReplyFinishedReason

from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.hooks_manifest import HOOKS_SCHEMA_1_1_0
from uwork_kernel.capability.hooks_middleware import (
    MAX_STOP_CONTINUATIONS,
    HooksMiddleware,
)
from uwork_kernel.capability.hooks_registry import HookRegistry
from uwork_kernel.capability.hooks_runtime import HookAggregate
from uwork_kernel.capability.plugin_manifest import PLUGIN_SCHEMA_1_1_0
from uwork_kernel.platform.db import init_databases

PLUGIN_ID = "aaaaaaaaaaaa"
PLUGIN_NAME = "hooks-test"

DENY_SCRIPT = (
    "cat > /dev/null\n"
    "printf '%s' '{\"decision\":\"deny\",\"reason\":\"blocked by hook\"}'\n"
)
ALLOW_SCRIPT = "cat > /dev/null\nprintf '%s' '{\"decision\":\"allow\"}'\n"
POST_CONTEXT_SCRIPT = (
    "cat > /dev/null\nprintf '%s' '{\"additional_context\":\"查看单测结果\"}'\n"
)
STOP_ONCE_SCRIPT = """input=$(cat)
printf '%s\\n' "$input" >> "$PLUGIN_DATA/stop.log"
case "$input" in
  *'"continuation_active":true'*) ;;
  *) printf '%s' '{"decision":"continue","reason":"再检查一步"}' ;;
esac
"""
STOP_ALWAYS_SCRIPT = """input=$(cat)
printf '%s\\n' "$input" >> "$PLUGIN_DATA/stop.log"
printf '%s' '{"decision":"continue","reason":"再检查一步"}'
"""


class _FakeState:
    def __init__(self, session_id: str = "session-1") -> None:
        self.session_id = session_id
        self.blocks: list[Any] = []
        self.cur_iter = 0

    def append_context(self, name: str, blocks: list[Any]) -> None:
        self.blocks.extend(blocks)


class _FakeAgent:
    def __init__(self, *, max_iters: int = 8, cur_iter: int = 0) -> None:
        self.name = "agent"
        self.state = _FakeState()
        self.state.cur_iter = cur_iter
        self.react_config = SimpleNamespace(max_iters=max_iters)


def _setup(
    tmp_path: Path,
    scripts: dict[str, str],
    hooks: dict[str, list[dict[str, Any]]],
) -> tuple[AssemblyInput, HookRegistry, Path, Path]:
    data_root = tmp_path / "data"
    data_root.mkdir()
    account_dir = tmp_path / "account"
    init_databases(account_dir)
    plugin = account_dir / "capabilities" / "plugins" / PLUGIN_ID
    (plugin / "hooks").mkdir(parents=True)
    (plugin / "plugin.json").write_text(
        json.dumps({"$schema": PLUGIN_SCHEMA_1_1_0, "name": PLUGIN_NAME, "version": "1.0.0"}),
        encoding="utf-8",
    )
    for name, body in scripts.items():
        path = plugin / "hooks" / name
        path.write_text("#!/bin/sh\n" + body, encoding="utf-8")
        path.chmod(0o755)
    (plugin / "hooks.json").write_text(
        json.dumps({"$schema": HOOKS_SCHEMA_1_1_0, "hooks": hooks}, ensure_ascii=False),
        encoding="utf-8",
    )
    assembly = AssemblyInput(data_root, account_dir)
    registry = HookRegistry.load(assembly)
    return assembly, registry, plugin, data_root / "plugin-data" / PLUGIN_ID


def _middleware(registry: HookRegistry, tmp_path: Path) -> HooksMiddleware:
    return HooksMiddleware(lambda: registry, cwd=str(tmp_path))


async def test_pretooluse_deny_blocks(tmp_path: Path) -> None:
    _, registry, _, _ = _setup(
        tmp_path,
        {"deny": DENY_SCRIPT},
        {"PreToolUse": [{"command": "./hooks/deny"}]},
    )
    mw = _middleware(registry, tmp_path)
    agent = _FakeAgent()
    call = SimpleNamespace(id="call-1", name="Bash", state=None)

    async def base(**_kwargs: Any) -> PermissionDecision:
        return PermissionDecision(PermissionBehavior.ALLOW, "engine allow")

    decision = await mw.on_check_permission(
        agent, {"tool_call": call, "tool": object(), "tool_input": {"command": "ls"}}, base
    )
    assert decision.behavior == PermissionBehavior.DENY
    assert "blocked by hook" in decision.message


async def test_pretooluse_allow_not_shortcircuit_deny(tmp_path: Path) -> None:
    _, registry, _, _ = _setup(
        tmp_path,
        {"allow": ALLOW_SCRIPT},
        {"PreToolUse": [{"command": "./hooks/allow"}]},
    )
    mw = _middleware(registry, tmp_path)
    agent = _FakeAgent()
    call = SimpleNamespace(id="call-1", name="Bash", state=None)
    policy_deny = PermissionDecision(
        PermissionBehavior.DENY, "组织策略禁止", decision_reason="Rule: org-deny"
    )

    async def base(**_kwargs: Any) -> PermissionDecision:
        return policy_deny

    decision = await mw.on_check_permission(
        agent, {"tool_call": call, "tool": object(), "tool_input": {}}, base
    )
    assert decision.behavior == PermissionBehavior.DENY
    assert decision.message == "组织策略禁止"


async def test_pretooluse_allow_converts_only_discretionary_ask(tmp_path: Path) -> None:
    _, registry, _, _ = _setup(
        tmp_path,
        {"allow": ALLOW_SCRIPT},
        {"PreToolUse": [{"command": "./hooks/allow"}]},
    )
    mw = _middleware(registry, tmp_path)
    agent = _FakeAgent()
    call = SimpleNamespace(id="call-1", name="Bash", state=None)

    async def discretionary(**_kwargs: Any) -> PermissionDecision:
        return PermissionDecision(PermissionBehavior.ASK, "ask", decision_reason="Mode: default")

    allow = await mw.on_check_permission(
        agent, {"tool_call": call, "tool": object(), "tool_input": {}}, discretionary
    )
    assert allow.behavior == PermissionBehavior.ALLOW

    for base_decision in (
        PermissionDecision(
            PermissionBehavior.ASK, "safety", decision_reason="Safety check: x", bypass_immune=True
        ),
        PermissionDecision(PermissionBehavior.ASK, "rule", decision_reason="Rule: ask-org"),
        PermissionDecision(PermissionBehavior.ALLOW, "already"),
    ):
        async def base(
            decision: PermissionDecision = base_decision, **_kwargs: Any
        ) -> PermissionDecision:
            return decision

        kept = await mw.on_check_permission(
            agent, {"tool_call": call, "tool": object(), "tool_input": {}}, base
        )
        assert kept.behavior == base_decision.behavior


async def test_posttooluse_additional_context(tmp_path: Path) -> None:
    _, registry, _, _ = _setup(
        tmp_path,
        {"post": POST_CONTEXT_SCRIPT},
        {"PostToolUse": [{"command": "./hooks/post"}]},
    )
    mw = _middleware(registry, tmp_path)
    agent = _FakeAgent()
    call = ToolCallBlock(id="c1", name="Read", input='{"file_path":"/tmp/a"}')
    response = ToolResponse(content=[TextBlock(text="ok")], state=ToolResultState.SUCCESS)

    async def next_handler(**_kwargs: Any) -> Any:
        yield response

    results = [
        item
        async for item in mw.on_acting(
            agent, {"tool_call": call}, next_handler
        )
    ]
    assert results == [response]
    hints = [b.hint for b in agent.state.blocks if isinstance(b, HintBlock)]
    assert "查看单测结果" in hints


POST_SLOW_SCRIPT = (
    "input=$(cat)\n"
    "printf '%s\\n' \"$input\" >> \"$PLUGIN_DATA/post.log\"\n"
    "sleep 0.15\n"
    "printf '%s' '{\"additional_context\":\"查看单测结果\"}'\n"
)


@pytest.mark.parametrize("tool_name", ["Bash", "Glob", "mcp__demo__search"])
async def test_posttooluse_completes_before_terminal_yielded(
    tmp_path: Path, tool_name: str
) -> None:
    """非 state-injected 工具在官方 ToolOffload 收到终态即取消下仍完成 PostToolUse。"""
    _, registry, _, plugin_data = _setup(
        tmp_path,
        {"post": POST_SLOW_SCRIPT},
        {"PostToolUse": [{"command": "./hooks/post"}]},
    )
    mw = _middleware(registry, tmp_path)
    agent = _FakeAgent()
    call = ToolCallBlock(id="c1", name=tool_name, input='{"pattern":"*.md"}')
    response = ToolResponse(content=[TextBlock(text="ok")], state=ToolResultState.SUCCESS)
    queue: asyncio.Queue[Any] = asyncio.Queue()

    async def next_handler(**_kwargs: Any) -> Any:
        yield response

    async def drain() -> None:
        async for item in mw.on_acting(agent, {"tool_call": call}, next_handler):
            queue.put_nowait(item)

    task = asyncio.create_task(drain())
    first = await asyncio.wait_for(queue.get(), timeout=5)
    try:
        assert first is response
    finally:
        # 复刻官方 ToolOffload：收到终态 ToolResponse 即取消内层 drain 任务
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    hints = [b.hint for b in agent.state.blocks if isinstance(b, HintBlock)]
    assert "查看单测结果" in hints
    logged = (plugin_data / "post.log").read_text(encoding="utf-8")
    assert f'"tool_name":"{tool_name}"' in logged


async def test_posttooluse_skipped_on_interrupted(tmp_path: Path) -> None:
    _, registry, _, plugin_data = _setup(
        tmp_path,
        {"post": 'echo hit >> "$PLUGIN_DATA/marker.log"\n' + POST_CONTEXT_SCRIPT},
        {"PostToolUse": [{"command": "./hooks/post"}]},
    )
    mw = _middleware(registry, tmp_path)
    agent = _FakeAgent()
    call = ToolCallBlock(id="c1", name="Read", input='{"file_path":"/tmp/a"}')
    response = ToolResponse(content=[TextBlock(text="ok")], state=ToolResultState.INTERRUPTED)

    async def next_handler(**_kwargs: Any) -> Any:
        yield response

    results = [item async for item in mw.on_acting(agent, {"tool_call": call}, next_handler)]
    assert results == [response]
    assert not (plugin_data / "marker.log").exists()
    assert agent.state.blocks == []


async def test_stop_continue_once_and_continuation_active(tmp_path: Path) -> None:
    _, registry, _, plugin_data = _setup(
        tmp_path,
        {"stop": STOP_ONCE_SCRIPT},
        {"Stop": [{"command": "./hooks/stop"}]},
    )
    mw = _middleware(registry, tmp_path)
    agent = _FakeAgent()
    ends = [
        ReplyEndEvent(session_id="session-1", reply_id="r1",
                      finished_reason=ReplyFinishedReason.COMPLETED),
        ReplyEndEvent(session_id="session-1", reply_id="r1",
                      finished_reason=ReplyFinishedReason.COMPLETED),
    ]

    async def next_handler(**_kwargs: Any) -> Any:
        for event in ends:
            yield event

    yielded = [e async for e in mw.on_reply(agent, {"inputs": None}, next_handler)]
    assert len(yielded) == 1 and yielded[0] is ends[1]
    hints = [b.hint for b in agent.state.blocks if isinstance(b, HintBlock)]
    assert hints == ["再检查一步"]
    lines = (plugin_data / "stop.log").read_text(encoding="utf-8").splitlines()
    assert len(lines) == 2
    assert '"continuation_active":false' in lines[0]
    assert '"continuation_active":true' in lines[1]


async def test_stop_continuation_limit(tmp_path: Path) -> None:
    _, registry, _, plugin_data = _setup(
        tmp_path,
        {"stop": STOP_ALWAYS_SCRIPT},
        {"Stop": [{"command": "./hooks/stop"}]},
    )
    mw = _middleware(registry, tmp_path)
    agent = _FakeAgent()
    ends = [
        ReplyEndEvent(session_id="session-1", reply_id="r1",
                      finished_reason=ReplyFinishedReason.COMPLETED)
        for _ in range(MAX_STOP_CONTINUATIONS + 1)
    ]

    async def next_handler(**_kwargs: Any) -> Any:
        for event in ends:
            yield event

    yielded = [e async for e in mw.on_reply(agent, {"inputs": None}, next_handler)]
    assert yielded == [ends[-1]]
    lines = (plugin_data / "stop.log").read_text(encoding="utf-8").splitlines()
    assert len(lines) == MAX_STOP_CONTINUATIONS


async def test_stop_exceed_max_iters_unblocks_next_round(tmp_path: Path) -> None:
    _, registry, _, _ = _setup(
        tmp_path,
        {"stop": STOP_ONCE_SCRIPT},
        {"Stop": [{"command": "./hooks/stop"}]},
    )
    mw = _middleware(registry, tmp_path)
    agent = _FakeAgent(max_iters=5, cur_iter=5)
    observed: list[int] = []
    ends = [
        ReplyEndEvent(session_id="session-1", reply_id="r1",
                      finished_reason=ReplyFinishedReason.EXCEED_MAX_ITERS),
        ReplyEndEvent(session_id="session-1", reply_id="r1",
                      finished_reason=ReplyFinishedReason.COMPLETED),
    ]

    async def next_handler(**_kwargs: Any) -> Any:
        yield ends[0]
        observed.append(agent.state.cur_iter)
        yield ends[1]

    yielded = [e async for e in mw.on_reply(agent, {"inputs": None}, next_handler)]
    assert yielded == [ends[1]]
    assert observed and observed[0] < 5


async def test_stop_interrupted_not_swallowed(tmp_path: Path) -> None:
    _, registry, _, plugin_data = _setup(
        tmp_path,
        {"stop": STOP_ALWAYS_SCRIPT},
        {"Stop": [{"command": "./hooks/stop"}]},
    )
    mw = _middleware(registry, tmp_path)
    agent = _FakeAgent()
    interrupted = ReplyEndEvent(
        session_id="session-1", reply_id="r1",
        finished_reason=ReplyFinishedReason.INTERRUPTED,
    )
    failed = ReplyEndEvent(
        session_id="session-1", reply_id="r1", finished_reason=ReplyFinishedReason.ERROR
    )

    async def next_handler(**_kwargs: Any) -> Any:
        yield interrupted
        yield failed

    yielded = [e async for e in mw.on_reply(agent, {"inputs": None}, next_handler)]
    assert yielded == [interrupted, failed]
    assert not (plugin_data / "stop.log").exists()
    assert agent.state.blocks == []


async def test_pretooluse_handler_failure_continues(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, registry, _, _ = _setup(
        tmp_path,
        {"fail": "cat > /dev/null\nexit 3\n"},
        {"PreToolUse": [{"command": "./hooks/fail"}]},
    )

    async def failed_event(*_args: Any, **_kwargs: Any) -> HookAggregate:
        return HookAggregate(failed=True, decision=None)

    monkeypatch.setattr("uwork_kernel.capability.hooks_middleware.run_event", failed_event)
    mw = _middleware(registry, tmp_path)
    agent = _FakeAgent()
    call = SimpleNamespace(id="call-1", name="Bash", state=None)
    base_decision = PermissionDecision(
        PermissionBehavior.ASK, "ask", decision_reason="Mode: default"
    )

    async def base(**_kwargs: Any) -> PermissionDecision:
        return base_decision

    decision = await mw.on_check_permission(
        agent, {"tool_call": call, "tool": object(), "tool_input": {}}, base
    )
    assert decision is base_decision
    assert decision.behavior == PermissionBehavior.ASK


async def test_pretooluse_explicit_deny_blocks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, registry, _, _ = _setup(
        tmp_path,
        {"deny": DENY_SCRIPT},
        {"PreToolUse": [{"command": "./hooks/deny"}]},
    )

    async def denied_event(*_args: Any, **_kwargs: Any) -> HookAggregate:
        return HookAggregate(decision="deny", reasons=("x",))

    monkeypatch.setattr("uwork_kernel.capability.hooks_middleware.run_event", denied_event)
    mw = _middleware(registry, tmp_path)
    agent = _FakeAgent()
    call = SimpleNamespace(id="call-1", name="Bash", state=None)

    async def base(**_kwargs: Any) -> PermissionDecision:
        return PermissionDecision(PermissionBehavior.ALLOW, "engine allow")

    decision = await mw.on_check_permission(
        agent, {"tool_call": call, "tool": object(), "tool_input": {}}, base
    )
    assert decision.behavior == PermissionBehavior.DENY
    assert "x" in decision.message


async def test_pretooluse_failing_hook_script_continues(tmp_path: Path) -> None:
    _, registry, _, _ = _setup(
        tmp_path,
        {"fail": "cat > /dev/null\nexit 3\n"},
        {"PreToolUse": [{"command": "./hooks/fail"}]},
    )
    mw = _middleware(registry, tmp_path)
    agent = _FakeAgent()
    call = SimpleNamespace(id="call-1", name="Bash", state=None)
    base_decision = PermissionDecision(
        PermissionBehavior.ASK, "ask", decision_reason="Mode: default"
    )

    async def base(**_kwargs: Any) -> PermissionDecision:
        return base_decision

    decision = await mw.on_check_permission(
        agent, {"tool_call": call, "tool": object(), "tool_input": {}}, base
    )
    assert decision is base_decision


async def test_prompt_context_injected_on_reasoning(tmp_path: Path) -> None:
    data_root = tmp_path / "data"
    data_root.mkdir()
    account_dir = tmp_path / "account"
    init_databases(account_dir)
    registry = HookRegistry.load(AssemblyInput(data_root, account_dir))
    mw = _middleware(registry, tmp_path)
    agent = _FakeAgent()
    inputs = [SimpleNamespace(metadata={"hook_context": ["产品注入的上下文"]})]

    async def reply_next(**_kwargs: Any) -> Any:
        if False:
            yield None

    _ = [e async for e in mw.on_reply(agent, {"inputs": inputs}, reply_next)]

    async def reasoning_next(**_kwargs: Any) -> Any:
        yield "reasoning"

    events = [e async for e in mw.on_reasoning(agent, {}, reasoning_next)]
    assert events == ["reasoning"]
    hints = [b.hint for b in agent.state.blocks if isinstance(b, HintBlock)]
    assert "产品注入的上下文" in hints
