"""自定义能力制品装配（T-b06；§3.12；custom_capability 触 P-1 400 行上限拆出）。

import 本地导入：cache/ 白名单（文件或目录）→目录归一为 staging zip→三防
（InstallerGuard）→解析单源 parse_import_manifest（kind/display_name/
entries/authorization；方言插件经 normalize_to_standard 归一化为标准容器后解析）
→凭证明文扫描→重打包补内核清单（capability.json 缺失时合成）。form 界面创建：
skill 生成 SKILL.md／connector 生成 connector.json（只存 key_ref，§3.10）／
plugin 组合组件清单与资源（路径防逃逸）。解析单源（C1，2026-12-06）：zip 与
目录同治，预览端点与 _stage_import 共消费，主进程仅传输暂存零解析；产出 zip
落 cache/custom-staging/（§1.4），交安装器走阶段机。投影/披露与错误类型见
staging_manifest（§3.20.5）。
"""

from __future__ import annotations

import json
import os
import secrets
import stat
import tempfile
import zipfile
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from uwork_kernel.capability.connector_normalize import (
    AUTH_TYPES,
    normalize_key_ref_map,
    resolve_auth_type,
)
from uwork_kernel.capability.dialect import (
    DialectError,
    NormalizeResult,
    detect_archive_dialect,
    normalize_to_standard,
)
from uwork_kernel.capability.plugin_manifest import PluginManifestError
from uwork_kernel.capability.staging_manifest import (
    CAPABILITY_CUSTOM_INVALID,
    CAPABILITY_CUSTOM_SCAN_REJECTED,
    CustomCapabilityError,
    authorization,
    display_name,
    scan_payload,
)
from uwork_kernel.capability.staging_plugin import PluginFormError, build_plugin_form_files
from uwork_kernel.connector.directory import CONNECTOR_MANIFEST_INVALID
from uwork_kernel.installer.guard import (
    CAPABILITY_ARCHIVE_INVALID,
    CAPABILITY_MANIFEST_INVALID,
    CAPABILITY_MANIFEST_MISSING,
    CAPABILITY_SYMLINK_FOUND,
    GuardViolation,
    InstallerGuard,
)

__all__ = [  # 再导出（域错误面单一入口，消费方不直连 staging_manifest）
    "CAPABILITY_CONFIRM_REQUIRED", "CAPABILITY_CUSTOM_INVALID",
    "CAPABILITY_CUSTOM_SCAN_REJECTED", "CAPABILITY_POLICY_DENIED",
    "CustomCapabilityError", "ImportManifest", "parse_import_manifest",
    "scan_import_archive", "stage_custom_archive", "validated_import_path",
]

CAPABILITY_POLICY_DENIED = "CAPABILITY_POLICY_DENIED"          # §3.11.1 复用
CAPABILITY_CONFIRM_REQUIRED = "CAPABILITY_CONFIRM_REQUIRED"

_PLUGIN_ENTRY_FILES = frozenset(
    {"plugin.json", ".claude-plugin/plugin.json", ".qoder-plugin/plugin.json"}
)
# 导入制品常规不带内核清单（装配时按载荷合成），仅该拒绝码放行三防之外
_GUARD_TOLERATED_CODES = frozenset({CAPABILITY_MANIFEST_MISSING})


@dataclass(frozen=True)
class ImportManifest:
    """导入解析结论（预览端点投影面；只含声明字段，零制品正文）。"""

    kind: str
    display_name: str
    entries: tuple[str, ...]
    authorization: tuple[dict[str, object], ...]
    dialect: str = "standard"
    skipped: tuple[str, ...] = ()


def validated_import_path(payload: dict[str, object], data_root: Path) -> Path:
    """导入路径白名单：仅数据根 cache/ 内文件或目录（防任意路径读/装）。"""
    raw = payload.get("archive_path")
    if not isinstance(raw, str) or not raw:
        raise CustomCapabilityError(CAPABILITY_CUSTOM_INVALID, "导入载荷缺 archive_path")
    archive = Path(raw).resolve()
    if (data_root / "cache").resolve() not in archive.parents \
            or not (archive.is_file() or archive.is_dir()):
        raise CustomCapabilityError(
            CAPABILITY_CUSTOM_INVALID, f"导入制品须位于数据根 cache/ 内：{raw}")
    return archive


def _pack_directory(source: Path, target: Path) -> None:
    """目录归一为 staging zip（与 zip 同过 InstallerGuard，禁双套安全实现）。"""
    target.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(target, "w") as zf:
        for root, dirs, names in os.walk(source):
            for name in dirs + names:
                child = Path(root) / name
                if child.is_symlink():
                    raise CustomCapabilityError(
                        CAPABILITY_SYMLINK_FOUND, f"导入目录含符号链接：{child!r}")
            for name in names:
                child = Path(root) / name
                zf.write(child, child.relative_to(source).as_posix())


def scan_import_archive(archive: Path, *, data_root: Path) -> tuple[Path, ImportManifest]:
    """导入安全单源：目录归一→InstallerGuard 三防→解析结论（临时 zip 调用方清理）。"""
    if archive.is_dir():
        normalized = data_root / "cache" / "custom-staging" / f"dir-{secrets.token_hex(6)}.zip"
        _pack_directory(archive, normalized)
    else:
        normalized = archive
    report = InstallerGuard().verify(normalized)
    if not report.ok and report.code not in _GUARD_TOLERATED_CODES:
        raise CustomCapabilityError(
            report.code or CAPABILITY_ARCHIVE_INVALID, report.message)
    return normalized, parse_import_manifest(normalized)


def parse_import_manifest(archive: Path) -> ImportManifest:
    """导入解析单源（zip 与目录同治）：kind 按根级入口判定，方言归一化后投影披露。"""
    entries = _archive_entries(archive)
    kind = _import_kind(entries)
    if kind == "plugin" and _archive_dialect(archive, entries) != "standard":
        return _parse_dialect_plugin(archive)
    names = (
        "capability.json", "mcp.json", "hooks.json", "plugin.json",
        "SKILL.md", "connector.json",
    )
    contents = _read_contents(archive, names)
    display = display_name(archive, kind, contents)
    return ImportManifest(kind, display, entries,
                          authorization(kind, contents, entries, display))


def _archive_entries(archive: Path) -> tuple[str, ...]:
    if archive.is_dir():
        return tuple(sorted(path.relative_to(archive).as_posix()
                            for path in archive.rglob("*") if path.is_file()))
    with zipfile.ZipFile(archive) as zf:
        return tuple(sorted(n for n in zf.namelist() if not n.endswith("/")))


def _import_kind(entries: tuple[str, ...]) -> str:
    present = set(entries)
    kinds: list[str] = []
    if "SKILL.md" in present:
        kinds.append("skill")
    if "connector.json" in present:
        kinds.append("connector")
    if present & _PLUGIN_ENTRY_FILES:
        kinds.append("plugin")
    if len(kinds) != 1:
        raise CustomCapabilityError(
            CAPABILITY_MANIFEST_INVALID,
            "导入制品须恰含一个根级入口文件（SKILL.md/connector.json/plugin.json）")
    return kinds[0]


def _archive_dialect(archive: Path, entries: tuple[str, ...]) -> str:
    if archive.is_dir():
        return detect_archive_dialect(
            entries, lambda name: (archive / name).read_bytes())
    with zipfile.ZipFile(archive) as zf:
        return detect_archive_dialect(entries, zf.read)


def _read_contents(archive: Path, names: tuple[str, ...]) -> dict[str, bytes]:
    if archive.is_dir():
        return {name: (archive / name).read_bytes()
                for name in names if (archive / name).is_file()}
    with zipfile.ZipFile(archive) as zf:
        available = set(zf.namelist())
        return {name: zf.read(name) for name in names if name in available}


def _normalize_dialect(archive: Path, workdir: Path, target: Path) -> NormalizeResult:
    """方言归一化边界：Dialect/标准清单/三防错误统一映射为自定义能力域错误。"""
    try:
        if archive.is_dir():
            return normalize_to_standard(archive, target)
        source = workdir / "src"
        InstallerGuard().safe_extract(archive, source)
        return normalize_to_standard(source, target)
    except (DialectError, PluginManifestError, GuardViolation) as exc:
        raise CustomCapabilityError(exc.code, exc.message) from exc


def _parse_dialect_plugin(archive: Path) -> ImportManifest:
    with tempfile.TemporaryDirectory(prefix="uwork-dialect-") as tmp:
        target = Path(tmp) / "out"
        result = _normalize_dialect(archive, Path(tmp), target)
        entries = tuple(sorted(p.relative_to(target).as_posix()
                               for p in target.rglob("*") if p.is_file()))
        contents = _read_contents(target, ("plugin.json", "mcp.json", "capability.json"))
        display = display_name(target, "plugin", contents)
        return ImportManifest("plugin", display, entries,
                              authorization("plugin", contents, entries, display),
                              result.dialect, result.skipped)


def _dialect_contents(archive: Path) -> dict[str, bytes]:
    """导入落盘面：方言归一化为标准容器文件映射（重打包前扫描）。"""
    with tempfile.TemporaryDirectory(prefix="uwork-dialect-") as tmp:
        target = Path(tmp) / "out"
        _normalize_dialect(archive, Path(tmp), target)
        return {p.relative_to(target).as_posix(): p.read_bytes()
                for p in sorted(target.rglob("*")) if p.is_file()}


def _stage_import(payload: dict[str, object], kind: str, cid: str,
                  data_root: Path, next_version: Callable[[str], str]) -> Path:
    archive = validated_import_path(payload, data_root)
    normalized, manifest = scan_import_archive(archive, data_root=data_root)
    if manifest.kind != kind:  # kind 单源＝制品入口判定，载荷不符即拒（防预览与落盘不一致）
        raise CustomCapabilityError(
            CAPABILITY_MANIFEST_INVALID,
            f"载荷种类与导入制品不符：{kind}≠{manifest.kind}")
    executable: set[str] = set()
    try:
        if manifest.kind == "plugin" and manifest.dialect != "standard":
            contents = _dialect_contents(normalized)
        else:
            contents = {}
            with zipfile.ZipFile(normalized) as zf:
                for info in zf.infolist():
                    if info.is_dir():
                        continue
                    contents[info.filename] = zf.read(info)
                    if (info.external_attr >> 16) & 0o111:
                        executable.add(info.filename)
    finally:
        if normalized != archive:  # 目录归一临时 zip 即时清理
            normalized.unlink(missing_ok=True)
    for name, data in contents.items():
        scan_payload(data, name)  # 同级安全扫描（§3.12.3）
    # 重打包：补内核清单（capability.json 缺失时按载荷合成，版本取下一版）
    if "capability.json" not in contents:
        display = str(payload.get("display_name") or manifest.display_name or cid)
        contents["capability.json"] = json.dumps({
            "capability_id": cid, "kind": kind,
            "version": next_version(cid),
            "display_name": display[:100]}, ensure_ascii=False).encode()
    staging = data_root / "cache" / "custom-staging"
    staging.mkdir(parents=True, exist_ok=True)
    repacked = staging / f"import-{secrets.token_hex(6)}.zip"
    with zipfile.ZipFile(repacked, "w") as zf:
        for name, data in contents.items():
            info = zipfile.ZipInfo(name)
            mode = 0o755 if name in executable else 0o644
            info.external_attr = (stat.S_IFREG | mode) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            zf.writestr(info, data)
    return repacked

def _stage_form(payload: dict[str, object], kind: str, cid: str,
             data_root: Path, next_version: Callable[[str], str]) -> Path:
    display = payload.get("display_name")
    if not isinstance(display, str) or not 1 <= len(display.strip()) <= 100:
        raise CustomCapabilityError(
            CAPABILITY_CUSTOM_INVALID, "display_name 须为 1~100 字符")
    version = next_version(cid)
    files: dict[str, bytes] = {}
    if kind == "skill":
        instructions = payload.get("instructions")
        if not isinstance(instructions, str) or not instructions.strip():
            raise CustomCapabilityError(
                CAPABILITY_CUSTOM_INVALID, "技能指令正文不能为空")
        description = str(payload.get("description", "")).strip()
        files["SKILL.md"] = (
            "---\n"
            f"name: {display}\n"
            f"description: {description or display}\n"
            "---\n\n"
            f"{instructions}\n").encode()
        scripts = payload.get("scripts")
        if isinstance(scripts, dict):
            for fname, content in scripts.items():
                if not isinstance(fname, str) or ".." in PurePosixPath(fname).parts:
                    raise CustomCapabilityError(
                        CAPABILITY_CUSTOM_INVALID, f"脚本路径非法：{fname!r}")
                files[f"scripts/{fname}"] = str(content).encode()
    elif kind == "connector":
        mcp_type = payload.get("mcp_type")
        if mcp_type not in ("stdio", "http"):
            raise CustomCapabilityError(
                CAPABILITY_CUSTOM_INVALID, "连接器 mcp_type 须为 stdio/http")
        manifest: dict[str, object] = {"mcp_type": mcp_type, "name": display.strip()}
        if mcp_type == "stdio":
            command = payload.get("command")
            if not isinstance(command, str) or not command.strip():
                raise CustomCapabilityError(
                    CAPABILITY_CUSTOM_INVALID, "stdio 连接器缺 command")
            manifest["command"] = command
            args = payload.get("args")
            if isinstance(args, list):
                manifest["args"] = [str(a) for a in args]
        else:
            url = payload.get("url")
            if not isinstance(url, str) or not url.startswith(("http://", "https://")):
                raise CustomCapabilityError(
                    CAPABILITY_CUSTOM_INVALID, "http 连接器 url 非法")
            manifest["url"] = url
        env_refs = _form_key_ref_map(payload, "env_key_refs")
        if env_refs:  # 只存 key_ref（§3.10）
            manifest["env_key_refs"] = env_refs
        if mcp_type == "http":
            headers_refs = _form_key_ref_map(payload, "headers_key_refs")
            if headers_refs:
                manifest["headers_key_refs"] = headers_refs
            manifest["auth_type"] = _form_auth_type(
                payload.get("auth_type"), headers_refs)
        permissions = payload.get("permissions")
        if isinstance(permissions, list):
            manifest["permissions"] = [str(p) for p in permissions]
        files["connector.json"] = json.dumps(
            manifest, ensure_ascii=False, indent=1).encode()
    else:  # plugin：标准容器（plugin.json 闭包＋skills/＋mcp.json）＋资源
        try:
            files.update(build_plugin_form_files(
                payload, display=display.strip(), cid=cid, version=version))
        except PluginFormError as exc:
            raise CustomCapabilityError(exc.code, exc.message) from exc
        resources = payload.get("resources")
        if isinstance(resources, dict):
            files.update(_stage_resources(resources))
    for data in files.values():
        scan_payload(data, "form payload")
    files["capability.json"] = json.dumps({
        "capability_id": cid, "kind": kind,
        "version": version,
        "display_name": display.strip()}, ensure_ascii=False).encode()
    staging = data_root / "cache" / "custom-staging"
    staging.mkdir(parents=True, exist_ok=True)
    archive = staging / f"form-{secrets.token_hex(6)}.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return archive

def _form_key_ref_map(payload: dict[str, object], field_name: str) -> dict[str, str]:
    """表单 name→key_ref 映射（§3.10 纠错同锚；数组形态拒 CONNECTOR_MANIFEST_INVALID）。"""
    try:
        return normalize_key_ref_map(payload.get(field_name), field_name)
    except ValueError as exc:
        raise CustomCapabilityError(CONNECTOR_MANIFEST_INVALID, str(exc)) from exc


def _form_auth_type(explicit: object, headers_refs: dict[str, str]) -> str:
    """http 认证方式：显式声明优先，缺省由请求头键名推导（connector_normalize 单源）。"""
    if explicit is not None and explicit not in AUTH_TYPES:
        raise CustomCapabilityError(
            CONNECTOR_MANIFEST_INVALID,
            f"auth_type 非法（oauth2 另期）：{explicit!r}")
    return resolve_auth_type(explicit, headers_refs)


def _stage_resources(resources: dict[object, object]) -> dict[str, bytes]:
    """插件自身资源（路径防逃逸＋同级扫描）。"""
    staged: dict[str, bytes] = {}
    for fname, content in resources.items():
        name = str(fname)
        if ".." in PurePosixPath(name).parts:
            raise CustomCapabilityError(
                CAPABILITY_CUSTOM_INVALID, f"资源路径非法：{name!r}")
        data = content if isinstance(content, bytes) else str(content).encode()
        scan_payload(data, name)
        staged[f"resources/{name}"] = data
    return staged


def stage_custom_archive(payload: dict[str, object], kind: str, cid: str, *,
                         data_root: Path,
                         next_version: Callable[[str], str]) -> Path:
    """统一入口：按载荷 method 无关的来源字段装配制品（import 优先 form）。"""
    if isinstance(payload.get("archive_path"), str):
        return _stage_import(payload, kind, cid, data_root, next_version)
    return _stage_form(payload, kind, cid, data_root, next_version)
