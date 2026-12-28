"""tool_profile 操作语义投影（Agent Plugins 1.1.0 §7.3.6/§7.3.7；§3.20.8）。

按工具 defined operation 与官方 is_read_only/check_read_only 判定，禁止仅凭
工具名或同名字段判定；五投影 mcp/shell/file.read/file.modify/web.fetch
（web.search 无原生工具不映射）。
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any

from agentscope.tool import Bash, Edit, PowerShell, Read, Write

from uwork_kernel.web_fetch.tool import WebFetchTool


@dataclass(frozen=True)
class ToolProfile:
    name: str
    input: dict[str, Any]
    result: dict[str, Any] | None = None

    def to_payload(self) -> dict[str, Any]:
        payload: dict[str, Any] = {"name": self.name, "input": self.input}
        if self.result is not None:
            payload["result"] = self.result
        return payload


def project_tool_profile(tool: Any, tool_input: Any) -> ToolProfile | None:
    """按操作语义投影单次调用的便携画像；不匹配任何定义语义返回 None。"""
    if not isinstance(tool_input, dict):
        return None
    if bool(getattr(tool, "is_mcp", False)):
        return ToolProfile(
            "mcp",
            {"name": _mcp_tool_name(tool), "arguments": dict(tool_input)},
        )
    if isinstance(tool, (Bash, PowerShell)):
        command = tool_input.get("command")
        if not isinstance(command, str) or not command:
            return None
        return ToolProfile("shell", {"command": command})
    if isinstance(tool, Read) and bool(getattr(tool, "is_read_only", True)):
        path = _absolute_path(tool_input.get("file_path"))
        if path is None:
            return None
        return ToolProfile("file.read", {"path": path})
    if isinstance(tool, (Write, Edit)):
        path = _absolute_path(tool_input.get("file_path"))
        if path is None:
            return None
        kind = "write" if isinstance(tool, Write) else "edit"
        return ToolProfile("file.modify", {"operations": [{"kind": kind, "path": path}]})
    if isinstance(tool, WebFetchTool):
        url = tool_input.get("url")
        if not isinstance(url, str) or not url.startswith(("http://", "https://")):
            return None
        return ToolProfile("web.fetch", {"url": url})
    return None


def project_tool_result(profile: ToolProfile, response: Any) -> ToolProfile | None:
    """按画像投影 ToolResponse 结果；结果结构不可得时整份省略（None）。"""
    raw_state = getattr(response, "state", None)
    state_value = str(getattr(raw_state, "value", raw_state) or "").lower()
    text = _response_text(response)
    raw_metadata = getattr(response, "metadata", None)
    metadata = raw_metadata if isinstance(raw_metadata, dict) else {}
    if profile.name == "file.modify":
        if state_value == "success":
            return ToolProfile(profile.name, profile.input, {})
        if state_value == "error":
            return ToolProfile(profile.name, profile.input, {"error": text or "修改失败"})
        return None
    if profile.name == "file.read":
        if state_value == "error":
            return ToolProfile(profile.name, profile.input, {"error": text or "读取失败"})
        if state_value != "success":
            return None
        return ToolProfile(profile.name, profile.input, {"content": _content_items(response)})
    if profile.name == "mcp":
        if state_value not in ("success", "error"):
            return None
        return ToolProfile(
            profile.name,
            profile.input,
            {"content": _content_items(response), "isError": state_value == "error"},
        )
    if profile.name == "shell":
        exit_code = metadata.get("exit_code")
        if not isinstance(exit_code, int) or isinstance(exit_code, bool):
            return None
        return ToolProfile(
            profile.name, profile.input, {"output": text, "exit_code": exit_code}
        )
    if profile.name == "web.fetch":
        status = metadata.get("status_code")
        if (
            not isinstance(status, int)
            or isinstance(status, bool)
            or not 100 <= status <= 599
        ):
            return None
        return ToolProfile(
            profile.name,
            profile.input,
            {"status_code": status, "content": [{"type": "text", "text": text}]},
        )
    return None


async def is_read_only_invocation(tool: Any, tool_input: dict[str, Any]) -> bool:
    """官方动态只读判定（Bash check_read_only 等）；缺省回落 is_read_only 属性。"""
    checker = getattr(tool, "check_read_only", None)
    if callable(checker):
        return bool(await checker(tool_input))
    return bool(getattr(tool, "is_read_only", False))


def _absolute_path(value: Any) -> str | None:
    if isinstance(value, str) and value and os.path.isabs(value):
        return value
    return None


def _mcp_tool_name(tool: Any) -> str:
    name = str(getattr(tool, "name", ""))
    mcp_name = getattr(tool, "mcp_name", None)
    if isinstance(mcp_name, str) and mcp_name:
        prefix = f"mcp__{mcp_name}__"
        if name.startswith(prefix) and len(name) > len(prefix):
            return name[len(prefix):]
    if name.startswith("mcp__"):
        parts = name.split("__", 2)
        if len(parts) == 3 and parts[2]:
            return parts[2]
    return name


def _response_text(response: Any) -> str:
    content = getattr(response, "content", None)
    if not isinstance(content, list):
        return ""
    parts: list[str] = []
    for block in content:
        text = getattr(block, "text", None)
        if isinstance(text, str):
            parts.append(text)
    return "\n".join(parts)


def _content_items(response: Any) -> list[dict[str, Any]]:
    content = getattr(response, "content", None)
    if not isinstance(content, list):
        return []
    items: list[dict[str, Any]] = []
    for block in content:
        text = getattr(block, "text", None)
        if isinstance(text, str):
            items.append({"type": "text", "text": text})
            continue
        source = getattr(block, "source", None)
        source_type = str(getattr(source, "type", "") or "")
        if source_type == "base64":
            media_type = str(getattr(source, "media_type", "") or "application/octet-stream")
            data = str(getattr(source, "data", "") or "")
            items.append({"type": "binary", "media_type": media_type, "data": data})
    return items
