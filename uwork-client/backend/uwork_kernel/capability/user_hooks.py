"""用户级 hooks 方言解析与账号侧车存储（§3.20.8；Claude Code 方言）。

command 双形态（无 args＝shell／有 args＝exec）、matcher 三档、timeout 默认随事件、
async 后台、逐 handler 启停位置键。唯一写者＝保存端点：原子写＋位置键重算（保留仍存在
的启停位）。外层非法抛 UserHooksError（用户源禁用，不影响插件源）；非可执行事件/非
command 类型逐项 skipped 披露，不静默执行。
"""

from __future__ import annotations

import json
import os
import re
import secrets
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from uwork_kernel.capability.hooks_manifest import (
    HooksManifestError,
    resolve_command,
)
from uwork_kernel.capability.hooks_matcher import (
    TOOL_MATCH_EVENTS,
    Matcher,
    normalize_matcher,
)
from uwork_kernel.platform import runtime_paths
from uwork_kernel.platform.errors import CodeMessageError

USER_HOOKS_CONFIG_INVALID = "USER_HOOKS_CONFIG_INVALID"

# Claude Code 方言事件识别集（保存可写入）；运行时仅 EXECUTABLE_HOOK_EVENTS 可执行，
# 其余（待接缝子代理等）load 时 skipped 披露（ADR-047）
CLAUDE_HOOK_EVENTS = frozenset({
    "SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop",
    "PostToolUseFailure", "PermissionRequest", "PreCompact", "PostCompact",
    "StopFailure", "Interrupt", "SubagentStart", "SubagentStop", "SessionEnd",
    "Notification", "PreModelSwitch", "PostModelSwitch",
})
# 插件源恒 Agent Plugins 标准五事件；用户源扩展事件按生命周期序（15 事件，ADR-047）
USER_HOOK_EVENT_ORDER: tuple[str, ...] = (
    "SessionStart", "UserPromptSubmit", "PreToolUse", "PermissionRequest",
    "PostToolUse", "PostToolUseFailure", "PreCompact", "PostCompact",
    "Stop", "StopFailure", "Interrupt", "SessionEnd", "Notification",
    "PreModelSwitch", "PostModelSwitch",
)
EXECUTABLE_HOOK_EVENTS = frozenset(USER_HOOK_EVENT_ORDER)
_DEFAULT_TIMEOUT = 600.0
_USER_PROMPT_TIMEOUT = 30.0
_MAX_TIMEOUT = 600
_TOP_KEYS = frozenset({"hooks", "state"})
_STATE_KEY_RE = re.compile(r"^([^:]+):(\d+):(\d+)$")


class UserHooksError(CodeMessageError):
    """用户级配置外层非法或保存校验失败（固定码＋字段标识，零命令正文）。"""

    def __init__(self, field: str) -> None:
        super().__init__(
            USER_HOOKS_CONFIG_INVALID,
            "用户级 hooks 配置非法，请检查后重试。",
            {"field": field},
        )


@dataclass(frozen=True)
class UserHandler:
    command: str
    args: tuple[str, ...]
    shell: bool
    timeout: float
    is_async: bool
    enabled: bool
    group: int = 0
    handler: int = 0


@dataclass(frozen=True)
class UserGroup:
    matcher: Matcher
    handlers: tuple[UserHandler, ...]
    matcher_raw: str | None = None


@dataclass(frozen=True)
class UserHooksConfig:
    events: dict[str, tuple[UserGroup, ...]]
    skipped: tuple[str, ...] = ()


def _hooks_root(account_id: str) -> Path:
    return runtime_paths.account_user_hooks_file(account_id).parent


def _read_raw(account_id: str) -> dict[str, Any] | None:
    path = runtime_paths.account_user_hooks_file(account_id)
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    except OSError as exc:
        raise UserHooksError("read") from exc
    try:
        raw: Any = json.loads(text)
    except ValueError as exc:
        raise UserHooksError("json") from exc
    if not isinstance(raw, dict) or not set(raw) <= _TOP_KEYS:
        raise UserHooksError("top")
    return raw


def _validate_state(raw: Any) -> dict[str, bool]:
    if not isinstance(raw, dict):
        raise UserHooksError("state")
    state: dict[str, bool] = {}
    for key, value in raw.items():
        if (
            not isinstance(key, str)
            or not _STATE_KEY_RE.match(key)
            or not isinstance(value, bool)
            or key.split(":", 1)[0] not in CLAUDE_HOOK_EVENTS
        ):
            raise UserHooksError("state")
        state[key] = value
    return state


def _validate_matcher(raw: Any, event: str, gi: int) -> None:
    try:
        normalize_matcher(raw)
    except re.error:
        raise UserHooksError(f"matcher:{event}:{gi}") from None


def _validate_command_handler(raw: dict[str, Any], root: Path, field: str) -> None:
    command = raw.get("command")
    if not isinstance(command, str) or not command.strip():
        raise UserHooksError(field)
    args_raw = raw.get("args")
    if args_raw is None:
        args: list[Any] = []
    elif isinstance(args_raw, list) and all(isinstance(a, str) for a in args_raw):
        args = args_raw
    else:
        raise UserHooksError(field)
    if args:
        try:
            resolve_command(command, root)
        except HooksManifestError:
            raise UserHooksError(field) from None
    timeout = raw.get("timeout")
    if timeout is not None and (
        not isinstance(timeout, int)
        or isinstance(timeout, bool)
        or not 1 <= timeout <= _MAX_TIMEOUT
    ):
        raise UserHooksError(field)
    if not isinstance(raw.get("async", False), bool):
        raise UserHooksError(field)


def save_user_hooks(account_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    """整份保存：服务端校验＋位置键重算＋原子写，返回视图（hooks＋state）。"""
    if not isinstance(payload, dict) or not set(payload) <= _TOP_KEYS:
        raise UserHooksError("top")
    hooks = payload.get("hooks", {})
    if not isinstance(hooks, dict):
        raise UserHooksError("hooks")
    state = _validate_state(payload.get("state", {}))
    root = _hooks_root(account_id)
    new_state: dict[str, bool] = {}
    for event, members in hooks.items():
        if event not in CLAUDE_HOOK_EVENTS or not isinstance(members, list):
            raise UserHooksError(f"event:{event}")
        for gi, group in enumerate(members):
            if not isinstance(group, dict):
                raise UserHooksError(f"group:{event}:{gi}")
            if event in TOOL_MATCH_EVENTS:
                _validate_matcher(group.get("matcher"), event, gi)
            handlers = group.get("hooks")
            if not isinstance(handlers, list):
                raise UserHooksError(f"group:{event}:{gi}")
            for hi, raw in enumerate(handlers):
                if not isinstance(raw, dict):
                    raise UserHooksError(f"handler:{event}:{gi}:{hi}")
                if raw.get("type") != "command":
                    continue
                field = f"handler:{event}:{gi}:{hi}"
                _validate_command_handler(raw, root, field)
                if not state.get(f"{event}:{gi}:{hi}", True):
                    new_state[f"{event}:{gi}:{hi}"] = False
    record: dict[str, Any] = {"hooks": hooks, "state": new_state}
    _write_atomic(runtime_paths.account_user_hooks_file(account_id), record)
    return {"hooks": hooks, "state": new_state}


def _parse_user_handler(
    raw: Any, event: str, root: Path, state: dict[str, Any], gi: int, hi: int
) -> UserHandler | None:
    if not isinstance(raw, dict) or raw.get("type") != "command":
        return None
    command = raw.get("command")
    if not isinstance(command, str) or not command.strip():
        return None
    args_raw = raw.get("args")
    if args_raw is None:
        args: tuple[str, ...] = ()
    elif isinstance(args_raw, list) and all(isinstance(a, str) for a in args_raw):
        args = tuple(args_raw)
    else:
        return None
    shell = not args
    if not shell:
        try:
            resolve_command(command, root)
        except HooksManifestError:
            return None
    timeout_raw = raw.get("timeout")
    if timeout_raw is None:
        timeout = (
            _USER_PROMPT_TIMEOUT if event == "UserPromptSubmit" else _DEFAULT_TIMEOUT
        )
    elif (
        isinstance(timeout_raw, int)
        and not isinstance(timeout_raw, bool)
        and 1 <= timeout_raw <= _MAX_TIMEOUT
    ):
        timeout = float(timeout_raw)
    else:
        return None
    is_async = raw.get("async", False)
    if not isinstance(is_async, bool):
        return None
    enabled_raw = state.get(f"{event}:{gi}:{hi}", True)
    enabled = enabled_raw if isinstance(enabled_raw, bool) else True
    return UserHandler(
        command=command, args=args, shell=shell, timeout=timeout,
        is_async=is_async, enabled=enabled, group=gi, handler=hi,
    )


def load_user_hooks(account_id: str) -> UserHooksConfig:
    """解析账号侧车为规范化配置；缺失＝空态，外层非法抛 UserHooksError。"""
    raw = _read_raw(account_id)
    if raw is None:
        return UserHooksConfig(events={})
    hooks = raw.get("hooks", {})
    if not isinstance(hooks, dict):
        raise UserHooksError("hooks")
    state_raw = raw.get("state", {})
    state = state_raw if isinstance(state_raw, dict) else {}
    root = _hooks_root(account_id)
    events: dict[str, tuple[UserGroup, ...]] = {}
    skipped: list[str] = []
    for event, members in hooks.items():
        if event not in EXECUTABLE_HOOK_EVENTS or not isinstance(members, list):
            skipped.append(f"event:{event}")
            continue
        groups: list[UserGroup] = []
        for gi, group in enumerate(members):
            if not isinstance(group, dict) or not isinstance(group.get("hooks"), list):
                skipped.append(f"group:{event}:{gi}")
                continue
            # matcher 仅工具事件按工具名匹配；其余事件忽略（不校验语法、不因非法正则跳过整组）
            if event in TOOL_MATCH_EVENTS:
                try:
                    matcher = normalize_matcher(group.get("matcher"))
                except re.error:
                    skipped.append(f"matcher:{event}:{gi}")
                    continue
            else:
                matcher = Matcher("all")
            raw_matcher = group.get("matcher")
            matcher_raw = raw_matcher if isinstance(raw_matcher, str) else None
            handlers: list[UserHandler] = []
            for hi, rh in enumerate(group["hooks"]):
                parsed = _parse_user_handler(rh, event, root, state, gi, hi)
                if parsed is None:
                    skipped.append(f"handler:{event}:{gi}:{hi}")
                    continue
                handlers.append(parsed)
            if handlers:
                groups.append(UserGroup(
                    matcher=matcher, handlers=tuple(handlers), matcher_raw=matcher_raw))
        if groups:
            events[event] = tuple(groups)
    return UserHooksConfig(events=events, skipped=tuple(skipped))


def user_hooks_view(account_id: str) -> dict[str, Any]:
    """GET 读面：用户配置（Claude 方言 hooks 对象）＋顶层 state；缺失＝空态。"""
    raw = _read_raw(account_id)
    if raw is None:
        return {"hooks": {}, "state": {}}
    hooks = raw.get("hooks", {})
    state = raw.get("state", {})
    return {
        "hooks": hooks if isinstance(hooks, dict) else {},
        "state": state if isinstance(state, dict) else {},
    }


def _cleanup(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        return


def _write_atomic(path: Path, record: dict[str, Any]) -> None:
    tmp = path.with_name(f".{path.name}.{secrets.token_hex(4)}.tmp")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tmp.open("w", encoding="utf-8", newline="\n") as handle:
            handle.write(json.dumps(record, ensure_ascii=False, indent=2) + "\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    except OSError as exc:
        _cleanup(tmp)
        raise UserHooksError("write") from exc
    except BaseException:
        _cleanup(tmp)
        raise