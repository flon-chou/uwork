"""第三方插件方言识别与归一化（§3.20.5；C1 解析单源在内核 staging 层）。

方言闭集：standard / claude-code / qoder / workdeck。识别按入口位置与 $schema 判定；
归一化始终产出 Agent Plugins 1.1.0 标准容器（plugin.json 闭包＋skills/＋mcp.json
＋com.uwork/commands|agents），产物必须通过 plugin_manifest.parse_plugin_manifest。
不支持组件（hooks/bin/CLI/不支持目录）不进入产物并逐项记入 skipped；env/headers
仅保留键名、值置空（提取器按键名生成 key_ref，§3.10 零明文）。
"""

from __future__ import annotations

import json
import re
import shutil
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Any
from urllib.parse import urlsplit

from uwork_kernel.capability.plugin_manifest import (
    EXTENSION_NAMESPACE,
    MCP_SCHEMA_1_1_0,
    PLUGIN_SCHEMA_1_1_0,
    PluginManifest,
    parse_plugin_manifest,
)
from uwork_kernel.platform.errors import CodeMessageError

CAPABILITY_DIALECT_INVALID = "CAPABILITY_DIALECT_INVALID"
_PLUGIN_SCHEMA_1_0_0 = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"
_NAME_RE = re.compile(r"^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$")
_UNSUPPORTED_DIRS = ("output-styles", "workflows", "lsp", "themes", "monitors")


class DialectError(CodeMessageError):
    """方言识别/归一化产品错误（码 CAPABILITY_DIALECT_INVALID）。"""


@dataclass(frozen=True)
class NormalizeResult:
    dialect: str
    skipped: tuple[str, ...]
    components: tuple[str, ...]


def detect_dialect(payload: Path) -> str:
    """按入口位置与 $schema 判方言；无插件清单入口或非标准 schema 返回 unknown。"""
    if (payload / ".qoder-plugin" / "plugin.json").is_file():
        return "qoder"
    if (payload / ".claude-plugin" / "plugin.json").is_file():
        return "claude-code"
    root_manifest = payload / "plugin.json"
    if not root_manifest.is_file():
        return "unknown"
    try:
        loaded: Any = json.loads(root_manifest.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        # 根 plugin.json 损坏交由标准解析报 CAPABILITY_MANIFEST_INVALID（非方言问题）
        return "standard"
    return classify_manifest(loaded)


def classify_manifest(raw: object) -> str:
    """根 plugin.json 内容判方言（standard/workdeck/unknown；zip 免解包预判同源）。"""
    if not isinstance(raw, dict):
        return "standard"
    if raw.get("$schema") == PLUGIN_SCHEMA_1_1_0:
        return "standard"
    extensions = raw.get("extensions")
    workdeck = extensions.get("io.workdeck") if isinstance(extensions, dict) else None
    if raw.get("$schema") == _PLUGIN_SCHEMA_1_0_0 and isinstance(workdeck, dict):
        return "workdeck"
    return "unknown"


def detect_archive_dialect(
    entries: tuple[str, ...], read_bytes: Callable[[str], bytes]
) -> str:
    """zip 免解包/目录清单判方言：入口位置优先，根清单按内容判（与 detect_dialect 同源）。"""
    entry_set = set(entries)
    if ".qoder-plugin/plugin.json" in entry_set:
        return "qoder"
    if ".claude-plugin/plugin.json" in entry_set:
        return "claude-code"
    if "plugin.json" not in entry_set:
        return "unknown"
    try:
        loaded: Any = json.loads(read_bytes("plugin.json").decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return "standard"
    return classify_manifest(loaded)


def normalize_to_standard(payload: Path, target: Path) -> NormalizeResult:
    """方言→标准容器（写 target）；产物过 parse_plugin_manifest 校验。"""
    dialect = detect_dialect(payload)
    if dialect == "unknown":
        raise DialectError(CAPABILITY_DIALECT_INVALID, "无法识别的插件方言")
    if dialect == "standard":
        return _copy_standard(payload, target)
    raw = _read_manifest(_manifest_path(payload, dialect), "plugin.json")
    target.mkdir(parents=True, exist_ok=True)
    skipped: set[str] = set()
    com_uwork: dict[str, Any] = {"source": {"dialect": dialect}}
    _copy_skills(payload, target)
    commands = _copy_md_tree(payload / "commands", target / "com.uwork" / "commands")
    agents = _copy_md_tree(payload / "agents", target / "com.uwork" / "agents")
    if commands:
        com_uwork["commands"] = commands
    if agents:
        com_uwork["agents"] = agents
    _normalize_mcp(payload, target, dialect)
    _collect_skipped(payload, dialect, skipped)
    plugin = _build_manifest(raw, dialect, com_uwork)
    (target / "plugin.json").write_text(
        json.dumps(plugin, ensure_ascii=False, indent=1), encoding="utf-8"
    )
    manifest = parse_plugin_manifest(target)
    return NormalizeResult(
        dialect, tuple(sorted(skipped)), _labels(manifest, commands, agents)
    )


def _copy_standard(payload: Path, target: Path) -> NormalizeResult:
    target.mkdir(parents=True, exist_ok=True)
    shutil.copytree(
        payload, target, dirs_exist_ok=True,
        ignore=shutil.ignore_patterns("capability.json", "uwork-install.json"),
    )
    manifest = parse_plugin_manifest(target)
    com = manifest.extensions.get(EXTENSION_NAMESPACE)
    declared = com if isinstance(com, dict) else {}
    commands = _str_list(declared.get("commands"))
    agents = _str_list(declared.get("agents"))
    return NormalizeResult("standard", (), _labels(manifest, commands, agents))


def _manifest_path(payload: Path, dialect: str) -> Path:
    if dialect == "claude-code":
        return payload / ".claude-plugin" / "plugin.json"
    if dialect == "qoder":
        return payload / ".qoder-plugin" / "plugin.json"
    return payload / "plugin.json"


def _read_manifest(path: Path, label: str) -> dict[str, Any]:
    try:
        loaded: Any = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise DialectError(
            CAPABILITY_DIALECT_INVALID, f"方言清单不可解析：{label}"
        ) from exc
    if not isinstance(loaded, dict):
        raise DialectError(CAPABILITY_DIALECT_INVALID, f"方言清单须为对象：{label}")
    return loaded


def _copy_skills(payload: Path, target: Path) -> None:
    src = payload / "skills"
    if not src.exists():
        return
    if not src.is_dir():
        raise DialectError(CAPABILITY_DIALECT_INVALID, "skills 须为目录")
    for path in sorted(src.rglob("*")):
        if path.is_symlink():
            raise DialectError(
                CAPABILITY_DIALECT_INVALID, f"技能目录含符号链接：{path.name}"
            )
        if not path.is_file():
            continue
        rel = path.relative_to(src)
        if len(rel.parts) == 2 and rel.parts[1] in ("capability.json", "uwork-install.json"):
            continue
        out = target / "skills" / rel
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(path.read_bytes())


def _copy_md_tree(src: Path, dst: Path) -> list[str]:
    """commands/agents 的 Markdown 文件→com.uwork/<kind>/<relpath>；返回去扩展名名清单。"""
    if not src.is_dir():
        return []
    names: list[str] = []
    for path in sorted(src.rglob("*.md")):
        if path.is_symlink() or not path.is_file():
            continue
        rel = path.relative_to(src).as_posix()
        out = dst.joinpath(*PurePosixPath(rel).parts)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(path.read_bytes())
        names.append(rel[:-3])
    return sorted(names)


def _normalize_mcp(payload: Path, target: Path, dialect: str) -> None:
    src = payload / "mcp.json" if dialect == "workdeck" else payload / ".mcp.json"
    if not src.is_file():
        return
    raw = _read_manifest(src, src.name)
    servers = raw.get("mcpServers")
    if not isinstance(servers, dict):
        raise DialectError(CAPABILITY_DIALECT_INVALID, "MCP 配置缺 mcpServers 对象")
    out: dict[str, Any] = {}
    for name, cfg in servers.items():
        if (
            not isinstance(name, str) or not name.strip() or len(name) > 128
            or not isinstance(cfg, dict)
        ):
            raise DialectError(
                CAPABILITY_DIALECT_INVALID, f"MCP server 配置非法：{name!r}"
            )
        out[name] = _normalize_server(name, cfg)
    if out:
        (target / "mcp.json").write_text(
            json.dumps(
                {"$schema": MCP_SCHEMA_1_1_0, "mcpServers": out},
                ensure_ascii=False, indent=1,
            ),
            encoding="utf-8",
        )


def _normalize_server(name: str, cfg: dict[str, Any]) -> dict[str, Any]:
    command = cfg.get("command")
    url = cfg.get("url")
    server: dict[str, Any]
    if isinstance(command, str) and command.strip():
        server = {"type": "stdio", "command": command}
        args = cfg.get("args")
        if isinstance(args, list):
            server["args"] = [str(arg) for arg in args]
        cwd = cfg.get("cwd")
        if isinstance(cwd, str) and cwd.strip():
            server["cwd"] = cwd
    elif isinstance(url, str) and url.startswith(("http://", "https://")):
        transport = "sse" if _is_sse_url(url) else "streamable-http"
        server = {"type": transport, "url": url}
        timeout = cfg.get("timeout")
        if isinstance(timeout, (int, float)) and not isinstance(timeout, bool):
            server["timeout"] = float(timeout)
    else:
        raise DialectError(
            CAPABILITY_DIALECT_INVALID, f"MCP server {name} 缺合法 command/url"
        )
    for field_name in ("env", "headers"):
        values = cfg.get(field_name)
        if isinstance(values, dict) and values:
            # 值不复制（§3.10 零明文）：只保留键名，提取器按键名生成 key_ref
            server[field_name] = {str(key): "" for key in values}
    return server


def _is_sse_url(url: str) -> bool:
    """与官方客户端 URL 路径启发式及 ConnectorDirectory 解析校验同锚。"""
    path = urlsplit(url).path
    return path.endswith("/sse") or path.endswith("/messages/")


def _collect_skipped(payload: Path, dialect: str, skipped: set[str]) -> None:
    if (payload / "hooks.json").is_file() or (payload / "hooks").is_dir():
        skipped.add("hooks")
    if (payload / "bin").is_dir():
        skipped.add("bin")
    if dialect == "workdeck":
        ext = payload / "io.workdeck"
        if ext.is_dir():
            if any((ext / name).is_file() for name in ("cli.json", "install.json", "auth.json")):
                skipped.add("cli")
            if (ext / "mcp-extension.json").is_file():
                skipped.add("mcp-extension")
    for kind in _UNSUPPORTED_DIRS:
        directory = payload / kind
        if not directory.is_dir():
            continue
        for entry in sorted(directory.iterdir()):
            if entry.name.startswith("."):
                continue
            label = entry.stem if entry.is_file() and entry.suffix == ".md" else entry.name
            skipped.add(f"{kind}:{label}")
    lsp_config = payload / ".lsp.json"
    if lsp_config.is_file():
        for name in _lsp_names(lsp_config):
            skipped.add(f"lsp:{name}" if name else "lsp")


def _lsp_names(path: Path) -> list[str]:
    try:
        loaded: Any = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return [""]
    if not isinstance(loaded, dict):
        return [""]
    servers = loaded.get("servers")
    mapping = servers if isinstance(servers, dict) else loaded
    names = [
        key for key in mapping
        if isinstance(key, str) and key.strip() and key != "$schema"
    ]
    return names or [""]


def _build_manifest(
    raw: dict[str, Any], dialect: str, com_uwork: dict[str, Any]
) -> dict[str, Any]:
    name = raw.get("name")
    if not isinstance(name, str) or not name.strip():
        raise DialectError(CAPABILITY_DIALECT_INVALID, "方言插件清单缺 name")
    if not _valid_name(name) or "--" in name or ".." in name:
        raise DialectError(CAPABILITY_DIALECT_INVALID, f"方言插件 name 非法：{name!r}")
    plugin: dict[str, Any] = {"$schema": PLUGIN_SCHEMA_1_1_0, "name": name}
    version = raw.get("version")
    plugin["version"] = version.strip() if isinstance(version, str) and version.strip() \
        else "0.0.0"
    display = _display_name(raw, dialect)
    if display:
        plugin["displayName"] = display
    description = raw.get("description")
    if not (isinstance(description, str) and description.strip()) and dialect == "qoder":
        description = raw.get("descriptionZh")
    if isinstance(description, str) and description.strip():
        plugin["description"] = description.strip()
    author = _author(raw.get("author"))
    if author:
        plugin["author"] = author
    for field_name in ("homepage", "license", "privacyPolicyUrl", "termsOfServiceUrl"):
        value = raw.get(field_name)
        if isinstance(value, str) and value.strip():
            plugin[field_name] = value.strip()
    repository = raw.get("repository")
    if isinstance(repository, dict):
        repository = repository.get("url")
    if isinstance(repository, str) and repository.strip():
        plugin["repository"] = repository.strip()
    keywords = _str_list(raw.get("keywords"))
    if not keywords and dialect == "qoder":
        keywords = _str_list(raw.get("tags"))
    if keywords:
        plugin["keywords"] = keywords
    if com_uwork:
        plugin["extensions"] = {EXTENSION_NAMESPACE: com_uwork}
    return plugin


def _display_name(raw: dict[str, Any], dialect: str) -> str | None:
    if dialect == "workdeck":
        extensions = raw.get("extensions")
        io = extensions.get("io.workdeck") if isinstance(extensions, dict) else None
        display = io.get("displayName") if isinstance(io, dict) else None
        if isinstance(display, str) and display.strip():
            return display.strip()
    display = raw.get("displayName")
    if isinstance(display, str) and display.strip():
        return display.strip()
    return None


def _author(value: object) -> dict[str, str]:
    if isinstance(value, dict):
        out = {str(k): v for k, v in value.items() if isinstance(v, str)}
        return out
    if isinstance(value, str) and value.strip():
        return {"name": value.strip()}
    return {}


def _str_list(value: object) -> list[str]:
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, str) and item]


def _valid_name(name: str) -> bool:
    return (
        1 <= len(name) <= 64
        and _NAME_RE.match(name) is not None
    )


def _labels(
    manifest: PluginManifest, commands: list[str], agents: list[str]
) -> tuple[str, ...]:
    labels = [f"skill:{skill.name}" for skill in manifest.skills]
    labels += [f"connector:{server.name}" for server in manifest.mcp_servers]
    labels += [f"command:{name}" for name in commands]
    labels += [f"agent:{name}" for name in agents]
    return tuple(sorted(labels))
