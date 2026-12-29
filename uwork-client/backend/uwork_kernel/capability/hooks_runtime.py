"""hooks 子进程执行契约与结果合并（§3.20.8）。

每次调用新进程、cwd 插件根、stdin 单 JSON 后关闭、stdout 空或单对象（{} 非法）、
非零/超时/超限即失败且不产出结果；PLUGIN_ROOT/PLUGIN_DATA 经白名单环境注入。
"""

from __future__ import annotations

import json
import os
import sys
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from agentscope.tool import ExecResult

from uwork_kernel.capability.hooks_manifest import (
    HOOK_HANDLER_FAILED,
    HOOKS_REQUEST_DENIED,
    HOOKS_UNAVAILABLE,
    Handler,
    HooksManifestError,
    expand_placeholders,
    handler_argv,
)
from uwork_kernel.capability.hooks_matcher import Matcher
from uwork_kernel.platform.errors import CodeMessageError

HOOK_TIMEOUT_SECONDS = 30.0
MAX_HOOK_OUTPUT_BYTES = 1024 * 1024
_BASE_ENV_KEYS = ("PATH", "LANG", "LC_ALL", "TZ")
_ENV_OUTPUT_KEYS = {
    "SessionStart": frozenset({"additional_context"}),
    "PostToolUse": frozenset({"additional_context"}),
}


class HooksDeniedError(CodeMessageError):
    """UserPromptSubmit 拒绝整请求（HTTP 403，安全原因透传给提交者）。"""

    def __init__(self, message: str) -> None:
        super().__init__(HOOKS_REQUEST_DENIED, message)


class HookSandboxUnavailable(RuntimeError):
    """沙箱后端不可用（fail-closed → HOOKS_UNAVAILABLE 披露）。"""


@dataclass(frozen=True)
class HookBinding:
    plugin_id: str
    plugin_root: Path
    plugin_data: Path
    handler: Handler
    source: str = "plugin"
    matcher: Matcher | None = None
    timeout: float = HOOK_TIMEOUT_SECONDS
    is_async: bool = False
    shell_command: str | None = None
    var_names: tuple[str, str] = ("PLUGIN_ROOT", "PLUGIN_DATA")


@dataclass(frozen=True)
class HookInvocation:
    argv: tuple[str, ...]
    cwd: str
    env: dict[str, str]
    stdin: bytes
    timeout: float
    plugin_root: str
    plugin_data: str
    var_names: tuple[str, str] = ("PLUGIN_ROOT", "PLUGIN_DATA")


HookRunner = Callable[[HookInvocation], Awaitable[ExecResult]]


@dataclass(frozen=True)
class HookResult:
    ok: bool
    decision: dict[str, Any] | None = None
    code: str | None = None
    detail: str = ""


@dataclass(frozen=True)
class HookAggregate:
    decision: str | None = None
    reasons: tuple[str, ...] = ()
    contexts: tuple[str, ...] = ()
    failed: bool = False
    unavailable: bool = False
    details: tuple[str, ...] = ()


def hook_env(
    plugin_root: str,
    plugin_data: str,
    var_names: tuple[str, str] = ("PLUGIN_ROOT", "PLUGIN_DATA"),
) -> dict[str, str]:
    """白名单环境：仅基础运行变量＋根/数据变量，HOME/TMPDIR 指向数据位。"""
    env: dict[str, str] = {}
    for key in _BASE_ENV_KEYS:
        value = os.environ.get(key)
        if value:
            env[key] = value
    env.setdefault("PATH", "/usr/bin:/bin")
    env["HOME"] = plugin_data
    env["TMPDIR"] = plugin_data
    env[var_names[0]] = plugin_root
    env[var_names[1]] = plugin_data
    return env


def _shell_argv(command: str) -> list[str]:
    """shell 形态 argv：POSIX sh -c／Windows PowerShell（命令串交平台 shell）。"""
    if sys.platform == "win32":
        return ["powershell", "-NoProfile", "-Command", command]
    return ["sh", "-c", command]


async def _sandbox_runner(invocation: HookInvocation) -> ExecResult:
    """默认执行器：挂官方 BackendBase 沙箱接缝（沙箱不可用即 fail-closed）。"""
    from uwork_kernel.sandbox.backend import SandboxedBackend
    from uwork_kernel.sandbox.config import SandboxConfig, SandboxUnavailableError

    try:
        config = SandboxConfig.for_plugin(
            invocation.plugin_root,
            invocation.plugin_data,
            stdin_data=invocation.stdin,
            env=invocation.env,
            var_names=invocation.var_names,
        )
        backend = SandboxedBackend(config)
        return await backend.exec_shell(
            list(invocation.argv), cwd=invocation.cwd, timeout=invocation.timeout
        )
    except (SandboxUnavailableError, ValueError, OSError) as exc:
        raise HookSandboxUnavailable(str(exc)) from exc


async def run_hook(
    handler: Handler,
    event_input: dict[str, Any],
    plugin_root: str | Path,
    plugin_data: str | Path,
    *,
    runner: HookRunner | None = None,
    timeout: float = HOOK_TIMEOUT_SECONDS,
    shell_command: str | None = None,
    var_names: tuple[str, str] = ("PLUGIN_ROOT", "PLUGIN_DATA"),
) -> HookResult:
    """执行单个 handler：解析 argv/env/stdin→新进程→校验退出码与输出闭包。"""
    root = os.path.realpath(plugin_root)
    data = os.path.realpath(plugin_data)
    try:
        Path(data).mkdir(parents=True, exist_ok=True)
    except OSError:
        return HookResult(False, code=HOOK_HANDLER_FAILED, detail="spawn_failed")
    if shell_command is not None:
        argv = _shell_argv(expand_placeholders(shell_command, root, data, var_names))
    else:
        try:
            argv = handler_argv(handler, root, data, var_names)
        except HooksManifestError:
            return HookResult(False, code=HOOK_HANDLER_FAILED, detail="command_invalid")
    payload = json.dumps(event_input, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    invocation = HookInvocation(
        argv=tuple(argv),
        cwd=root,
        env=hook_env(root, data, var_names),
        stdin=payload,
        timeout=timeout,
        plugin_root=root,
        plugin_data=data,
        var_names=var_names,
    )
    execute = runner or _sandbox_runner
    try:
        result = await execute(invocation)
    except HookSandboxUnavailable:
        return HookResult(False, code=HOOKS_UNAVAILABLE, detail="sandbox_unavailable")
    except OSError:
        return HookResult(False, code=HOOK_HANDLER_FAILED, detail="spawn_failed")
    if result.exit_code == -1 and result.stderr.strip() == b"timed out":
        return HookResult(False, code=HOOK_HANDLER_FAILED, detail="timeout")
    if result.exit_code == -1 and result.stderr.strip() == b"output limit exceeded":
        return HookResult(False, code=HOOK_HANDLER_FAILED, detail="output_too_large")
    if not result.ok():
        return HookResult(False, code=HOOK_HANDLER_FAILED, detail="nonzero_exit")
    if len(result.stdout) > MAX_HOOK_OUTPUT_BYTES:
        return HookResult(False, code=HOOK_HANDLER_FAILED, detail="output_too_large")
    event = str(event_input.get("hook_event_name", ""))
    decision, invalid = validate_hook_output(event, result.stdout)
    if invalid is not None:
        return HookResult(False, code=HOOK_HANDLER_FAILED, detail=invalid)
    return HookResult(True, decision=decision)


def _nonempty_str(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def validate_hook_output(
    event: str, raw: bytes
) -> tuple[dict[str, Any] | None, str | None]:
    """校验 status-0 stdout：空白＝无意见；否则须为事件输出闭包单对象。"""
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        return None, "invalid_output"
    if not text.strip():
        return None, None
    try:
        parsed: Any = json.loads(text)
    except (ValueError, TypeError):
        return None, "invalid_output"
    if not isinstance(parsed, dict):
        return None, "invalid_output"
    if event in _ENV_OUTPUT_KEYS:
        if set(parsed) == {"additional_context"} and _nonempty_str(
            parsed["additional_context"]
        ):
            return dict(parsed), None
        return None, "invalid_output"
    if event == "UserPromptSubmit":
        if set(parsed) == {"additional_context"} and _nonempty_str(
            parsed["additional_context"]
        ):
            return dict(parsed), None
        if (
            set(parsed) == {"decision", "reason"}
            and parsed["decision"] == "deny"
            and _nonempty_str(parsed["reason"])
        ):
            return dict(parsed), None
        return None, "invalid_output"
    if event == "PreToolUse":
        if parsed == {"decision": "allow"}:
            return {"decision": "allow"}, None
        if (
            set(parsed) == {"decision", "reason"}
            and parsed["decision"] == "deny"
            and _nonempty_str(parsed["reason"])
        ):
            return dict(parsed), None
        return None, "invalid_output"
    if event == "Stop":
        if (
            set(parsed) == {"decision", "reason"}
            and parsed["decision"] == "continue"
            and _nonempty_str(parsed["reason"])
        ):
            return dict(parsed), None
        return None, "invalid_output"
    return None, "invalid_output"


def merge_hook_results(event: str, results: Sequence[HookResult]) -> HookAggregate:
    """按事件合并成功结果：deny>allow>无意见；拒绝时丢弃全部上下文。"""
    contexts: list[str] = []
    reasons: list[str] = []
    allows = 0
    for result in results:
        if not result.ok or not isinstance(result.decision, dict):
            continue
        decision = result.decision
        if event in ("SessionStart", "PostToolUse"):
            contexts.append(str(decision["additional_context"]))
        elif event == "UserPromptSubmit":
            if decision.get("decision") == "deny":
                reasons.append(str(decision["reason"]))
            elif "additional_context" in decision:
                contexts.append(str(decision["additional_context"]))
        elif event == "PreToolUse":
            if decision.get("decision") == "deny":
                reasons.append(str(decision["reason"]))
            elif decision.get("decision") == "allow":
                allows += 1
        elif event == "Stop" and decision.get("decision") == "continue":
            reasons.append(str(decision["reason"]))
    failed = any(not result.ok for result in results)
    unavailable = any(result.code == HOOKS_UNAVAILABLE for result in results)
    details = tuple(result.detail for result in results if not result.ok)
    if event == "PreToolUse":
        decision_name = "deny" if reasons else "allow" if allows else None
    elif event == "UserPromptSubmit":
        decision_name = "deny" if reasons else None
    elif event == "Stop":
        decision_name = "continue" if reasons else None
    else:
        decision_name = None
    if decision_name == "deny":
        contexts = []
    return HookAggregate(
        decision=decision_name,
        reasons=tuple(reasons),
        contexts=tuple(contexts),
        failed=failed,
        unavailable=unavailable,
        details=details,
    )
