"""标准容器组件归档构建（§3.20.1；links 触 400 行上限后拆出）。

技能/连接器组件共享提取的确定性归档：固定时间戳/权限/压缩参数，同内容同字节，
安装行 archive_sha256 即组件内容身份（与 skill_store 物化目录名同源）。
连接器由 mcp.json server 归一化合成 connector.json：env/headers 只留键名转 key_ref，
值不复制（§3.10 零明文）；显式保留 transport（stdio/streamable-http/sse）。
"""

from __future__ import annotations

import json
import re
import zipfile
from pathlib import Path, PurePosixPath
from typing import Any

from uwork_kernel.capability.plugin_manifest import (
    CAPABILITY_MANIFEST_INVALID,
    ComponentDecl,
    McpComponent,
    PluginManifestError,
    parse_plugin_manifest,
)
from uwork_kernel.platform.errors import CodeMessageError


class ComponentArchiveError(CodeMessageError):
    """组件归档构建产品错误（码 CAPABILITY_MANIFEST_INVALID）。"""


def build_component_archive(payload: Path, comp: ComponentDecl, cid: str,
                            target: Path) -> None:
    """写确定性组件归档（zip 根＝组件能力根：入口文件＋合成 capability.json）。"""
    manifest = {"capability_id": cid, "kind": comp.kind,
                "version": comp.version, "display_name": comp.name[:100]}
    try:
        with zipfile.ZipFile(target, "w") as zf:
            if comp.kind == "skill":
                src = payload.joinpath(*PurePosixPath(comp.path).parts)
                if not src.is_dir():
                    raise ComponentArchiveError(
                        CAPABILITY_MANIFEST_INVALID, f"技能组件目录缺失：{comp.path!r}")
                for child in sorted(src.rglob("*")):
                    if not child.is_file():
                        continue
                    rel = child.relative_to(src).as_posix()
                    if rel in ("capability.json", "uwork-install.json"):
                        continue
                    _add_zip_file(zf, rel, source=child)
            else:
                connector = _connector_manifest(cid, _mcp_server(payload, comp.name))
                _add_zip_file(zf, "connector.json",
                              data=json.dumps(connector, ensure_ascii=False).encode())
            _add_zip_file(zf, "capability.json",
                          data=json.dumps(manifest, ensure_ascii=False).encode())
    except PluginManifestError as exc:
        raise ComponentArchiveError(exc.code, exc.message) from exc


def _add_zip_file(zf: zipfile.ZipFile, arcname: str, *,
                  source: Path | None = None, data: bytes | None = None) -> None:
    info = zipfile.ZipInfo(arcname, date_time=(1980, 1, 1, 0, 0, 0))
    info.compress_type = zipfile.ZIP_DEFLATED
    info.external_attr = 0o644 << 16
    with zf.open(info, "w") as dst:
        if source is None:
            dst.write(data or b"")
            return
        with open(source, "rb") as src:
            for chunk in iter(lambda: src.read(1 << 20), b""):
                dst.write(chunk)


def _mcp_server(payload: Path, name: str) -> McpComponent:
    for server in parse_plugin_manifest(payload).mcp_servers:
        if server.name == name:
            return server
    raise ComponentArchiveError(CAPABILITY_MANIFEST_INVALID, f"mcp.json 缺 server：{name}")


def _connector_manifest(cid: str, server: McpComponent) -> dict[str, Any]:
    cfg = server.config
    manifest: dict[str, Any] = {
        "name": server.name[:128],
        "transport": server.transport,
        "auth_type": _derive_auth_type(cfg.get("headers")),
    }
    if server.transport == "stdio":
        manifest["mcp_type"] = "stdio"
        manifest["command"] = str(cfg["command"])
        args = cfg.get("args")
        if isinstance(args, list):
            manifest["args"] = [str(arg) for arg in args]
        cwd = cfg.get("cwd")
        if isinstance(cwd, str):
            manifest["cwd"] = cwd
    else:
        manifest["mcp_type"] = "http"
        manifest["url"] = str(cfg["url"])
        timeout = cfg.get("timeout")
        if isinstance(timeout, (int, float)):
            manifest["timeout"] = float(timeout)
    keys: list[dict[str, str]] = []
    for field_name, ref_field in (("env", "env_key_refs"), ("headers", "headers_key_refs")):
        names = cfg.get(field_name)
        if not isinstance(names, dict) or not names:
            continue
        refs: dict[str, str] = {}
        seen = {item["key"] for item in keys}
        for raw_name in names:
            name = str(raw_name)
            key = _credential_key(name)
            if key in seen:
                raise ComponentArchiveError(
                    CAPABILITY_MANIFEST_INVALID, f"MCP server {server.name} 凭证键冲突")
            seen.add(key)
            refs[name] = f"uwork:connector:{cid}:{key}"
            keys.append({"key": key, "name": name})
        manifest[ref_field] = refs
    if keys:
        manifest["credential_keys"] = keys
    return manifest


def _derive_auth_type(headers: object) -> str:
    """由 mcp.json headers 声明推导认证方式（只读声明值，不复制凭证）。"""
    if not isinstance(headers, dict) or not headers:
        return "none"
    for raw_name, value in headers.items():
        if (
            str(raw_name).lower() == "authorization"
            and isinstance(value, str)
            and value.strip().lower().startswith("bearer")
        ):
            return "bearer"
    return "custom-header"


def _credential_key(name: str) -> str:
    key = re.sub(r"[^A-Z0-9_]", "_", name.upper())
    if not key or not key[0].isalpha():
        key = "K_" + key
    key = key[:64]
    if not re.match(r"^[A-Z][A-Z0-9_]{0,63}$", key):
        raise ComponentArchiveError(CAPABILITY_MANIFEST_INVALID, f"凭证键名非法：{name}")
    return key
