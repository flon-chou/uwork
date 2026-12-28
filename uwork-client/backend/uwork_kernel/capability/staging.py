"""自定义能力制品装配（T-b06；§3.12；custom_capability 触 P-1 400 行上限拆出）。

import 本地导入：cache/ 白名单（文件或目录）→目录归一为 staging zip→三防
（InstallerGuard）→解析单源 parse_import_manifest（kind/display_name/
entries/authorization）→凭证明文扫描→重打包补内核清单（capability.json 缺失
时合成）。form 界面创建：skill 生成 SKILL.md／connector 生成 connector.json
（只存 key_ref，§3.10）／plugin 组合组件清单与资源（路径防逃逸）。解析单源
（C1，2026-12-06）：zip 与目录同治，预览端点与 _stage_import 共消费，主进程
仅传输暂存零解析；产出 zip 落 cache/custom-staging/（§1.4），交安装器走阶段机。
"""

from __future__ import annotations

import json
import os
import re
import secrets
import zipfile
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import cast

from uwork_kernel.installer.guard import (
    CAPABILITY_ARCHIVE_INVALID,
    CAPABILITY_MANIFEST_INVALID,
    CAPABILITY_MANIFEST_MISSING,
    CAPABILITY_SYMLINK_FOUND,
    InstallerGuard,
)
from uwork_kernel.platform.errors import CodeMessageError

CAPABILITY_POLICY_DENIED = "CAPABILITY_POLICY_DENIED"          # §3.11.1 复用
CAPABILITY_CONFIRM_REQUIRED = "CAPABILITY_CONFIRM_REQUIRED"
CAPABILITY_CUSTOM_INVALID = "CAPABILITY_CUSTOM_INVALID"
CAPABILITY_CUSTOM_SCAN_REJECTED = "CAPABILITY_CUSTOM_SCAN_REJECTED"

_ENTRY_KINDS = {"SKILL.md": "skill", "connector.json": "connector", "plugin.json": "plugin"}
# 导入制品常规不带内核清单（装配时按载荷合成），仅该拒绝码放行三防之外
_GUARD_TOLERATED_CODES = frozenset({CAPABILITY_MANIFEST_MISSING})


class CustomCapabilityError(CodeMessageError):
    """自定义能力域产品错误（code 为登记错误码）。"""


@dataclass(frozen=True)
class ImportManifest:
    """导入解析结论（预览端点投影面；只含声明字段，零制品正文）。"""

    kind: str
    display_name: str
    entries: tuple[str, ...]
    authorization: tuple[dict[str, object], ...]


_SECRET_PATTERNS = (
    re.compile(rb"sk-[A-Za-z0-9]{16,}"),
    re.compile(rb"(?:api[_-]?key|secret|token|password)\s*[=:]\s*['\"]?[A-Za-z0-9/_+-]{16,}", re.I),
)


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
    """导入解析单源（zip 与目录同治）：kind 按根级入口文件判定，零正文披露。"""
    if archive.is_dir():
        entries = tuple(sorted(path.relative_to(archive).as_posix()
                               for path in archive.rglob("*") if path.is_file()))
    else:
        with zipfile.ZipFile(archive) as zf:
            entries = tuple(sorted(n for n in zf.namelist() if not n.endswith("/")))
    roots = [name for name in _ENTRY_KINDS if name in entries]
    if len(roots) != 1:
        raise CustomCapabilityError(
            CAPABILITY_MANIFEST_INVALID,
            "导入制品须恰含一个根级入口文件（SKILL.md/connector.json/plugin.json）")
    names = roots + (["capability.json"] if "capability.json" in entries else [])
    if archive.is_dir():
        contents = {name: (archive / name).read_bytes() for name in names}
    else:
        with zipfile.ZipFile(archive) as zf:
            contents = {name: zf.read(name) for name in names}
    kind = _ENTRY_KINDS[roots[0]]
    display = _display_name(archive, kind, contents)
    return ImportManifest(kind, display, entries,
                          _authorization(kind, contents, entries, display))


def _display_name(archive: Path, kind: str, contents: dict[str, bytes]) -> str:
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
        name = _skill_frontmatter(
            contents["SKILL.md"].decode("utf-8", "replace")).get("name")
        if name:
            return name[:100]
    return archive.stem[:100] or archive.name[:100]


def _skill_frontmatter(text: str) -> dict[str, str]:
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


def _json_object(data: bytes, label: str) -> dict[str, object]:
    try:
        raw = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise CustomCapabilityError(
            CAPABILITY_MANIFEST_INVALID, f"{label} 不可解析：{exc}") from None
    if not isinstance(raw, dict):
        raise CustomCapabilityError(CAPABILITY_MANIFEST_INVALID, f"{label} 须为对象")
    return cast("dict[str, object]", raw)


def _authorization(kind: str, contents: dict[str, bytes], entries: tuple[str, ...],
                   display: str) -> tuple[dict[str, object], ...]:
    """授权披露逐项要素（R7）：只投影声明字段，零制品正文。"""
    if kind == "skill":
        front = _skill_frontmatter(contents["SKILL.md"].decode("utf-8", "replace"))
        return (
            {"label": "技能名称", "values": [front.get("name") or display]},
            {"label": "描述",
             "values": [front["description"]] if front.get("description") else []},
            {"label": "入口文件", "values": ["SKILL.md"]},
            {"label": "资源清单",
             "values": [n for n in entries if n not in ("SKILL.md", "capability.json")]},
        )
    if kind == "connector":
        return tuple(_connector_items(
            _json_object(contents["connector.json"], "connector.json")))
    return ({"label": "组件绑定", "values": _plugin_bindings(
        _json_object(contents["plugin.json"], "plugin.json"))},)


def _connector_items(payload: dict[str, object]) -> list[dict[str, object]]:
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
    env_refs = payload.get("env_key_refs")
    key_names = [str(key) for key in env_refs] if isinstance(env_refs, dict) else []
    key_ref = payload.get("key_ref")
    if isinstance(key_ref, str) and key_ref.strip():
        key_names.append(key_ref)
    if key_names:
        items.append({"label": "凭证键", "values": sorted(set(key_names))})
    return items


def _plugin_bindings(payload: dict[str, object]) -> list[str]:
    bindings: list[str] = []
    for group, default_kind in (("skills", "skill"), ("connectors", "connector")):
        items = payload.get(group)
        for item in items if isinstance(items, list) else []:
            if isinstance(item, dict):
                bindings.append(
                    f"{item.get('kind', default_kind)}:{item.get('capability_id', '?')}"
                    f"@{item.get('version', '?')}")
    return bindings


def _stage_import(payload: dict[str, object], kind: str, cid: str,
                  data_root: Path, next_version: Callable[[str], str]) -> Path:
    archive = validated_import_path(payload, data_root)
    normalized, manifest = scan_import_archive(archive, data_root=data_root)
    if manifest.kind != kind:  # kind 单源＝制品入口判定，载荷不符即拒（防预览与落盘不一致）
        raise CustomCapabilityError(
            CAPABILITY_MANIFEST_INVALID,
            f"载荷种类与导入制品不符：{kind}≠{manifest.kind}")
    try:
        contents: dict[str, bytes] = {}
        with zipfile.ZipFile(normalized) as zf:
            for name in zf.namelist():
                if not name.endswith("/"):
                    contents[name] = zf.read(name)
                    _scan_payload(contents[name], name)  # 同级安全扫描（§3.12.3）
    finally:
        if normalized != archive:  # 目录归一临时 zip 即时清理
            normalized.unlink(missing_ok=True)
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
            zf.writestr(name, data)
    return repacked

def _stage_form(payload: dict[str, object], kind: str, cid: str,
             data_root: Path, next_version: Callable[[str], str]) -> Path:
    display = payload.get("display_name")
    if not isinstance(display, str) or not 1 <= len(display.strip()) <= 100:
        raise CustomCapabilityError(
            CAPABILITY_CUSTOM_INVALID, "display_name 须为 1~100 字符")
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
        env_refs = payload.get("env_key_refs")
        if isinstance(env_refs, dict):  # 只存 key_ref（§3.10）
            manifest["env_key_refs"] = {
                str(k): str(v) for k, v in env_refs.items()}
        permissions = payload.get("permissions")
        if isinstance(permissions, list):
            manifest["permissions"] = [str(p) for p in permissions]
        files["connector.json"] = json.dumps(
            manifest, ensure_ascii=False, indent=1).encode()
    else:  # plugin：组合已装/随包组件＋资源 → 插件七步
        components = payload.get("components")
        if not isinstance(components, list):
            raise CustomCapabilityError(
                CAPABILITY_CUSTOM_INVALID, "插件组合缺 components 数组")
        skills: list[dict[str, object]] = []
        connectors: list[dict[str, object]] = []
        for comp in components:
            if not isinstance(comp, dict):
                raise CustomCapabilityError(
                    CAPABILITY_CUSTOM_INVALID, "组件项须为对象")
            comp_cid = comp.get("capability_id")
            version = comp.get("version")
            if not isinstance(comp_cid, str) or not isinstance(version, str):
                raise CustomCapabilityError(
                    CAPABILITY_CUSTOM_INVALID, "组件缺 capability_id/version")
            entry = {
                "capability_id": comp_cid, "kind": comp.get("kind", "skill"),
                "version": version,
                "compat_range": str(comp.get("compat_range", version)),
                "path": f"{comp.get('kind', 'skill')}s/{comp_cid}",
            }
            (skills if entry["kind"] == "skill" else connectors).append(entry)
            payload_files = comp.get("files")
            if isinstance(payload_files, dict):
                base = str(entry["path"])
                marker = "SKILL.md" if entry["kind"] == "skill" else "connector.json"
                files[f"{base}/capability.json"] = json.dumps({
                    "capability_id": comp_cid, "kind": entry["kind"],
                    "version": version,
                    "display_name": comp.get("display_name", comp_cid)},
                    ensure_ascii=False).encode()
                files[f"{base}/{marker}"] = str(
                    payload_files.get(marker, "")).encode()
        files["plugin.json"] = json.dumps(
            {"skills": skills, "connectors": connectors},
            ensure_ascii=False).encode()
        resources = payload.get("resources")
        if isinstance(resources, dict):
            files.update(_stage_resources(resources))
    for data in files.values():
        _scan_payload(data, "form payload")
    files["capability.json"] = json.dumps({
        "capability_id": cid, "kind": kind,
        "version": next_version(cid),
        "display_name": display.strip()}, ensure_ascii=False).encode()
    staging = data_root / "cache" / "custom-staging"
    staging.mkdir(parents=True, exist_ok=True)
    archive = staging / f"form-{secrets.token_hex(6)}.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return archive

def _stage_resources(resources: dict[object, object]) -> dict[str, bytes]:
    """插件自身资源（路径防逃逸＋同级扫描）。"""
    staged: dict[str, bytes] = {}
    for fname, content in resources.items():
        name = str(fname)
        if ".." in PurePosixPath(name).parts:
            raise CustomCapabilityError(
                CAPABILITY_CUSTOM_INVALID, f"资源路径非法：{name!r}")
        data = content if isinstance(content, bytes) else str(content).encode()
        _scan_payload(data, name)
        staged[f"resources/{name}"] = data
    return staged


def _scan_payload(data: bytes, label: str) -> None:
    """同级安全扫描（§3.12.3）：凭证明文模式拒（§3.10 红线前置）。"""
    for pattern in _SECRET_PATTERNS:
        if pattern.search(data):
            raise CustomCapabilityError(
                CAPABILITY_CUSTOM_SCAN_REJECTED,
                f"安全扫描拒：{label} 含疑似凭证明文（§3.10 红线前置）")


def stage_custom_archive(payload: dict[str, object], kind: str, cid: str, *,
                         data_root: Path,
                         next_version: Callable[[str], str]) -> Path:
    """统一入口：按载荷 method 无关的来源字段装配制品（import 优先 form）。"""
    if isinstance(payload.get("archive_path"), str):
        return _stage_import(payload, kind, cid, data_root, next_version)
    return _stage_form(payload, kind, cid, data_root, next_version)
