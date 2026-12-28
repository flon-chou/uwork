"""插件表单/资源装配为标准容器（§3.20.1；staging 触 400 行上限拆出）。

表单组合插件不再产出旧式 plugin.json（skills[]/connectors[]）；统一生成 Agent Plugins
1.1.0 标准容器：plugin.json 闭包＋skills/<name>/SKILL.md＋mcp.json（由 components 转换）；
extensions.com.uwork.component_compat 透传组件兼容区间声明（可选）。
"""

from __future__ import annotations

import json
from pathlib import PurePosixPath
from typing import Any

from uwork_kernel.capability.connector_normalize import (
    AUTH_TYPES,
    HTTP_TRANSPORTS,
    effective_transport,
    placeholder_headers,
    resolve_auth_type,
)
from uwork_kernel.capability.plugin_manifest import (
    EXTENSION_NAMESPACE,
    MCP_SCHEMA_1_1_0,
    PLUGIN_SCHEMA_1_1_0,
)
from uwork_kernel.platform.errors import CodeMessageError

CAPABILITY_CUSTOM_INVALID = "CAPABILITY_CUSTOM_INVALID"


class PluginFormError(CodeMessageError):
    """插件表单装配产品错误（码 CAPABILITY_CUSTOM_INVALID）。"""


def build_plugin_form_files(
    payload: dict[str, object], *, display: str, cid: str, version: str
) -> dict[str, bytes]:
    """components/resources → 标准容器文件映射（capability.json 由调用方补齐）。"""
    components = payload.get("components")
    if not isinstance(components, list):
        raise PluginFormError(CAPABILITY_CUSTOM_INVALID, "插件组合缺 components 数组")
    files: dict[str, bytes] = {}
    servers: dict[str, dict[str, object]] = {}
    compat: dict[str, str] = {}
    for index, comp in enumerate(components):
        if not isinstance(comp, dict):
            raise PluginFormError(CAPABILITY_CUSTOM_INVALID, "组件项须为对象")
        kind = comp.get("kind", "skill")
        if kind not in ("skill", "connector"):
            raise PluginFormError(
                CAPABILITY_CUSTOM_INVALID, f"不支持的插件组件类型：{kind!r}")
        raw_files = comp.get("files")
        comp_files = raw_files if isinstance(raw_files, dict) else {}
        if kind == "skill":
            name = _stage_skill(comp, comp_files, files)
            _record_compat(compat, comp, f"skill:{name}")
        else:
            name = _stage_connector(comp, comp_files, servers, index)
            _record_compat(compat, comp, f"connector:{name}")
    plugin: dict[str, object] = {
        "$schema": PLUGIN_SCHEMA_1_1_0,
        "name": f"plugin-{cid}",
        "displayName": display,
        "version": version,
    }
    if compat:
        plugin["extensions"] = {EXTENSION_NAMESPACE: {"component_compat": compat}}
    files["plugin.json"] = json.dumps(plugin, ensure_ascii=False).encode()
    if servers:
        files["mcp.json"] = json.dumps(
            {"$schema": MCP_SCHEMA_1_1_0, "mcpServers": servers}, ensure_ascii=False
        ).encode()
    return files


def _stage_skill(comp: dict[str, object], comp_files: dict[object, object],
                 files: dict[str, bytes]) -> str:
    raw = comp_files.get("SKILL.md")
    if isinstance(raw, bytes):
        text = raw.decode("utf-8", errors="replace")
    elif isinstance(raw, str):
        text = raw
    else:
        raise PluginFormError(CAPABILITY_CUSTOM_INVALID, "插件技能组件缺 SKILL.md")
    front = _frontmatter(text)
    name = front.get("name")
    if not isinstance(name, str) or not _safe_component_name(name):
        raise PluginFormError(
            CAPABILITY_CUSTOM_INVALID, "插件技能组件 SKILL.md 须声明合法 name")
    if not front.get("description"):
        raise PluginFormError(
            CAPABILITY_CUSTOM_INVALID, "插件技能组件 SKILL.md 须声明 description")
    files[f"skills/{name}/SKILL.md"] = text.encode()
    for fname, content in comp_files.items():
        if not isinstance(fname, str) or fname == "SKILL.md" or fname == "capability.json":
            continue
        rel = _safe_rel(fname)
        data = content if isinstance(content, bytes) else str(content).encode()
        files[f"skills/{name}/{rel}"] = data
    return name


def _stage_connector(comp: dict[str, object], comp_files: dict[object, object],
                     servers: dict[str, dict[str, object]], index: int) -> str:
    raw = comp_files.get("connector.json")
    if isinstance(raw, bytes):
        raw_text = raw.decode("utf-8", errors="replace")
    elif isinstance(raw, str):
        raw_text = raw
    else:
        raise PluginFormError(CAPABILITY_CUSTOM_INVALID, "插件连接器组件缺 connector.json")
    try:
        manifest: Any = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        raise PluginFormError(
            CAPABILITY_CUSTOM_INVALID, "插件连接器组件 connector.json 不可解析") from exc
    if not isinstance(manifest, dict):
        raise PluginFormError(CAPABILITY_CUSTOM_INVALID, "connector.json 须为对象")
    name = manifest.get("name") or comp.get("name") or f"connector-{index}"
    if not isinstance(name, str) or not name.strip() or name in servers:
        raise PluginFormError(CAPABILITY_CUSTOM_INVALID, f"插件连接器组件名非法：{name!r}")
    mcp_type = manifest.get("mcp_type")
    auth_raw = manifest.get("auth_type")
    if auth_raw is not None and auth_raw not in AUTH_TYPES:
        raise PluginFormError(
            CAPABILITY_CUSTOM_INVALID, f"连接器组件 auth_type 非法：{auth_raw!r}")
    server: dict[str, object] = {}
    if mcp_type == "stdio":
        command = manifest.get("command")
        if not isinstance(command, str) or not command.strip():
            raise PluginFormError(CAPABILITY_CUSTOM_INVALID, "连接器组件缺 command")
        server.update(type="stdio", command=command)
        args = manifest.get("args")
        if isinstance(args, list):
            server["args"] = [str(arg) for arg in args]
        if isinstance(manifest.get("cwd"), str):
            server["cwd"] = manifest["cwd"]
    elif mcp_type == "http":
        url = manifest.get("url")
        if not isinstance(url, str) or not url.startswith(("http://", "https://")):
            raise PluginFormError(CAPABILITY_CUSTOM_INVALID, "连接器组件 url 非法")
        transport = manifest.get("transport")
        server.update(
            type=(transport if transport in HTTP_TRANSPORTS
                  else effective_transport("http", url)),
            url=url,
        )
        if isinstance(manifest.get("timeout"), (int, float)):
            server["timeout"] = float(manifest["timeout"])
    else:
        raise PluginFormError(CAPABILITY_CUSTOM_INVALID, "连接器组件 mcp_type 须为 stdio/http")
    auth_type = resolve_auth_type(auth_raw, manifest.get("headers_key_refs"))
    for field_name, target in (("env_key_refs", "env"), ("headers_key_refs", "headers")):
        refs = manifest.get(field_name)
        if isinstance(refs, dict) and refs:
            # 标准 mcp.json env/headers 值不复制（§3.10 零明文）；headers 仅保留方案前缀
            server[target] = (
                placeholder_headers(refs, auth_type=auth_type)
                if target == "headers" else {str(key): "" for key in refs})
    servers[name] = server
    return name


def _record_compat(compat: dict[str, str], comp: dict[str, object], key: str) -> None:
    value = comp.get("compat_range")
    if isinstance(value, str) and value.strip():
        compat[key] = value.strip()


def _frontmatter(text: str) -> dict[str, object]:
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}
    fields: dict[str, object] = {}
    for line in lines[1:]:
        if line.strip() == "---":
            break
        key, sep, value = line.partition(":")
        if sep and key.strip() in ("name", "description"):
            fields[key.strip()] = value.strip().strip("\"'")
    return fields


def _safe_component_name(name: str) -> bool:
    return (
        bool(name) and len(name) <= 64
        and name not in (".", "..") and "/" not in name and "\\" not in name
        and ".." not in name
    )


def _safe_rel(name: str) -> str:
    parts = PurePosixPath(name).parts
    if not parts or ".." in parts or name.startswith("/") or "\\" in name:
        raise PluginFormError(CAPABILITY_CUSTOM_INVALID, f"组件文件路径非法：{name!r}")
    return PurePosixPath(*parts).as_posix()
