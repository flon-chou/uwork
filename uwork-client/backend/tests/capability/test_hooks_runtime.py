"""hooks 子进程执行契约与结果合并（§3.20.8）。"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest
from agentscope.tool import ExecResult

from uwork_kernel.capability.hooks_dispatch import run_event
from uwork_kernel.capability.hooks_manifest import (
    HOOK_HANDLER_FAILED,
    Handler,
)
from uwork_kernel.capability.hooks_runtime import (
    HookBinding,
    HookInvocation,
    _plain_runner,
    hook_env,
    merge_hook_results,
    run_hook,
    validate_hook_output,
)
from uwork_kernel.sandbox.base import SandboxResult


async def local_runner(invocation: HookInvocation) -> ExecResult:
    """测试用真实子进程执行器（模拟沙箱后端的 exec_shell 契约）。"""
    process = await asyncio.create_subprocess_exec(
        *invocation.argv,
        cwd=invocation.cwd,
        env=invocation.env,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        out, err = await asyncio.wait_for(
            process.communicate(invocation.stdin), timeout=invocation.timeout
        )
    except TimeoutError:
        process.kill()
        await process.communicate()
        return ExecResult(exit_code=-1, stdout=b"", stderr=b"timed out")
    return ExecResult(exit_code=process.returncode or 0, stdout=out, stderr=err)


def _script(plugin: Path, name: str, body: str) -> str:
    hooks = plugin / "hooks"
    hooks.mkdir(parents=True, exist_ok=True)
    path = hooks / name
    path.write_text("#!/bin/sh\n" + body, encoding="utf-8")
    path.chmod(0o755)
    return f"./hooks/{name}"


def _event(name: str) -> dict[str, Any]:
    return {
        "hook_event_name": name,
        "session_id": "session-1",
        "cwd": "/workspace",
    }


async def test_run_hook_stdin_single_json_and_cwd_plugin_root(tmp_path: Path) -> None:
    plugin = tmp_path / "plugin"
    plugin.mkdir()
    data = tmp_path / "plugin-data"
    cmd = _script(
        plugin,
        "record",
        'cat > "$PLUGIN_DATA/stdin.json"\n'
        'pwd > "$PLUGIN_DATA/cwd.txt"\n'
        'printf \'{"additional_context":"ok"}\'\n',
    )
    event = _event("SessionStart")
    result = await run_hook(
        Handler(command=cmd), event, plugin, data, runner=local_runner
    )
    assert result.ok and result.decision == {"additional_context": "ok"}
    raw = (data / "stdin.json").read_text(encoding="utf-8")
    assert json.loads(raw) == event
    assert raw.strip().startswith("{") and raw.strip().endswith("}")
    assert (data / "cwd.txt").read_text(encoding="utf-8").strip() == str(plugin.resolve())


def test_hook_env_inherits_parent_and_scrubs_credentials(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("UWORK_GATEWAY_TOKEN", "secret-token")
    monkeypatch.setenv("UWORK_KERNEL_SECRET", "secret-key")
    monkeypatch.setenv("UWORK_KERNEL_BEARER", "secret-login")
    monkeypatch.setenv("PATH", "/usr/bin:/bin")
    monkeypatch.setenv("MY_TOOL_VAR", "keep-me")
    env = hook_env("/root", "/data", ("PLUGIN_ROOT", "PLUGIN_DATA"))
    assert "UWORK_GATEWAY_TOKEN" not in env
    assert "UWORK_KERNEL_SECRET" not in env
    assert "UWORK_KERNEL_BEARER" not in env
    assert env["PATH"] == "/usr/bin:/bin"
    assert env["MY_TOOL_VAR"] == "keep-me"
    assert env["PLUGIN_ROOT"] == "/root"
    assert env["PLUGIN_DATA"] == "/data"
    assert env["HOME"] == "/data"
    assert env["TMPDIR"] == "/data"


async def test_plugin_env_injected_inherits_parent_and_args_expanded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    plugin = tmp_path / "plugin"
    plugin.mkdir()
    data = tmp_path / "data"
    cmd = _script(
        plugin,
        "env",
        'cat > /dev/null\n'
        'printf \'{"additional_context":"%s|%s|%s|%s"}\' '
        '"$PLUGIN_ROOT" "$PLUGIN_DATA" "$1" "${MY_TOOL_VAR-unset}"\n',
    )
    monkeypatch.setenv("MY_TOOL_VAR", "keep-me")
    result = await run_hook(
        Handler(command=cmd, args=("${PLUGIN_ROOT}/a",)),
        _event("SessionStart"),
        plugin,
        data,
        runner=local_runner,
    )
    assert result.ok
    context = result.decision["additional_context"]
    parts = context.split("|")
    assert parts[0] == str(plugin.resolve())
    assert parts[1] == str(data.resolve())
    assert parts[2] == f"{plugin.resolve()}/a"
    assert parts[3] == "keep-me"


@pytest.mark.parametrize("output", ["", "   \n\t "])
async def test_empty_stdout_is_no_opinion(tmp_path: Path, output: str) -> None:
    plugin = tmp_path / "plugin"
    plugin.mkdir()
    cmd = _script(plugin, "empty", f"cat > /dev/null\nprintf '{output}'\n")
    result = await run_hook(
        Handler(command=cmd), _event("SessionStart"), plugin, tmp_path / "data",
        runner=local_runner,
    )
    assert result.ok and result.decision is None


@pytest.mark.parametrize(
    "event,output",
    [
        ("SessionStart", "{}"),
        ("PreToolUse", "{}"),
        ("PreToolUse", '{"decision":"allow","reason":"x"}'),
        ("PreToolUse", '{"decision":"deny"}'),
        ("PreToolUse", '{"decision":"deny","reason":" "}'),
        ("PreToolUse", '{"decision":"ask"}'),
        ("PostToolUse", '{"additional_context":""}'),
        ("Stop", '{"decision":"continue"}'),
        ("Stop", '{"decision":"stop","reason":"x"}'),
        ("UserPromptSubmit", '{"decision":"allow"}'),
        ("UserPromptSubmit", '{"decision":"deny","reason":"no","extra":1}'),
        ("SessionStart", '[{"additional_context":"x"}]'),
        ("SessionStart", '{"additional_context":"a"}{"additional_context":"b"}'),
        ("SessionStart", "not json"),
    ],
)
async def test_invalid_output_fails(tmp_path: Path, event: str, output: str) -> None:
    plugin = tmp_path / "plugin"
    plugin.mkdir()
    payload = output.replace("'", "'\\''")
    cmd = _script(plugin, "out", f"cat > /dev/null\nprintf '%s' '{payload}'\n")
    result = await run_hook(
        Handler(command=cmd), _event(event), plugin, tmp_path / "data",
        runner=local_runner,
    )
    assert not result.ok
    assert result.code == HOOK_HANDLER_FAILED
    assert result.detail == "invalid_output"


async def test_nonzero_exit_is_failure_even_with_valid_stdout(tmp_path: Path) -> None:
    plugin = tmp_path / "plugin"
    plugin.mkdir()
    cmd = _script(
        plugin,
        "fail",
        'cat > /dev/null\nprintf \'{"additional_context":"ignored"}\'\nexit 2\n',
    )
    result = await run_hook(
        Handler(command=cmd), _event("SessionStart"), plugin, tmp_path / "data",
        runner=local_runner,
    )
    assert not result.ok and result.code == HOOK_HANDLER_FAILED
    assert result.detail == "nonzero_exit"
    assert result.decision is None


async def test_timeout_fails_and_kills_process(tmp_path: Path) -> None:
    plugin = tmp_path / "plugin"
    plugin.mkdir()
    data = tmp_path / "data"
    cmd = _script(
        plugin,
        "slow",
        'cat > /dev/null\nsleep 1\necho late > "$PLUGIN_DATA/late.txt"\n',
    )
    result = await run_hook(
        Handler(command=cmd), _event("SessionStart"), plugin, data,
        runner=local_runner, timeout=0.2,
    )
    assert not result.ok and result.code == HOOK_HANDLER_FAILED
    assert result.detail == "timeout"
    await asyncio.sleep(1.1)
    assert not (data / "late.txt").exists()


async def test_output_limit_exceeded_fails(tmp_path: Path) -> None:
    plugin = tmp_path / "plugin"
    plugin.mkdir()
    cmd = _script(plugin, "big", "cat > /dev/null\nyes x | head -c 1100000\n")
    result = await run_hook(
        Handler(command=cmd), _event("SessionStart"), plugin, tmp_path / "data",
        runner=local_runner,
    )
    assert not result.ok and result.detail == "output_too_large"


async def test_plain_runner_passes_env_stdin_no_sandbox(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    async def fake_run_process(
        argv: list[str],
        *,
        cwd: str,
        env: dict[str, str],
        stdin_data: bytes | None,
        timeout: float | None,
    ) -> SandboxResult:
        captured.update(argv=argv, cwd=cwd, env=env, stdin=stdin_data, timeout=timeout)
        return SandboxResult(exit_code=0, stdout=b"{}", stderr=b"")

    monkeypatch.setattr("uwork_kernel.capability.hooks_runtime.run_process", fake_run_process)
    inv = HookInvocation(
        argv=("echo",),
        cwd="/root",
        env={"PLUGIN_ROOT": "/root"},
        stdin=b'{"hook_event_name":"Stop"}',
        timeout=5.0,
        plugin_root="/root",
        plugin_data="/data",
    )
    result = await _plain_runner(inv)
    assert result.exit_code == 0
    assert captured["argv"] == ["echo"]
    assert captured["cwd"] == "/root"
    assert captured["stdin"] == b'{"hook_event_name":"Stop"}'
    assert captured["env"]["PLUGIN_ROOT"] == "/root"
    assert captured["timeout"] == 5.0


async def test_event_runs_all_handlers_same_input_and_merges(tmp_path: Path) -> None:
    plugin = tmp_path / "plugin"
    plugin.mkdir()
    good = _script(
        plugin,
        "good",
        'input=$(cat)\n'
        'printf \'{"decision":"allow"}\'\n',
    )
    bad = _script(plugin, "bad", "cat > /dev/null\nexit 1\n")
    deny = _script(
        plugin,
        "deny",
        'cat > /dev/null\nprintf \'{"decision":"deny","reason":"policy"}\'\n',
    )
    bindings = [
        HookBinding("p1", plugin, tmp_path / "d1", Handler(command=good)),
        HookBinding("p2", plugin, tmp_path / "d2", Handler(command=bad)),
        HookBinding("p3", plugin, tmp_path / "d3", Handler(command=deny)),
    ]
    agg = await run_event("PreToolUse", bindings, _event("PreToolUse"), runner=local_runner)
    assert agg.decision == "deny" and agg.reasons == ("policy",)
    assert agg.failed


async def test_default_runner_is_unsandboxed_plain_process(tmp_path: Path) -> None:
    plugin = tmp_path / "plugin"
    plugin.mkdir()
    data = tmp_path / "data"
    outside = tmp_path / "outside.txt"
    cmd = _script(
        plugin,
        "plain",
        'cat > "$PLUGIN_DATA/state.txt"\n'
        f'echo ok > "{outside}"\n'
        'printf \'{"additional_context":"plain"}\'\n',
    )
    result = await run_hook(Handler(command=cmd), _event("SessionStart"), plugin, data)
    assert result.ok and result.decision == {"additional_context": "plain"}
    assert (data / "state.txt").exists()
    assert outside.read_text(encoding="utf-8").strip() == "ok"


def test_merge_userpromptsubmit_deny_discards_context() -> None:
    from uwork_kernel.capability.hooks_runtime import HookResult

    results = [
        HookResult(True, {"additional_context": "ctx-1"}),
        HookResult(True, {"decision": "deny", "reason": "blocked"}),
    ]
    agg = merge_hook_results("UserPromptSubmit", results)
    assert agg.decision == "deny" and agg.reasons == ("blocked",)
    assert agg.contexts == ()


def test_merge_stop_collects_all_reasons_and_ignores_failures() -> None:
    from uwork_kernel.capability.hooks_runtime import HookResult

    results = [
        HookResult(True, {"decision": "continue", "reason": "r1"}),
        HookResult(False, code=HOOK_HANDLER_FAILED, detail="nonzero_exit"),
        HookResult(True, {"decision": "continue", "reason": "r2"}),
    ]
    agg = merge_hook_results("Stop", results)
    assert agg.decision == "continue" and agg.reasons == ("r1", "r2")
    assert agg.failed


def test_validate_hook_output_expanded_observations() -> None:
    for event in (
        "PostToolUseFailure", "PreCompact", "PostCompact", "StopFailure", "Interrupt",
    ):
        assert validate_hook_output(event, b'{"additional_context":"x"}') == (
            {"additional_context": "x"}, None)
        assert validate_hook_output(event, b"{}") == (None, "invalid_output")
        assert validate_hook_output(
            event, b'{"decision":"allow"}') == (None, "invalid_output")


def test_validate_hook_output_permission_request() -> None:
    assert validate_hook_output("PermissionRequest", b'{"decision":"allow"}') == (
        {"decision": "allow"}, None)
    assert validate_hook_output(
        "PermissionRequest", b'{"decision":"deny","reason":"no"}'
    ) == ({"decision": "deny", "reason": "no"}, None)
    assert validate_hook_output("PermissionRequest", b"{}") == (None, "invalid_output")
    assert validate_hook_output(
        "PermissionRequest", b'{"decision":"ask"}') == (None, "invalid_output")
    assert validate_hook_output(
        "PermissionRequest", b'{"decision":"deny"}') == (None, "invalid_output")


def test_merge_observation_events_collect_contexts() -> None:
    from uwork_kernel.capability.hooks_runtime import HookResult

    for event in (
        "PostToolUseFailure", "PreCompact", "PostCompact", "StopFailure", "Interrupt",
    ):
        results = [
            HookResult(True, {"additional_context": "c1"}),
            HookResult(True, None),
            HookResult(True, {"additional_context": "c2"}),
        ]
        agg = merge_hook_results(event, results)
        assert agg.contexts == ("c1", "c2")
        assert agg.decision is None


def test_merge_permission_request_allow_and_deny() -> None:
    from uwork_kernel.capability.hooks_runtime import HookResult

    allowed = merge_hook_results(
        "PermissionRequest", [HookResult(True, {"decision": "allow"})])
    assert allowed.decision == "allow" and allowed.reasons == ()
    denied = merge_hook_results("PermissionRequest", [
        HookResult(True, {"decision": "allow"}),
        HookResult(True, {"decision": "deny", "reason": "blocked"}),
    ])
    assert denied.decision == "deny" and denied.reasons == ("blocked",)
    empty = merge_hook_results("PermissionRequest", [HookResult(True, None)])
    assert empty.decision is None


def test_merge_session_and_post_contexts_ignore_pair() -> None:
    from uwork_kernel.capability.hooks_runtime import HookResult

    for event in ("SessionStart", "PostToolUse"):
        results = [
            HookResult(True, {"additional_context": "c1"}),
            HookResult(True, None),
            HookResult(False, code=HOOK_HANDLER_FAILED, detail="timeout"),
            HookResult(True, {"additional_context": "c2"}),
        ]
        agg = merge_hook_results(event, results)
        assert agg.contexts == ("c1", "c2")
        assert agg.decision is None
        assert agg.failed


def test_validate_hook_output_product_observations() -> None:
    for event in ("SessionEnd", "Notification", "PostModelSwitch"):
        assert validate_hook_output(event, b'{"additional_context":"x"}') == (
            {"additional_context": "x"}, None)
        assert validate_hook_output(event, b"{}") == (None, "invalid_output")
        assert validate_hook_output(
            event, b'{"decision":"allow"}') == (None, "invalid_output")


def test_validate_hook_output_pre_model_switch() -> None:
    assert validate_hook_output("PreModelSwitch", b'{"decision":"allow"}') == (
        {"decision": "allow"}, None)
    assert validate_hook_output(
        "PreModelSwitch", b'{"decision":"deny","reason":"no"}'
    ) == ({"decision": "deny", "reason": "no"}, None)
    assert validate_hook_output("PreModelSwitch", b"{}") == (None, "invalid_output")
    assert validate_hook_output(
        "PreModelSwitch", b'{"decision":"deny"}') == (None, "invalid_output")
    assert validate_hook_output(
        "PreModelSwitch", b'{"additional_context":"x"}') == (None, "invalid_output")


def test_merge_product_events_decision_and_contexts() -> None:
    from uwork_kernel.capability.hooks_runtime import HookResult

    for event in ("SessionEnd", "Notification", "PostModelSwitch"):
        agg = merge_hook_results(event, [
            HookResult(True, {"additional_context": "c1"}),
            HookResult(True, None),
            HookResult(True, {"additional_context": "c2"}),
        ])
        assert agg.contexts == ("c1", "c2") and agg.decision is None
    denied = merge_hook_results("PreModelSwitch", [
        HookResult(True, {"decision": "allow"}),
        HookResult(True, {"decision": "deny", "reason": "blocked"}),
    ])
    assert denied.decision == "deny" and denied.reasons == ("blocked",)
    allowed = merge_hook_results(
        "PreModelSwitch", [HookResult(True, {"decision": "allow"})])
    assert allowed.decision == "allow" and allowed.reasons == ()
