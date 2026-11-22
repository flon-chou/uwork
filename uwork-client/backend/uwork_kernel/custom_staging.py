"""自定义能力制品装配（T-b06；§3.12；custom_capability 触 P-1 400 行上限拆出）。

两类来源的制品装配单点：
- import 本地导入——cache/ 白名单校验→三防复验→入口文件检查→凭证明文同级
  扫描→重打包补内核清单（capability.json 缺失时合成，版本取下一版）；
- form 界面创建——skill 生成 SKILL.md／connector 生成 connector.json（只存
  key_ref，§3.10）／plugin 组合组件清单与资源（路径防逃逸）。

产出 zip 落 cache/custom-staging/（同 cache 属性，§1.4），交核心安装器走
阶段机。
"""

from __future__ import annotations

import json
import re
import secrets
import zipfile
from collections.abc import Callable
from pathlib import Path, PurePosixPath

from uwork_kernel.installer_guard import (
    CAPABILITY_MANIFEST_INVALID,
    GuardViolation,
    InstallerGuard,
)

CAPABILITY_POLICY_DENIED = "CAPABILITY_POLICY_DENIED"          # §3.11.1 复用
CAPABILITY_AGENT_CONFIRM_REQUIRED = "CAPABILITY_AGENT_CONFIRM_REQUIRED"
CAPABILITY_CUSTOM_INVALID = "CAPABILITY_CUSTOM_INVALID"
CAPABILITY_CUSTOM_SCAN_REJECTED = "CAPABILITY_CUSTOM_SCAN_REJECTED"


class CustomCapabilityError(Exception):
    """自定义能力域产品错误（code 为登记错误码）。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


_SECRET_PATTERNS = (
    re.compile(rb"sk-[A-Za-z0-9]{16,}"),
    re.compile(rb"(?:api[_-]?key|secret|token|password)\s*[=:]\s*['\"]?[A-Za-z0-9/_+-]{16,}", re.I),
)


def _validated_import(payload: dict[str, object], data_root: Path) -> Path:
    raw = payload.get("archive_path")
    if not isinstance(raw, str) or not raw:
        raise CustomCapabilityError(
            CAPABILITY_CUSTOM_INVALID, "导入载荷缺 archive_path")
    archive = Path(raw).resolve()
    cache_root = (data_root / "cache").resolve()
    if cache_root not in archive.parents or not archive.is_file():
        raise CustomCapabilityError(
            CAPABILITY_CUSTOM_INVALID,
            f"导入制品须位于数据根 cache/ 内：{raw}")
    return archive

def _stage_import(payload: dict[str, object], kind: str, cid: str,
              data_root: Path, next_version: Callable[[str], str]) -> Path:
    archive = _validated_import(payload, data_root)
    try:  # 同级安全扫描（§3.12.3）：三防＋入口文件
        InstallerGuard().verify(archive)
        names = set(zipfile.ZipFile(archive).namelist())
    except GuardViolation as exc:
        raise CustomCapabilityError(exc.code, exc.message) from exc
    entry = {"skill": "SKILL.md", "connector": "connector.json",
             "plugin": "plugin.json"}[kind]
    if entry not in names:
        raise CustomCapabilityError(
            CAPABILITY_MANIFEST_INVALID, f"{kind} 导入制品缺入口文件 {entry}")
    contents: dict[str, bytes] = {}
    with zipfile.ZipFile(archive) as zf:
        for name in zf.namelist():
            data = zf.read(name)
            _scan_payload(data, name)  # 同级安全扫描（§3.12.3）
            contents[name] = data
    # 重打包：补内核清单（capability.json 缺失时按载荷合成，版本取下一版）
    if "capability.json" not in contents:
        display = str(payload.get("display_name") or cid)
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
        manifest: dict[str, object] = {"mcp_type": mcp_type}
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
