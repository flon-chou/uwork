"""Agent Plugins 1.1.0 标准容器解析（§3.20.1 标准容器格式）。

capability.json 为治理权威（版本优先）；plugin.json 为标准纯净闭包；技能/连接器组件
按固定位发现并确定性铸造短 ID；未知顶层字段报告忽略（非致命），其余 schema 违例
致命拒。组件不执行代码。
"""

from __future__ import annotations

import base64
import hashlib
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml

from uwork_kernel.installer.guard import satisfies_range
from uwork_kernel.platform.errors import CodeMessageError

CAPABILITY_MANIFEST_INVALID = "CAPABILITY_MANIFEST_INVALID"
PLUGIN_SCHEMA_1_1_0 = "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json"
MCP_SCHEMA_1_1_0 = "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json"
EXTENSION_NAMESPACE = "com.uwork"
_NAME_RE = re.compile(r"^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$")
_EXT_KEY_RE = re.compile(r"^(skill|connector):(.+)$")
_STRING_FIELDS = (
    "displayName", "version", "description", "homepage", "repository",
    "license", "privacyPolicyUrl", "termsOfServiceUrl",
)
_MCP_TRANSPORTS = frozenset({"stdio", "streamable-http", "sse"})
_SHORT_ID_PREFIX = "uwork:plugin-component:"


class PluginManifestError(CodeMessageError):
    """标准容器清单产品错误（码 CAPABILITY_MANIFEST_INVALID）。"""


@dataclass(frozen=True)
class SkillComponent:
    name: str
    directory: Path


@dataclass(frozen=True)
class McpComponent:
    name: str
    transport: str
    config: dict[str, Any]


@dataclass(frozen=True)
class ComponentDecl:
    kind: str  # skill | connector
    name: str
    version: str
    path: str  # 相对插件根
    compat_range: str


@dataclass(frozen=True)
class PluginManifest:
    name: str
    version: str
    display_name: str
    skills: tuple[SkillComponent, ...] = ()
    mcp_servers: tuple[McpComponent, ...] = ()
    extensions: dict[str, Any] = field(default_factory=dict)


def component_capability_id(kind: str, name: str) -> str:
    """确定性组件短 ID（§3.20.1）：同名同类型跨插件稳定映射，装配/对账可重算。"""
    digest = hashlib.sha256(f"{_SHORT_ID_PREFIX}{kind}:{name}".encode()).digest()
    return base64.b32encode(digest).decode("ascii").rstrip("=").lower()[:12]


def _valid_name(name: Any) -> bool:
    return (
        isinstance(name, str) and 1 <= len(name) <= 64
        and _NAME_RE.match(name) is not None
        and "--" not in name and ".." not in name
    )


def _load_json(path: Path) -> dict[str, Any]:
    try:
        raw: Any = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise PluginManifestError(
            CAPABILITY_MANIFEST_INVALID, f"清单不可解析：{path.name}"
        ) from exc
    if not isinstance(raw, dict):
        raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, "清单须为对象")
    return raw


def parse_plugin_manifest(payload: Path) -> PluginManifest:
    manifest_path = payload / "plugin.json"
    if not manifest_path.is_file():
        raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, "插件缺 plugin.json")
    raw = _load_json(manifest_path)
    if raw.get("$schema") != PLUGIN_SCHEMA_1_1_0:
        raise PluginManifestError(
            CAPABILITY_MANIFEST_INVALID, "plugin.json $schema 须为 1.1.0 规范标识"
        )
    if not _valid_name(raw.get("name")):
        raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, "plugin.json name 非法")
    author = raw.get("author")
    if author is not None and not isinstance(author, dict):
        raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, "author 须为对象")
    for key in _STRING_FIELDS:
        value = raw.get(key)
        if value is not None and not isinstance(value, str):
            raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, f"{key} 须为字符串")
    keywords = raw.get("keywords")
    if keywords is not None and (
        not isinstance(keywords, list) or any(not isinstance(k, str) for k in keywords)
    ):
        raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, "keywords 须为字符串数组")
    extensions = raw.get("extensions") or {}
    if not isinstance(extensions, dict):
        raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, "extensions 须为对象")
    namespace = extensions.get(EXTENSION_NAMESPACE)
    if namespace is not None and not isinstance(namespace, dict):
        raise PluginManifestError(
            CAPABILITY_MANIFEST_INVALID, "extensions.com.uwork 须为对象"
        )
    skills = _discover_skills(payload)
    mcp_servers = _discover_mcp(payload)
    version = str(raw.get("version") or "0.0.0")
    display = str(raw.get("displayName") or raw["name"])
    return PluginManifest(
        str(raw["name"]), version, display, skills, mcp_servers, extensions
    )


def discover_components(payload: Path) -> list[ComponentDecl]:
    """安装器共享提取用：技能/连接器组件声明（治理版本优先；compat_range 默认精确 pin）。"""
    manifest = parse_plugin_manifest(payload)
    version = _governance_version(payload, manifest.version)
    overrides = _component_compat_overrides(manifest.extensions, version)
    decls: list[ComponentDecl] = []
    for skill in manifest.skills:
        decls.append(ComponentDecl(
            "skill", skill.name, version, f"skills/{skill.name}",
            _compat_range(overrides, "skill", skill.name, version),
        ))
    for server in manifest.mcp_servers:
        decls.append(ComponentDecl(
            "connector", server.name, version, "mcp.json",
            _compat_range(overrides, "connector", server.name, version),
        ))
    return decls


def _governance_version(payload: Path, fallback: str) -> str:
    """capability.json 为治理权威（precedence 优先于 plugin.json.version）。"""
    path = payload / "capability.json"
    if not path.is_file():
        return fallback
    try:
        raw: Any = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return fallback
    if not isinstance(raw, dict) or raw.get("kind") != "plugin":
        return fallback
    version = raw.get("version")
    return version if isinstance(version, str) and version else fallback


def _component_compat_overrides(
    extensions: dict[str, Any], version: str
) -> dict[str, str]:
    """extensions.com.uwork.component_compat：`"kind:name" → 区间` 声明（可选）。"""
    namespace = extensions.get(EXTENSION_NAMESPACE)
    if not isinstance(namespace, dict):
        return {}
    raw = namespace.get("component_compat")
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise PluginManifestError(
            CAPABILITY_MANIFEST_INVALID, "component_compat 须为对象映射"
        )
    out: dict[str, str] = {}
    for key, value in raw.items():
        if not isinstance(key, str) or not _EXT_KEY_RE.match(key) or not isinstance(value, str):
            raise PluginManifestError(
                CAPABILITY_MANIFEST_INVALID, f"component_compat 项非法：{key!r}"
            )
        try:
            satisfies_range(version, value)
        except ValueError as exc:
            raise PluginManifestError(
                CAPABILITY_MANIFEST_INVALID, f"component_compat 区间非法：{key!r}"
            ) from exc
        out[key] = value
    return out


def _compat_range(
    overrides: dict[str, str], kind: str, name: str, version: str
) -> str:
    return overrides.get(f"{kind}:{name}", version)


def _discover_skills(payload: Path) -> tuple[SkillComponent, ...]:
    skills_dir = payload / "skills"
    if not skills_dir.exists():
        return ()
    if not skills_dir.is_dir():
        raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, "skills 须为目录")
    out: list[SkillComponent] = []
    for child in sorted(skills_dir.iterdir()):
        skill_md = child / "SKILL.md"
        if not child.is_dir() or not skill_md.is_file():
            continue
        front = _skill_frontmatter(skill_md)
        if front.get("name") != child.name:
            raise PluginManifestError(
                CAPABILITY_MANIFEST_INVALID, f"技能 name 须与目录同名：{child.name}"
            )
        description = front.get("description")
        if not isinstance(description, str) or not description.strip():
            raise PluginManifestError(
                CAPABILITY_MANIFEST_INVALID, f"技能缺 description：{child.name}"
            )
        out.append(SkillComponent(child.name, child))
    return tuple(out)


def _skill_frontmatter(skill_md: Path) -> dict[str, Any]:
    try:
        text = skill_md.read_text(encoding="utf-8")[:8192]
    except (OSError, UnicodeDecodeError) as exc:
        raise PluginManifestError(
            CAPABILITY_MANIFEST_INVALID, f"SKILL.md 不可读：{skill_md.parent.name}"
        ) from exc
    if not text.startswith("---"):
        raise PluginManifestError(
            CAPABILITY_MANIFEST_INVALID, f"SKILL.md 缺 frontmatter：{skill_md.parent.name}"
        )
    end = text.find("\n---", 3)
    if end < 0:
        raise PluginManifestError(
            CAPABILITY_MANIFEST_INVALID, f"SKILL.md frontmatter 未闭合：{skill_md.parent.name}"
        )
    try:
        loaded: Any = yaml.safe_load(text[3:end])
    except yaml.YAMLError as exc:
        raise PluginManifestError(
            CAPABILITY_MANIFEST_INVALID, f"SKILL.md frontmatter 非法：{skill_md.parent.name}"
        ) from exc
    if loaded is None:
        return {}
    if not isinstance(loaded, dict):
        raise PluginManifestError(
            CAPABILITY_MANIFEST_INVALID, f"SKILL.md frontmatter 须为对象：{skill_md.parent.name}"
        )
    return {str(k): v for k, v in loaded.items()}


def _discover_mcp(payload: Path) -> tuple[McpComponent, ...]:
    mcp_path = payload / "mcp.json"
    if not mcp_path.exists():
        return ()
    if not mcp_path.is_file():
        raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, "mcp.json 须为文件")
    raw = _load_json(mcp_path)
    if raw.get("$schema") != MCP_SCHEMA_1_1_0:
        raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, "mcp.json $schema 须为 1.1.0")
    servers = raw.get("mcpServers")
    if not isinstance(servers, dict):
        raise PluginManifestError(CAPABILITY_MANIFEST_INVALID, "mcp.json 缺 mcpServers 对象")
    out: list[McpComponent] = []
    for name, cfg in servers.items():
        if not isinstance(name, str) or not name or not isinstance(cfg, dict):
            raise PluginManifestError(
                CAPABILITY_MANIFEST_INVALID, f"MCP server 配置非法：{name!r}"
            )
        transport = cfg.get("type")
        if transport not in _MCP_TRANSPORTS:
            raise PluginManifestError(
                CAPABILITY_MANIFEST_INVALID, f"MCP server {name} type 非法"
            )
        if transport == "stdio":
            command = cfg.get("command")
            if not isinstance(command, str) or not command.strip():
                raise PluginManifestError(
                    CAPABILITY_MANIFEST_INVALID, f"MCP server {name} 缺 command"
                )
        else:
            url = cfg.get("url")
            if not isinstance(url, str) or not url.startswith(("http://", "https://")):
                raise PluginManifestError(
                    CAPABILITY_MANIFEST_INVALID, f"MCP server {name} url 非法"
                )
        out.append(McpComponent(name, str(transport), dict(cfg)))
    return tuple(out)
