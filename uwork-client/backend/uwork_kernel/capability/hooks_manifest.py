"""hooks.json 解析单源与命令/占位符契约（Agent Plugins 1.1.0 §7.3；§3.20.8）。

外层非法只禁用该插件 hooks 组件（``HOOKS_CONFIG_INVALID``，不使插件失效）；
未知事件/空成员/非法 handler 逐项跳过（失败隔离三级），合法 handler 继续加载。
"""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any

from uwork_kernel.platform.errors import CodeMessageError

HOOKS_SCHEMA_1_1_0 = "https://agent-plugins.org/schemas/1.1.0/hooks.schema.json"
HOOK_EVENTS: tuple[str, ...] = (
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "PostToolUse",
    "Stop",
)
HOOKS_COMPONENT_PATH = "hooks.json"

# hooks 域登记错误码（§3.20.8，零正文）
HOOKS_CONFIG_INVALID = "HOOKS_CONFIG_INVALID"
HOOK_HANDLER_FAILED = "HOOK_HANDLER_FAILED"
HOOKS_UNAVAILABLE = "HOOKS_UNAVAILABLE"
HOOKS_REQUEST_DENIED = "HOOKS_REQUEST_DENIED"

_ALLOWED_TOP_KEYS = frozenset({"$schema", "hooks"})
_ALLOWED_HANDLER_KEYS = frozenset({"command", "args", "extensions"})


class HooksManifestError(CodeMessageError):
    """hooks 配置错误（外层非法/组件禁用；code 固定 HOOKS_CONFIG_INVALID）。"""

    def __init__(self, message: str) -> None:
        super().__init__(HOOKS_CONFIG_INVALID, message)


class _HandlerInvalid(Exception):
    """单个 handler 不满足闭包/命令约束（仅跳过该 handler）。"""


@dataclass(frozen=True)
class Handler:
    command: str
    args: tuple[str, ...] = ()
    extensions: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class HooksConfig:
    events: dict[str, list[Handler]]
    skipped: tuple[str, ...] = ()


def parse_hooks(payload: str | Path) -> HooksConfig:
    """解析插件根 hooks.json；缺失返回空配置，外层非法抛 HooksManifestError。"""
    root = Path(payload)
    hooks_path = root / HOOKS_COMPONENT_PATH
    if not hooks_path.exists() and not hooks_path.is_symlink():
        return HooksConfig(events={})
    if hooks_path.is_symlink() or not hooks_path.is_file():
        raise HooksManifestError("hooks.json 须为普通文件")
    try:
        raw: Any = json.loads(hooks_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise HooksManifestError("hooks.json 不可解析") from exc
    if not isinstance(raw, dict) or not set(raw) <= _ALLOWED_TOP_KEYS:
        raise HooksManifestError("hooks.json 顶层字段非法")
    if raw.get("$schema") != HOOKS_SCHEMA_1_1_0:
        raise HooksManifestError("hooks.json $schema 非 1.1.0 规范标识")
    hooks = raw.get("hooks")
    if not isinstance(hooks, dict):
        raise HooksManifestError("hooks.json 缺 hooks 对象")
    events: dict[str, list[Handler]] = {}
    skipped: list[str] = []
    for event_name, members in hooks.items():
        if event_name not in HOOK_EVENTS or not isinstance(members, list) or not members:
            skipped.append(f"event:{event_name}")
            continue
        handlers: list[Handler] = []
        for index, raw_handler in enumerate(members):
            try:
                handlers.append(_parse_handler(raw_handler, root))
            except _HandlerInvalid:
                skipped.append(f"handler:{event_name}:{index}")
        if handlers:
            events[event_name] = handlers
    return HooksConfig(events=events, skipped=tuple(skipped))


def _parse_handler(raw: Any, root: Path) -> Handler:
    if not isinstance(raw, dict) or not set(raw) <= _ALLOWED_HANDLER_KEYS:
        raise _HandlerInvalid
    command = raw.get("command")
    if not isinstance(command, str) or not _valid_command(command, root):
        raise _HandlerInvalid
    args_raw = raw.get("args")
    if args_raw is None:
        args: tuple[str, ...] = ()
    elif isinstance(args_raw, list) and all(isinstance(a, str) for a in args_raw):
        args = tuple(args_raw)
    else:
        raise _HandlerInvalid
    ext_raw = raw.get("extensions")
    if ext_raw is None:
        extensions: dict[str, Any] = {}
    elif isinstance(ext_raw, dict) and all(isinstance(v, dict) for v in ext_raw.values()):
        extensions = {str(k): v for k, v in ext_raw.items()}
    else:
        raise _HandlerInvalid
    return Handler(command=command, args=args, extensions=extensions)


def _valid_command(command: str, root: Path) -> bool:
    if not command or "\x00" in command or any(ch.isspace() for ch in command):
        return False
    if command.startswith("./"):
        rest = command[2:]
        if not rest or "\\" in command or rest.startswith("/"):
            return False
        if ".." in PurePosixPath(rest).parts:
            return False
        real_root = os.path.realpath(root)
        candidate = os.path.realpath(os.path.join(real_root, rest))
        return candidate != real_root and candidate.startswith(real_root + os.sep)
    # 单 token bare 可执行名：不得含路径分隔符或 - 前缀（防选项/参数注入）
    return (
        "/" not in command and "\\" not in command
        and command not in (".", "..") and not command.startswith("-")
    )


def resolve_command(command: str, plugin_root: str | Path) -> str:
    """命令解析为可执行 token：./ 相对路径解析到插件根内绝对 realpath，bare 原样。"""
    root = Path(plugin_root)
    if not _valid_command(command, root):
        raise HooksManifestError("hooks command 非法或越出插件根")
    if command.startswith("./"):
        real_root = os.path.realpath(root)
        return os.path.realpath(os.path.join(real_root, command[2:]))
    return command


def expand_placeholders(
    value: str,
    plugin_root: str,
    plugin_data: str,
    var_names: tuple[str, str] = ("PLUGIN_ROOT", "PLUGIN_DATA"),
) -> str:
    """单遍非递归展开 ${VAR0}/${VAR1}（re.sub 不重扫替换文本）。"""
    mapping = {var_names[0]: plugin_root, var_names[1]: plugin_data}
    pattern = re.compile(r"\$\{(" + "|".join(re.escape(n) for n in var_names) + r")\}")
    return pattern.sub(lambda match: mapping[match.group(1)], value)


def handler_argv(
    handler: Handler,
    plugin_root: str | Path,
    plugin_data: str | Path,
    var_names: tuple[str, str] = ("PLUGIN_ROOT", "PLUGIN_DATA"),
) -> list[str]:
    """构造 argv：command 仅解析不展开；args 单遍展开变量（默认插件变量）。"""
    root = os.path.realpath(plugin_root)
    data = os.path.realpath(plugin_data)
    argv0 = resolve_command(handler.command, root)
    return [
        argv0,
        *(expand_placeholders(arg, root, data, var_names) for arg in handler.args),
    ]
