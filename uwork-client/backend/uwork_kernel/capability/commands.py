"""插件命令（com.uwork/commands/*.md）解析、可用集与 slash 注入（§3.20.7）。

提示级组件不执行代码：解析 frontmatter（description/argument-hint/allowed-tools）与
Markdown 正文；`/插件名:命令名 [参数]` 命中已启用插件命令时把正文注入用户消息并写
metadata.command；allowed-tools 译为当轮官方 PermissionRule ALLOW（不覆盖 deny/安全 ASK）。
"""

from __future__ import annotations

import logging
import re
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING, Any

import yaml
from agentscope.permission import PermissionBehavior, PermissionRule

from uwork_kernel.capability.plugin_manifest import (
    CAPABILITY_MANIFEST_INVALID,
    PluginManifestError,
    component_binding_id,
    parse_plugin_manifest,
)

if TYPE_CHECKING:
    from uwork_kernel.capability.assembly import AssemblyInput

logger = logging.getLogger("uwork_kernel.capability.commands")
_SLASH_RE = re.compile(
    r"^/([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?):(\S+)(?:[ \t]+([\s\S]*))?$"
)
_TOOL_SPEC_RE = re.compile(r"^([A-Za-z][A-Za-z0-9_.-]*)(?:\((.*)\))?$")
_COMMAND_RULE_PREFIX = "command:"


@dataclass(frozen=True)
class AllowedTool:
    tool_name: str
    rule_content: str | None


@dataclass(frozen=True)
class Command:
    plugin: str
    plugin_id: str
    name: str
    description: str
    argument_hint: str
    allowed_tools: tuple[AllowedTool, ...]
    body: str
    source_path: str

    @property
    def key(self) -> str:
        return f"{self.plugin}:{self.name}"


@dataclass(frozen=True)
class ExpandedCommand:
    text: str
    metadata: dict[str, Any]


@dataclass(frozen=True)
class PreparedMessage:
    text: str
    content_parts: list[dict[str, Any]] | None
    extra_metadata: dict[str, Any] | None


def format_allowed_tool(tool: AllowedTool) -> str:
    if tool.rule_content is None:
        return tool.tool_name
    return f"{tool.tool_name}({tool.rule_content})"


def _split_tool_tokens(raw: str) -> list[str]:
    tokens: list[str] = []
    buf: list[str] = []
    depth = 0
    for char in raw:
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth < 0:
                raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, "allowed-tools 括号不匹配")
        if depth == 0 and (char == "," or char.isspace()):
            if buf:
                tokens.append("".join(buf))
                buf = []
        else:
            buf.append(char)
    if depth != 0:
        raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, "allowed-tools 括号不匹配")
    if buf:
        tokens.append("".join(buf))
    return tokens


def parse_allowed_tools(value: Any) -> tuple[AllowedTool, ...]:
    if value is None:
        return ()
    raw_tokens: list[str] = []
    if isinstance(value, str):
        raw_tokens = _split_tool_tokens(value)
    elif isinstance(value, list):
        for item in value:
            if not isinstance(item, str):
                raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, "allowed-tools 须为字符串")
            raw_tokens.extend(_split_tool_tokens(item))
    else:
        raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, "allowed-tools 形态非法")
    parsed: list[AllowedTool] = []
    for token in raw_tokens:
        match = _TOOL_SPEC_RE.fullmatch(token)
        if match is None:
            raise PluginManifestError(
                CAPABILITY_MANIFEST_INVALID, f"allowed-tools 项非法：{token[:64]!r}")
        content = match.group(2)
        if content is not None:
            content = content.strip()
            if not content:
                raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, "allowed-tools 规则为空")
        parsed.append(AllowedTool(match.group(1), content))
    return tuple(parsed)


def _safe_command_name(name: str) -> bool:
    if not name or name.startswith("/") or "\\" in name:
        return False
    parts = PurePosixPath(name).parts
    return bool(parts) and all(part not in ("", ".", "..") for part in parts)


def _read_markdown(path: Path, label: str) -> tuple[dict[str, Any], str]:
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise PluginManifestError(
            CAPABILITY_MANIFEST_INVALID, f"命令文件不可读：{label}") from exc
    if not text.startswith("---"):
        return {}, text.strip("\r\n")
    end = text.find("\n---", 3)
    if end < 0:
        raise PluginManifestError(
            CAPABILITY_MANIFEST_INVALID, f"命令 frontmatter 未闭合：{label}")
    try:
        loaded: Any = yaml.safe_load(text[3:end])
    except yaml.YAMLError as exc:
        raise PluginManifestError(
            CAPABILITY_MANIFEST_INVALID, f"命令 frontmatter 非法：{label}") from exc
    if loaded is None:
        front: dict[str, Any] = {}
    elif isinstance(loaded, dict):
        front = {str(key): value for key, value in loaded.items()}
    else:
        raise PluginManifestError(
            CAPABILITY_MANIFEST_INVALID, f"命令 frontmatter 须为对象：{label}")
    return front, text[end + 4:].strip("\r\n")


def parse_command(plugin_dir: Path, name: str, *, plugin_id: str | None = None) -> Command:
    """解析单个命令文件（name 为相对 com.uwork/commands 的路径去 .md）。"""
    if not _safe_command_name(name):
        raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, "命令名非法")
    manifest = parse_plugin_manifest(plugin_dir)
    path = plugin_dir / "com.uwork" / "commands" / f"{name}.md"
    if path.is_symlink() or not path.is_file():
        raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, f"命令不存在：{name}")
    front, body = _read_markdown(path, name)
    description = front.get("description", name)
    if not isinstance(description, str):
        raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, f"命令 description 非法：{name}")
    hint = front.get("argument-hint", front.get("argument_hint", ""))
    if not isinstance(hint, str):
        raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, f"命令 argument-hint 非法：{name}")
    if not body.strip():
        raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, f"命令正文为空：{name}")
    return Command(
        plugin=manifest.name,
        plugin_id=plugin_id or plugin_dir.name,
        name=name,
        description=description.strip() or name,
        argument_hint=hint.strip(),
        allowed_tools=parse_allowed_tools(front.get("allowed-tools")),
        body=body,
        source_path=f"com.uwork/commands/{name}.md",
    )


def plugin_commands(plugin_dir: Path, *, plugin_id: str | None = None) -> list[Command]:
    root = plugin_dir / "com.uwork" / "commands"
    if not root.is_dir():
        return []
    out: list[Command] = []
    for path in sorted(root.rglob("*.md")):
        if path.is_symlink() or not path.is_file():
            continue
        name = path.relative_to(root).as_posix()[:-3]
        try:
            out.append(parse_command(plugin_dir, name, plugin_id=plugin_id))
        except PluginManifestError as exc:
            logger.warning("plugin_command_skipped name=%s code=%s", name, exc.code)
    return out


def available_commands(
    assembly: AssemblyInput, *, allowed_plugins: set[str] | None = None
) -> list[Command]:
    out: list[Command] = []
    for plugin_id, directory in sorted(assembly.installed_dirs("plugin").items()):
        if allowed_plugins is not None and plugin_id not in allowed_plugins:
            continue
        if not assembly.state.is_enabled(plugin_id):
            continue
        for command in plugin_commands(directory, plugin_id=plugin_id):
            if not assembly.state.is_enabled(
                component_binding_id(plugin_id, command.source_path)
            ):
                continue
            out.append(command)
    return out


def list_command_catalog(
    assembly: AssemblyInput, *, allowed_plugins: set[str] | None = None
) -> list[dict[str, Any]]:
    """引用目录下发的命令清单（零正文，仅展示与权限元数据）。"""
    rows: list[dict[str, Any]] = []
    for command in available_commands(assembly, allowed_plugins=allowed_plugins):
        rows.append({
            "key": command.key,
            "plugin": command.plugin,
            "plugin_id": command.plugin_id,
            "name": command.name,
            "description": command.description,
            "argument_hint": command.argument_hint,
            "allowed_tools": [format_allowed_tool(t) for t in command.allowed_tools],
        })
    return rows


def expand_slash_command(text: str, commands: Sequence[Command]) -> ExpandedCommand | None:
    match = _SLASH_RE.match(text.strip())
    if match is None:
        return None
    plugin, name = match.group(1), match.group(2)
    args = (match.group(3) or "").strip()
    command = next((c for c in commands if c.plugin == plugin and c.name == name), None)
    if command is None:
        return None
    body = command.body
    if "$ARGUMENTS" in body:
        body = body.replace("$ARGUMENTS", args)
    elif args:
        body = f"{body}\n\n{args}"
    metadata = {
        "plugin_id": command.plugin_id,
        "plugin": command.plugin,
        "name": command.name,
        "source_path": command.source_path,
        "allowed_tools": [
            {"tool_name": t.tool_name, "rule_content": t.rule_content}
            for t in command.allowed_tools
        ],
    }
    return ExpandedCommand(body, {"command": metadata})


def _dump_part(part: Any) -> dict[str, Any] | None:
    if isinstance(part, dict):
        return dict(part)
    model_dump = getattr(part, "model_dump", None)
    if callable(model_dump):
        dumped = model_dump()
        if isinstance(dumped, dict):
            return {str(k): v for k, v in dumped.items()}
    return None


def _expanded_parts(
    parts: Sequence[Any] | None, expanded_text: str
) -> list[dict[str, Any]] | None:
    if parts is None:
        return None
    out: list[dict[str, Any]] = []
    replaced = False
    for raw in parts:
        part = _dump_part(raw)
        if part is None or part.get("type") != "text":
            if part is not None:
                out.append(part)
            continue
        if not replaced:
            out.append({"type": "text", "text": expanded_text})
            replaced = True
    if not replaced:
        out.insert(0, {"type": "text", "text": expanded_text})
    return out


def prepare_user_message(
    assembly: AssemblyInput | None,
    text: str,
    content_parts: Sequence[Any] | None,
    *,
    allowed_plugins: set[str] | None = None,
) -> PreparedMessage:
    """发送期命令展开：命中则替换正文与 content_parts 文本并附 metadata.command。"""
    original_parts = (
        [d for p in content_parts if (d := _dump_part(p)) is not None]
        if content_parts is not None else None
    )
    if assembly is None:
        return PreparedMessage(text, original_parts, None)
    expanded = expand_slash_command(
        text, available_commands(assembly, allowed_plugins=allowed_plugins))
    if expanded is None:
        return PreparedMessage(text, original_parts, None)
    return PreparedMessage(
        expanded.text,
        _expanded_parts(content_parts, expanded.text),
        expanded.metadata,
    )


def command_metadata_from_inputs(inputs: Any) -> dict[str, Any] | None:
    candidates = inputs if isinstance(inputs, list) else [inputs] if inputs is not None else []
    for item in candidates:
        metadata = getattr(item, "metadata", None)
        if isinstance(metadata, dict) and isinstance(metadata.get("command"), dict):
            return dict(metadata["command"])
    return None


def command_rules_of(metadata: dict[str, Any] | None) -> list[PermissionRule]:
    """命令 metadata → 官方 PermissionRule ALLOW（source=command:<plugin>:<name>）。"""
    if not isinstance(metadata, dict):
        return []
    plugin = metadata.get("plugin")
    name = metadata.get("name")
    if not isinstance(plugin, str) or not isinstance(name, str):
        return []
    source = f"{_COMMAND_RULE_PREFIX}{plugin}:{name}"
    rules: list[PermissionRule] = []
    for item in metadata.get("allowed_tools") or []:
        if not isinstance(item, dict):
            continue
        tool_name = item.get("tool_name")
        content = item.get("rule_content")
        if isinstance(tool_name, str) and tool_name:
            rules.append(PermissionRule(
                tool_name=tool_name,
                rule_content=content if isinstance(content, str) else None,
                behavior=PermissionBehavior.ALLOW,
                source=source,
            ))
    return rules


def is_command_rule_source(source: str) -> bool:
    return source.startswith(_COMMAND_RULE_PREFIX)
