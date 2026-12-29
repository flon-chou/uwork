"""已安装能力展示字段读取（C7/C8；§3.18；2026-12-04）。

读路径不失败（fail-closed 只限执行边界）：列表面清单缺失/损坏/与安装记录不一致时仅
展示字段缺省（display_name 回退 capability_id、summary 留空），不改行内既有
conflict/状态语义、不抛错。summary 取值口径（D1/D9/D11）：清单 ``summary``
（作者声明面）优先；技能回退安装目录 ``SKILL.md`` frontmatter description；
插件/连接器无回退来源即留空（市场行由客户端按 capability_id 合并云端值）。

详情面（C7）为显式取数：行不存在报 ``CAPABILITY_NOT_INSTALLED``；固定目录校验、
清单互校或入口文件读取失败报 ``CAPABILITY_REFERENCE_UNAVAILABLE``（409，安全文案
不泄露路径），供界面「错误＋重试」如实呈现。内容一律读本地安装目录（制品不可变
⇒ 本地≡云端），不依赖云端可达；零凭证值（连接器只回声明键元数据）。
"""

from __future__ import annotations

import contextlib
import json
import re
import sqlite3
from pathlib import Path

from uwork_kernel.capability.builtin_skills import (
    builtin_content_digest,
    builtin_skill_sources,
)
from uwork_kernel.capability.plugin_manifest import (
    EXTRACTED_KINDS,
    PluginManifestError,
    component_capability_id,
    discover_components,
)
from uwork_kernel.connector.directory import ConnectorDirectory, ConnectorError
from uwork_kernel.installer.core import (
    CAPABILITY_NOT_INSTALLED,
    KIND_TO_DIR,
    CapabilityInstaller,
    InstallError,
)
from uwork_kernel.installer.guard import KIND_ENTRY_FILES, MANIFEST_FILENAME

CAPABILITY_REFERENCE_UNAVAILABLE = "CAPABILITY_REFERENCE_UNAVAILABLE"  # §3.9 登记复用（409）
CONTENT_MAX_BYTES = 256 * 1024  # 与服务端 C1/C2 制品内容读上限同口径
VERSIONS_DIRNAME = ".uwork-versions"
_FRONTMATTER_RE = re.compile(r"^---\s*\n(.*?)\n---", re.DOTALL)
# 只读 SKILL.md 头部（frontmatter 必在文首；避免为取描述整读大文件）
_HEAD_BYTES = 8192
_DISPLAY_MAX = 100  # 与清单 display_name 校验面同口径（installer_guard）


def _read_manifest(directory: Path) -> dict[str, object] | None:
    """读 capability.json；缺失/不可解析/非对象返回 None（读路径不失败）。"""
    try:
        raw: object = json.loads(
            (directory / MANIFEST_FILENAME).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return raw if isinstance(raw, dict) else None


def _consistent(manifest: dict[str, object], capability_id: str, kind: str,
                version: str) -> bool:
    """清单与安装记录互校（capability_id/kind/version；不一致不信任清单值）。"""
    return (manifest.get("capability_id") == capability_id
            and manifest.get("kind") == kind
            and manifest.get("version") == version)


def _read_head(directory: Path, filename: str) -> str:
    try:
        with open(directory / filename, encoding="utf-8", errors="replace") as fh:
            return fh.read(_HEAD_BYTES)
    except OSError:
        return ""


def _skill_frontmatter_field(head: str, field: str) -> str:
    match = _FRONTMATTER_RE.match(head)
    if match is None:
        return ""
    for line in match.group(1).splitlines():
        name, _, value = line.partition(":")
        if name.strip() == field:
            return value.strip().strip("'\"")
    return ""


def skill_description(directory: Path) -> str:
    """读 SKILL.md frontmatter 的 description（旧制品摘要回退；解析失败返回空串）。"""
    return _skill_frontmatter_field(_read_head(directory, KIND_ENTRY_FILES["skill"]), "description")


def skill_meta(directory: Path) -> tuple[str, str]:
    """技能 frontmatter 的声明名与摘要（缺失/解析失败返回空串）。"""
    head = _read_head(directory, KIND_ENTRY_FILES["skill"])
    return (
        _skill_frontmatter_field(head, "name"),
        _skill_frontmatter_field(head, "description"),
    )


def _entry_json_name(directory: Path, filename: str) -> str:
    """入口 json（connector.json/plugin.json）声明 name；缺失/非法返回空串。"""
    try:
        raw: object = json.loads((directory / filename).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return ""
    name = raw.get("name") if isinstance(raw, dict) else None
    return name.strip() if isinstance(name, str) else ""


def _declared_name(directory: Path, kind: str, display: str) -> str:
    """声明名（V38）：skill=SKILL.md frontmatter name、connector/plugin=入口 json name；
    缺失或非法回退 display_name（不回退能力 ID）。"""
    if kind == "skill":
        value = _skill_frontmatter_field(
            _read_head(directory, KIND_ENTRY_FILES["skill"]), "name")
    else:
        value = _entry_json_name(directory, KIND_ENTRY_FILES[kind])
    return value if value and len(value) <= 128 else display


def _display_fields(manifest: dict[str, object], directory: Path,
                    capability_id: str, kind: str) -> dict[str, str]:
    """清单互校通过后的展示字段（列表与详情共用同一取值口径）。"""
    raw_display = manifest.get("display_name")
    display = (raw_display.strip()[:_DISPLAY_MAX]
               if isinstance(raw_display, str) and raw_display.strip() else capability_id)
    raw_summary = manifest.get("summary")
    summary = raw_summary.strip() if isinstance(raw_summary, str) else ""
    if not summary and kind == "skill":
        summary = skill_description(directory)
    return {"display_name": display, "summary": summary,
            "name": _declared_name(directory, kind, display)}


def installed_display_meta(directory: Path, *, capability_id: str, kind: str,
                           version: str) -> dict[str, str]:
    """列表行展示字段（C8）：``display_name``、``name`` 与 ``summary``（互校失败仅缺省）。"""
    manifest = _read_manifest(directory)
    if manifest is None or not _consistent(manifest, capability_id, kind, version):
        return {"display_name": capability_id, "summary": "", "name": capability_id}
    return _display_fields(manifest, directory, capability_id, kind)


def _entry_content(directory: Path, filename: str) -> tuple[str, bool]:
    """读入口文件（≤CONTENT_MAX_BYTES；超限取前缀并标记 truncated）。"""
    with open(directory / filename, "rb") as fh:
        data = fh.read(CONTENT_MAX_BYTES + 1)
    return (data[:CONTENT_MAX_BYTES].decode("utf-8", errors="replace"),
            len(data) > CONTENT_MAX_BYTES)


def _connector_credential_keys(directory: Path) -> list[dict[str, object]]:
    """连接器声明键元数据（键名/用途/必填/密钥/目标/引用；零凭证值）。"""
    spec = ConnectorDirectory.load(directory)
    metas = {meta.key: meta for meta in spec.credential_keys}
    rows: list[dict[str, object]] = []
    for target, refs in (("env", spec.env_key_refs), ("header", spec.headers_key_refs)):
        for name, key_ref in refs.items():
            meta = metas.get(key_ref.rsplit(":", 1)[-1])
            rows.append({
                "key": key_ref.rsplit(":", 1)[-1], "name": name, "key_ref": key_ref,
                "target": target,
                "description": meta.description if meta else "",
                "is_required": meta.is_required if meta else True,
                "is_secret": meta.is_secret if meta else True,
            })
    return rows


def _plugin_components(directory: Path) -> list[dict[str, object]]:
    """插件标准容器组件清单（§3.20.1：固定位共享提取件＋com.uwork/hooks 绑定件）。"""
    rows: list[dict[str, object]] = []
    for decl in discover_components(directory):
        extracted = decl.kind in EXTRACTED_KINDS
        rows.append({
            "capability_id": (
                component_capability_id(decl.kind, decl.name) if extracted else ""),
            "kind": decl.kind,
            "version": decl.version,
            "name": decl.name,
            "display_name": decl.name,
            "path": decl.path,
            "binding": not extracted,
        })
    return rows


def _archived_versions(origin: str, directory: Path) -> list[str]:
    """自定义能力留档版本清单（.uwork-versions/*.zip；非自定义/无留档为空）。"""
    if origin != "custom":
        return []
    versions_dir = directory / VERSIONS_DIRNAME
    if not versions_dir.is_dir():
        return []

    def _key(version: str) -> tuple[tuple[int, ...], str]:
        parts: list[int] = []
        for part in version.split("."):
            try:
                parts.append(int(part))
            except ValueError:
                parts.append(0)
        return tuple(parts), version

    return sorted((path.stem for path in versions_dir.glob("*.zip")),
                  key=_key, reverse=True)


def _unavailable() -> InstallError:
    return InstallError(CAPABILITY_REFERENCE_UNAVAILABLE, "安装实体不可用")


def installed_detail_view(installer: CapabilityInstaller,
                          capability_id: str) -> dict[str, object]:
    """C7 已安装详情（事实＋入口内容＋凭证键态＋插件组件；读本地，零凭证值）。"""
    with contextlib.closing(installer.db_connect()) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT capability_id, kind, version, origin, directory, installed_at"
            " FROM business_capability_install"
            " WHERE scope=? AND capability_id=? AND status!='uninstalled'"
            " AND deleted_at IS NULL",
            (installer.scope, capability_id),
        ).fetchone()
    if row is None:
        raise InstallError(CAPABILITY_NOT_INSTALLED, f"能力未安装：{capability_id}")
    kind, version = str(row["kind"]), str(row["version"])
    subdir = KIND_TO_DIR.get(kind)
    base = installer.base_dir
    if subdir is None:
        raise _unavailable()
    directory = base / "capabilities" / subdir / capability_id
    try:  # 固定目录校验（与 capability_references 同口径）：记录不一致/链接/越界均不可用
        if (base / str(row["directory"]) != directory or directory.is_symlink()
                or not directory.resolve().is_relative_to(base.resolve())):
            raise _unavailable()
    except OSError:
        raise _unavailable() from None
    try:
        manifest = _read_manifest(directory)
        if manifest is None or not _consistent(manifest, capability_id, kind, version):
            raise _unavailable()
        display = _display_fields(manifest, directory, capability_id, kind)
        text, truncated = _entry_content(directory, KIND_ENTRY_FILES[kind])
        credential_keys: list[dict[str, object]] = []
        components: list[dict[str, object]] = []
        if kind == "connector":
            credential_keys = _connector_credential_keys(directory)
        elif kind == "plugin":
            components = _plugin_components(directory)
        versions = _archived_versions(str(row["origin"]), directory)
    except (OSError, ValueError, ConnectorError, PluginManifestError):
        raise _unavailable() from None
    return {
        "capability_id": str(row["capability_id"]),
        "kind": kind,
        "version": version,
        "origin": str(row["origin"]),
        "installed_at": str(row["installed_at"]),
        **display,
        "content": {
            "filename": KIND_ENTRY_FILES[kind], "text": text, "truncated": truncated},
        "credential_keys": credential_keys,
        "components": components,
        "versions": versions,
    }


def list_installed_view(installer: CapabilityInstaller) -> list[dict[str, object]]:
    """本地安装清单视图（§3.18 GET /v1/capabilities）。"""
    with contextlib.closing(installer.db_connect()) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT capability_id, kind, version, origin, status, directory,"
            " archive_sha256, conflict, references_json, installed_at"
            " FROM business_capability_install"
            " WHERE scope=? AND status!='uninstalled' AND deleted_at IS NULL"
            " ORDER BY installed_at",
            (installer.scope,),
        ).fetchall()
    return [
        {
            **{k: str(r[k]) for k in (
                "capability_id", "kind", "version", "origin", "status",
                "archive_sha256", "installed_at")},
            "directory": str(installer.base_dir / str(r["directory"])),
            "scope": installer.scope,
            "conflict": r["conflict"],
            "references": json.loads(str(r["references_json"])),
            **installed_display_meta(  # C8：展示名与摘要（读盘失败仅字段缺省，不阻断列表）
                installer.base_dir / str(r["directory"]),
                capability_id=str(r["capability_id"]), kind=str(r["kind"]),
                version=str(r["version"])),
        }
        for r in rows
    ]


def builtin_skill_rows() -> list[dict[str, object]]:
    """内置技能只读读面行（§3.12.4/§3.20.2 G1）：单源枚举，不写安装记录、不占固定目录。"""
    rows: list[dict[str, object]] = []
    for source in builtin_skill_sources():
        try:
            digest = builtin_content_digest(source.directory)
            name, summary = skill_meta(source.directory)
        except OSError:
            continue
        display_name = name or source.name
        rows.append({
            "capability_id": source.capability_id,
            "kind": "skill",
            "version": digest[:12],
            "origin": source.origin,
            "status": "installed",
            "archive_sha256": digest,
            "installed_at": "",
            "directory": "",
            "conflict": None,
            "references": [],
            "display_name": display_name,
            "name": display_name,
            "summary": summary,
        })
    return rows
