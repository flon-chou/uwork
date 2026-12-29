"""导入解析投影与授权披露（§3.12/§3.20.5；staging 触 400 行上限拆出）。

只做声明字段投影：display_name 与 authorization 逐项要素（零制品正文）；同级凭证明文
安全扫描（§3.12.3）与自定义能力域错误类型一并在此，供 staging 与装配面复用。
"""

from __future__ import annotations

import json
import re
from pathlib import Path, PurePosixPath
from typing import cast

from uwork_kernel.installer.guard import CAPABILITY_MANIFEST_INVALID
from uwork_kernel.platform.errors import CodeMessageError

CAPABILITY_CUSTOM_INVALID = "CAPABILITY_CUSTOM_INVALID"
CAPABILITY_CUSTOM_SCAN_REJECTED = "CAPABILITY_CUSTOM_SCAN_REJECTED"

_SECRET_PATTERNS = (
    re.compile(rb"sk-[A-Za-z0-9]{16,}"),
    re.compile(rb"(?:api[_-]?key|secret|token|password)\s*[=:]\s*['\"]?[A-Za-z0-9/_+-]{16,}", re.I),
)


class CustomCapabilityError(CodeMessageError):
    """自定义能力域产品错误（code 为登记错误码）。"""


def scan_payload(data: bytes, label: str) -> None:
    """同级安全扫描（§3.12.3）：凭证明文模式拒（§3.10 红线前置）。"""
    for pattern in _SECRET_PATTERNS:
        if pattern.search(data):
            raise CustomCapabilityError(
                CAPABILITY_CUSTOM_SCAN_REJECTED,
                f"安全扫描拒：{label} 含疑似凭证明文（§3.10 红线前置）")


def display_name(archive: Path, kind: str, contents: dict[str, bytes]) -> str:
    raw = contents.get("capability.json")
    if raw is not None:
        try:
            manifest = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            manifest = None
        display = manifest.get("display_name") if isinstance(manifest, dict) else None
        if isinstance(display, str) and display.strip():
            return display.strip()[:100]
    if kind == "skill":
        name = skill_frontmatter(
            contents["SKILL.md"].decode("utf-8", "replace")).get("name")
        if name:
            return name[:100]
    if kind == "plugin" and "plugin.json" in contents:
        try:
            plugin = json.loads(contents["plugin.json"].decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            plugin = None
        if isinstance(plugin, dict):
            declared = plugin.get("displayName") or plugin.get("name")
            if isinstance(declared, str) and declared.strip():
                return declared.strip()[:100]
    return archive.stem[:100] or archive.name[:100]


def skill_frontmatter(text: str) -> dict[str, str]:
    """SKILL.md 简单 frontmatter（仅取 name/description 供授权披露）。"""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}
    fields: dict[str, str] = {}
    for line in lines[1:]:
        if line.strip() == "---":
            break
        key, sep, value = line.partition(":")
        if sep and key.strip() in ("name", "description"):
            fields[key.strip()] = value.strip().strip("\"'")
    return fields


def json_object(data: bytes, label: str) -> dict[str, object]:
    try:
        raw = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise CustomCapabilityError(
            CAPABILITY_MANIFEST_INVALID, f"{label} 不可解析：{exc}") from None
    if not isinstance(raw, dict):
        raise CustomCapabilityError(CAPABILITY_MANIFEST_INVALID, f"{label} 须为对象")
    return cast("dict[str, object]", raw)


def authorization(kind: str, contents: dict[str, bytes], entries: tuple[str, ...],
                  display: str) -> tuple[dict[str, object], ...]:
    """授权披露逐项要素（R7）：只投影声明字段，零制品正文。"""
    if kind == "skill":
        front = skill_frontmatter(contents["SKILL.md"].decode("utf-8", "replace"))
        return (
            {"label": "技能名称", "values": [front.get("name") or display]},
            {"label": "描述",
             "values": [front["description"]] if front.get("description") else []},
            {"label": "入口文件", "values": ["SKILL.md"]},
            {"label": "资源清单",
             "values": [n for n in entries if n not in ("SKILL.md", "capability.json")]},
        )
    if kind == "connector":
        return tuple(connector_items(
            json_object(contents["connector.json"], "connector.json")))
    payload = json_object(contents["plugin.json"], "plugin.json")
    items: list[dict[str, object]] = [
        {"label": "组件绑定", "values": plugin_bindings(contents, entries)},
    ]
    items.extend(mcp_authorization_items(contents))
    items.extend(setup_guide_items(payload))
    return tuple(items)


def mcp_authorization_items(contents: dict[str, bytes]) -> list[dict[str, object]]:
    """插件内嵌 mcp 连接器授权项：逐 server 复用 connector_items（零凭证值）。"""
    raw = contents.get("mcp.json")
    if raw is None:
        return []
    try:
        mcp = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return []
    servers = mcp.get("mcpServers") if isinstance(mcp, dict) else None
    if not isinstance(servers, dict):
        return []
    items: list[dict[str, object]] = []
    for name in sorted(servers):
        cfg = servers[name]
        if not isinstance(cfg, dict):
            continue
        payload: dict[str, object] = {
            "command": cfg.get("command"),
            "args": cfg.get("args"),
            "url": cfg.get("url"),
            "env_key_refs": _credential_names(cfg, "env", "env_key_refs"),
            "headers_key_refs": _credential_names(cfg, "headers", "headers_key_refs"),
        }
        for entry in connector_items(payload):
            items.append({
                "label": f"连接器 {name} · {entry['label']}",
                "values": entry["values"],
            })
    return items


def _credential_names(
    cfg: dict[str, object], raw_field: str, ref_field: str
) -> dict[str, str]:
    names: set[str] = set()
    for field in (raw_field, ref_field):
        value = cfg.get(field)
        if isinstance(value, dict):
            names.update(str(key) for key in value)
    return {name: "" for name in sorted(names)}


def setup_guide_items(payload: dict[str, object]) -> list[dict[str, object]]:
    """Qoder guided-setup 配置引导披露：server 名＋配置页 URL 与占位凭证键名，零值。"""
    extensions = payload.get("extensions")
    namespace = extensions.get("com.uwork") if isinstance(extensions, dict) else None
    guides = namespace.get("setup_guide") if isinstance(namespace, dict) else None
    if not isinstance(guides, dict) or not guides:
        return []
    guide_values: list[str] = []
    key_values: list[str] = []
    for name in sorted(guides):
        guide = guides[name]
        if not isinstance(guide, dict):
            continue
        url = guide.get("url")
        if isinstance(url, str) and url:
            guide_values.append(f"{name}：{url}")
        keys = guide.get("credential_keys")
        if isinstance(keys, list):
            for item in keys:
                if isinstance(item, dict) and isinstance(item.get("key"), str) and item["key"]:
                    key_values.append(f"{name}:{item['key']}")
    items: list[dict[str, object]] = []
    if guide_values:
        items.append({"label": "配置引导", "values": guide_values})
    if key_values:
        items.append({"label": "配置凭证键", "values": key_values})
    return items


def connector_items(payload: dict[str, object]) -> list[dict[str, object]]:
    """连接器授权项：命令/参数/URL/凭证键逐项（凭证只披露键名）。"""
    items: list[dict[str, object]] = []
    command = payload.get("command")
    if isinstance(command, str) and command.strip():
        items.append({"label": "命令", "values": [command]})
    args = payload.get("args")
    if isinstance(args, list) and args:
        items.append({"label": "参数", "values": [str(arg) for arg in args]})
    url = payload.get("url")
    if isinstance(url, str) and url.strip():
        items.append({"label": "URL", "values": [url]})
    key_names: list[str] = []
    for field in ("env_key_refs", "headers_key_refs"):
        refs = payload.get(field)
        if isinstance(refs, dict):
            key_names.extend(str(key) for key in refs)
    key_ref = payload.get("key_ref")
    if isinstance(key_ref, str) and key_ref.strip():
        key_names.append(key_ref)
    if key_names:
        items.append({"label": "凭证键", "values": sorted(set(key_names))})
    return items


def plugin_bindings(contents: dict[str, bytes], entries: tuple[str, ...]) -> list[str]:
    """标准容器组件绑定披露（skills/＋mcp.json＋com.uwork 命令/子代理/CLI＋hooks；零正文）。"""
    bindings: list[str] = []
    for name in entries:
        parts = PurePosixPath(name).parts
        if len(parts) == 3 and parts[0] == "skills" and parts[2] == "SKILL.md":
            bindings.append(f"skill:{parts[1]}")
        elif (
            len(parts) >= 3
            and parts[0] == "com.uwork"
            and parts[1] in ("commands", "agents")
            and parts[-1].endswith(".md")
        ):
            kind = "command" if parts[1] == "commands" else "agent"
            rel = PurePosixPath(*parts[2:]).as_posix()[:-3]
            bindings.append(f"{kind}:{rel}")
        elif name == "com.uwork/cli/cli.json":
            bindings.append("cli")
    if "hooks.json" in contents:
        bindings.append("hooks")
    raw = contents.get("mcp.json")
    if raw is not None:
        try:
            mcp = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            mcp = None
        servers = mcp.get("mcpServers") if isinstance(mcp, dict) else None
        if isinstance(servers, dict):
            bindings.extend(f"connector:{name}" for name in sorted(servers))
    return bindings
