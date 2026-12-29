"""hooks dispatch 单源判据（§3.20.8）：matcher／async／timeout 透传／shell 形态。"""

import asyncio
from pathlib import Path

import pytest
from agentscope.tool import ExecResult

from uwork_kernel.capability.hooks_dispatch import run_event, shutdown_hooks
from uwork_kernel.capability.hooks_matcher import normalize_matcher
from uwork_kernel.capability.hooks_runtime import (
    HOOK_TIMEOUT_SECONDS,
    Handler,
    HookBinding,
    HookInvocation,
)


@pytest.fixture(autouse=True)
async def _cleanup_tasks() -> None:
    yield
    await shutdown_hooks()


def _binding(root: Path, data: Path, command: str, **kw: object) -> HookBinding:
    return HookBinding("p", root, data, Handler(command=command), **kw)


async def test_matcher_filters_non_matching(tmp_path: Path) -> None:
    calls: list[str] = []

    async def runner(inv: HookInvocation) -> ExecResult:
        calls.append(inv.argv[0])
        return ExecResult(exit_code=0, stdout=b'{"decision":"allow"}', stderr=b"")

    bindings = [
        _binding(tmp_path, tmp_path / "d1", "write_cmd", matcher=normalize_matcher("Write")),
        _binding(tmp_path, tmp_path / "d2", "all_cmd", matcher=normalize_matcher("*")),
    ]
    agg = await run_event(
        "PreToolUse", bindings,
        {"hook_event_name": "PreToolUse", "tool_name": "Bash"}, runner=runner)
    assert calls == ["all_cmd"]
    assert agg.decision == "allow"


async def test_matcher_ignored_for_non_tool_events(tmp_path: Path) -> None:
    calls: list[str] = []

    async def runner(inv: HookInvocation) -> ExecResult:
        calls.append(inv.argv[0])
        return ExecResult(exit_code=0, stdout=b'{"additional_context":"ctx"}', stderr=b"")

    bindings = [
        _binding(tmp_path, tmp_path / "d1", "cmd", matcher=normalize_matcher("Write")),
    ]
    agg = await run_event(
        "SessionStart", bindings, {"hook_event_name": "SessionStart"}, runner=runner)
    assert calls == ["cmd"]
    assert agg.contexts == ("ctx",)


async def test_async_excluded_from_decision_and_non_blocking(tmp_path: Path) -> None:
    calls: list[str] = []
    release = asyncio.Event()

    async def runner(inv: HookInvocation) -> ExecResult:
        calls.append(inv.argv[0])
        if inv.argv[0] == "async_cmd":
            await release.wait()
            return ExecResult(exit_code=0, stdout=b'{"decision":"deny","reason":"x"}', stderr=b"")
        return ExecResult(exit_code=0, stdout=b'{"decision":"allow"}', stderr=b"")

    bindings = [
        _binding(tmp_path, tmp_path / "d1", "sync_cmd"),
        _binding(tmp_path, tmp_path / "d2", "async_cmd", is_async=True),
    ]
    agg = await run_event(
        "PreToolUse", bindings,
        {"hook_event_name": "PreToolUse", "tool_name": "Bash"}, runner=runner)
    # async 不阻塞：run_event 立即返回，仅同步 handler 参与决策
    assert agg.decision == "allow" and agg.reasons == () and not agg.failed
    await asyncio.sleep(0)
    assert "async_cmd" in calls
    release.set()
    await shutdown_hooks()


async def test_per_binding_timeout_passthrough(tmp_path: Path) -> None:
    seen: dict[str, float] = {}

    async def runner(inv: HookInvocation) -> ExecResult:
        seen[inv.argv[0]] = inv.timeout
        return ExecResult(exit_code=0, stdout=b'{"decision":"allow"}', stderr=b"")

    bindings = [
        _binding(tmp_path, tmp_path / "d1", "fast_cmd", timeout=5.0),
        _binding(tmp_path, tmp_path / "d2", "default_cmd"),
    ]
    await run_event(
        "PreToolUse", bindings,
        {"hook_event_name": "PreToolUse", "tool_name": "Bash"}, runner=runner)
    assert seen["fast_cmd"] == 5.0
    assert seen["default_cmd"] == HOOK_TIMEOUT_SECONDS


async def test_shell_form_argv_and_env(tmp_path: Path) -> None:
    captured: list[HookInvocation] = []

    async def runner(inv: HookInvocation) -> ExecResult:
        captured.append(inv)
        return ExecResult(exit_code=0, stdout=b'{"decision":"allow"}', stderr=b"")

    binding = _binding(
        tmp_path, tmp_path / "data", "unused",
        source="user", shell_command="echo ${HOOK_ROOT}",
        var_names=("HOOK_ROOT", "HOOK_DATA"))
    await run_event(
        "PreToolUse", [binding],
        {"hook_event_name": "PreToolUse", "tool_name": "Bash"}, runner=runner)
    inv = captured[0]
    assert inv.argv[0] in ("sh", "powershell")
    assert inv.argv[-1] == "echo " + inv.env["HOOK_ROOT"]
    assert "HOOK_ROOT" in inv.env and "HOOK_DATA" in inv.env
    assert "PLUGIN_ROOT" not in inv.env


def test_user_hook_child_env_uses_hook_names(tmp_path: Path) -> None:
    """沙箱最终 child env 按 var_names 注入：用户级 HOOK_*，不泄漏 PLUGIN_*。"""
    import os

    from uwork_kernel.sandbox.config import SandboxConfig, build_child_env

    config = SandboxConfig.for_plugin(
        tmp_path, tmp_path / "data", var_names=("HOOK_ROOT", "HOOK_DATA"))
    env = build_child_env(config)
    assert env["HOOK_ROOT"] == os.path.realpath(tmp_path)
    assert "HOOK_DATA" in env
    assert "PLUGIN_ROOT" not in env and "PLUGIN_DATA" not in env