"""插件安装七步与软链接（T-b02；US-CLI-41；§3.3.2/§3.4/§3.5/§3.6/§3.8/§3.9）。

七步：校验→解包→逐组件检查（ID＋compat_range：补装/跳过/冲突不阻断）→本体
rename 入 plugins/→建链接（方案 A 相对链接，target 须在数据根内）→写记录→装配
刷新提示。链接：符号链接失败显式 CAPABILITY_LINK_FAILED；Windows junction
失败回退复制＋links.json。组件/本体复用核心阶段机；卸载只删插件目录＋组件改标。
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import shutil
import sqlite3
import sys
import zipfile
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import cast

from uwork_kernel.installer.core import CapabilityInstaller, InstallError
from uwork_kernel.installer.guard import InstallerGuard, satisfies_range, sha256_file
from uwork_kernel.platform.errors import CodeMessageError

CAPABILITY_LINK_FAILED = "CAPABILITY_LINK_FAILED"  # §3.5
CAPABILITY_LINK_ESCAPE = "CAPABILITY_LINK_ESCAPE"  # §3.6①
CAPABILITY_MANIFEST_INVALID = "CAPABILITY_MANIFEST_INVALID"  # §3.17 复用

COMPONENT_KINDS = {"skill": "skills", "connector": "connectors"}
_VERSION_RE = re.compile(r"^\d+(?:\.\d+){0,3}$")
_RANGE_TOKEN_RE = re.compile(r"^(>=|<=|>|<|=)?\s*(" + _VERSION_RE.pattern[1:-1] + r")$")


class PluginInstallError(CodeMessageError):
    """插件域产品错误（code 为登记错误码）。"""


@dataclass(frozen=True)
class ComponentAction:
    capability_id: str
    kind: str
    action: str  # installed | skipped | conflict
    version: str
    required: str | None = None


@dataclass(frozen=True)
class LinkAction:  # type: symlink | junction | copy
    component_id: str
    type: str
    target: str


@dataclass(frozen=True)
class PluginInstallResult:
    plugin_id: str
    version: str
    status: str
    already_installed: bool
    components: tuple[ComponentAction, ...]
    links: tuple[LinkAction, ...] = ()
    conflicts: tuple[dict[str, str], ...] = ()
    degraded: bool = False
    refresh: str = "next_session"  # 第 7 步：下一会话生效

@dataclass(frozen=True)
class UninstallReport:
    plugin_id: str
    kept_components: tuple[str, ...] = ()  # 保留改标的补装组件


class PluginInstaller:
    """插件安装器（复用核心阶段机；设备域为主，域随传入安装器）。"""

    def __init__(self, installer: CapabilityInstaller, *,
                 link_mode: str = "auto",
                 crash_hooks: Mapping[str, Callable[[], None]] | None = None) -> None:
        self.installer = installer
        self.link_mode = link_mode  # auto|symlink|junction|copy（§3.5 验证面）
        self._crash_hooks = crash_hooks or {}
        self._guard = InstallerGuard()

    def install_plugin(self, archive: Path, plugin_id: str, origin: str,
                       *, signature: bytes | None = None,
                       expected_sha256: str | None = None) -> PluginInstallResult:
        # 七步共用一个安装编排：安装前对账只在此触发一次，避免中途清扫本编排的 tmp/ 暂存
        with self.installer.prechecked():
            return self._run_plugin(archive, plugin_id, origin, signature, expected_sha256)

    def _run_plugin(self, archive: Path, plugin_id: str, origin: str, signature: bytes | None,
                    expected_sha256: str | None) -> PluginInstallResult:
        existing = self._plugin_row(plugin_id)
        staging_root = self.installer.data_root / "tmp" / f"plugin-{plugin_id}"
        shutil.rmtree(staging_root, ignore_errors=True)
        staging_root.mkdir(parents=True)
        payload = staging_root / "payload"
        try:  # 第 1/2 步：校验＋三防解包（H-2：marketplace 源 fail-closed 验签）
            report = self._guard.verify(archive, signature=signature,
                                        expected_sha256=expected_sha256,
                                        public_key=self.installer.platform_public_key,
                                        require_signature=origin == "marketplace")
            if not report.ok or report.manifest is None:
                raise PluginInstallError(report.code or "CAPABILITY_ARCHIVE_INVALID",
                                         report.message)
            if report.manifest.capability_id != plugin_id:
                raise PluginInstallError(
                    CAPABILITY_MANIFEST_INVALID, "清单 capability_id 与请求不符："
                    + report.manifest.capability_id)
            # SCENARIO-02：同版本幂等——校验和一致→返回已安装，不重复写
            if existing is not None and report.manifest.version == str(existing["version"]) \
                    and str(existing["status"]) == "installed":
                self._guard.safe_extract(archive, payload)
                if self._directory_matches(payload, str(existing["directory"])):
                    comps = tuple(ComponentAction(c["capability_id"], c["kind"],
                                                  "skipped", c["version"])
                                  for c in self.declared_components(payload))
                    return PluginInstallResult(plugin_id, report.manifest.version,
                                               "installed", True, comps)
            self._guard.safe_extract(archive, payload)
            declared = self.declared_components(payload)
        except InstallError as exc:
            raise PluginInstallError(exc.code, exc.message) from exc
        # 第 3 步：逐组件检查（未装补装/兼容跳过/冲突记录不阻断）
        actions: list[ComponentAction] = []
        conflicts: list[dict[str, str]] = []
        for comp in declared:
            cid, kind = comp["capability_id"], comp["kind"]
            rng = comp.get("compat_range") or comp["version"]
            row = self._component_row(cid)
            if row is not None and satisfies_range(str(row["version"]), rng):
                actions.append(ComponentAction(cid, kind, "skipped",
                                               str(row["version"])))
                continue
            if row is not None:
                conflicts.append({"capability_id": cid, "required": rng,
                                  "installed": str(row["version"])})
                actions.append(ComponentAction(cid, kind, "conflict",
                                               str(row["version"]), rng))
                continue
            self._install_component(payload, comp, plugin_id, signature)
            actions.append(
                ComponentAction(cid, kind, "installed", comp["version"], rng))
        self._crash("after_components")
        # 第 4 步：本体原子 rename 入 plugins/<pid>/（经核心阶段机）
        self._install_body(archive, plugin_id, origin, signature)
        self._crash("after_body")
        # 第 5/6 步：建链接＋写记录（冲突落 conflict、链接落 links_json）
        kinds = {a.capability_id: a.kind for a in actions}
        links, degraded = self._create_links(plugin_id, actions, kinds)
        self._record_plugin(plugin_id, links, conflicts, actions)
        self._crash("after_links")
        shutil.rmtree(staging_root, ignore_errors=True)
        body_row = self._plugin_row(plugin_id)
        version = str(body_row["version"]) if body_row is not None else ""
        return PluginInstallResult(plugin_id, version, "installed", False,
                                   tuple(actions), tuple(links), tuple(conflicts),
                                   degraded)

    def uninstall_plugin(self, plugin_id: str) -> UninstallReport:
        """卸载＝只删插件目录（§3.9）；组件保留改标＋解除引用。"""
        row = self._plugin_row(plugin_id)
        if row is None or str(row["status"]) != "installed":
            raise PluginInstallError("CAPABILITY_NOT_INSTALLED", f"插件未安装：{plugin_id}")
        kept: list[str] = []
        with contextlib.closing(self.installer.db_connect()) as conn:
            conn.row_factory = sqlite3.Row
            comps = conn.execute(
                "SELECT capability_id, origin_ref, references_json FROM"
                " business_capability_install WHERE scope=? AND"
                " origin='plugin_component' AND status!='uninstalled'",
                (self.installer.scope,)).fetchall()
            with conn:
                for comp in comps:
                    refs = json.loads(str(comp["references_json"]))
                    remaining = [r for r in refs if not (
                        r.get("kind") == "plugin" and r.get("ref_id") == plugin_id)]
                    if remaining == refs:
                        continue
                    kept.append(str(comp["capability_id"]))
                    origin_ref = (f"独立安装 · 原由插件 {plugin_id} 补装"
                                  if str(comp["origin_ref"]) == f"plugin:{plugin_id}"
                                  else str(comp["origin_ref"]))
                    conn.execute(
                        "UPDATE business_capability_install SET origin_ref=?,"
                        " references_json=? WHERE capability_id=? AND scope=?",
                        (origin_ref, json.dumps(remaining),
                         str(comp["capability_id"]), self.installer.scope))
        self.installer.uninstall(plugin_id)  # 只删 plugins/<pid>/＋行置 uninstalled
        return UninstallReport(plugin_id, tuple(kept))

    def _crash(self, point: str) -> None:
        hook = self._crash_hooks.get(point)
        if isinstance(hook, type) and issubclass(hook, BaseException):
            raise hook()  # 异常类＝直接抛出（可调用则以抛出等价终止）
        if hook is not None:
            hook()

    def _plugin_row(self, plugin_id: str) -> sqlite3.Row | None:
        return self._active_row(plugin_id)

    def _component_row(self, cid: str) -> sqlite3.Row | None:
        return self._active_row(cid)

    def _active_row(self, cid: str) -> sqlite3.Row | None:
        with contextlib.closing(self.installer.db_connect()) as conn:
            conn.row_factory = sqlite3.Row
            row = conn.execute(
                "SELECT * FROM business_capability_install WHERE scope=? AND"
                " capability_id=? AND status!='uninstalled' AND deleted_at IS NULL",
                (self.installer.scope, cid)).fetchone()
        return None if row is None else cast(sqlite3.Row, row)

    @staticmethod
    def declared_components(payload: Path) -> list[dict[str, str]]:
        """安装与运行装配共用真实组件声明解析，不执行组件代码。"""
        manifest_path = payload / "plugin.json"
        if not manifest_path.is_file():
            raise PluginInstallError(CAPABILITY_MANIFEST_INVALID, "插件缺 plugin.json")
        try:
            raw = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise PluginInstallError(CAPABILITY_MANIFEST_INVALID,
                                     f"plugin.json 不可解析：{exc}") from exc
        # 入口清单可选声明名（V38；与云端 ArtifactScanner 同锚）：存在须非空字符串且 ≤128
        if isinstance(raw, dict) and raw.get("name") is not None:
            name = raw.get("name")
            if not isinstance(name, str) or not name.strip() or len(name.strip()) > 128:
                raise PluginInstallError(
                    CAPABILITY_MANIFEST_INVALID,
                    "plugin.json name 须为非空字符串且不超过 128 字符")
        declared: list[dict[str, str]] = []
        for kind, key in COMPONENT_KINDS.items():
            entries = raw.get(key) if isinstance(raw, dict) else None
            if not isinstance(entries, list):
                raise PluginInstallError(CAPABILITY_MANIFEST_INVALID,
                                         f"plugin.json {key} 须为数组")
            for entry in entries:
                if not isinstance(entry, dict):
                    raise PluginInstallError(CAPABILITY_MANIFEST_INVALID, "组件项须为对象")
                cid, version, src = (entry.get("capability_id"),
                                     entry.get("version"), entry.get("path"))
                if not isinstance(cid, str) or not re.match(r"^[a-z2-7]{12}$", cid):
                    raise PluginInstallError(CAPABILITY_MANIFEST_INVALID,
                                             f"组件 capability_id 非法：{cid!r}")
                if not isinstance(version, str) or not _VERSION_RE.match(version):
                    raise PluginInstallError(CAPABILITY_MANIFEST_INVALID,
                                             f"组件 version 非法：{version!r}")
                if not isinstance(src, str):
                    raise PluginInstallError(CAPABILITY_MANIFEST_INVALID, "组件缺 path")
                parts = PurePosixPath(src).parts
                if not parts or ".." in parts or src.startswith("/"):
                    raise PluginInstallError(CAPABILITY_MANIFEST_INVALID,
                                             f"组件 path 越界：{src!r}")
                declared.append({"capability_id": cid, "kind": kind, "version": version,
                                 "path": src,
                                 "compat_range": str(entry.get("compat_range", version))})
        return declared

    def _install_component(self, payload: Path, comp: dict[str, str], plugin_id: str,
                           signature: bytes | None) -> None:
        """补装：组件目录重打包→核心阶段机（origin=plugin_component，§3.3.2 第 3 步）。"""
        src = payload.joinpath(*PurePosixPath(comp["path"]).parts)
        if not src.is_dir():
            raise PluginInstallError(CAPABILITY_MANIFEST_INVALID,
                                     f"组件目录缺失：{comp['path']!r}")
        archive = (self.installer.data_root / "tmp"
                   / f"component-{comp['capability_id']}.zip")
        with zipfile.ZipFile(archive, "w") as zf:
            for child in sorted(src.rglob("*")):
                if child.is_file():
                    zf.write(child, child.relative_to(src).as_posix())
            zf.writestr("capability.json", json.dumps({
                "capability_id": comp["capability_id"], "kind": comp["kind"],
                "version": comp["version"],
                "display_name": f"{comp['kind']}-{comp['capability_id']}"}))
        self._via_core(archive, comp["capability_id"], "plugin_component",
                       signature, f"plugin:{plugin_id}")

    def _install_body(self, archive: Path, plugin_id: str, origin: str,
                      signature: bytes | None) -> None:
        self._via_core(archive, plugin_id, origin, signature, None)

    def _via_core(self, archive: Path, cid: str, origin: str,
                  signature: bytes | None, origin_ref: str | None) -> None:
        try:
            self.installer.install(archive, cid, origin, signature=signature,
                                   origin_ref=origin_ref)
        except InstallError as exc:
            if exc.code != "CAPABILITY_SAME_VERSION":
                raise PluginInstallError(exc.code, exc.message) from exc

    def _directory_matches(self, staged: Path, installed_relative: str) -> bool:
        """SCENARIO-02 校验和比对（排除安装器自建件）。"""
        installed = self.installer.base_dir / installed_relative
        if not installed.is_dir():
            return False
        own = {"uwork-install.json", "links"}
        staged_files = {p.relative_to(staged).as_posix(): sha256_file(p)
                        for p in staged.rglob("*") if p.is_file()}
        installed_files = {
            p.relative_to(installed).as_posix(): sha256_file(p)
            for p in installed.rglob("*") if p.is_file()
            and p.relative_to(installed).parts[0] not in own}
        return staged_files == installed_files

    def _create_links(self, plugin_id: str, actions: list[ComponentAction],
                      kinds: dict[str, str]) -> tuple[list[LinkAction], bool]:
        base = self.installer.base_dir / "capabilities" / "plugins" / plugin_id
        links_dir = base / "links"
        links_dir.mkdir(parents=True, exist_ok=True)
        entries: list[LinkAction] = []
        degraded = False
        mode = self.link_mode
        if mode == "auto":
            mode = "junction" if sys.platform == "win32" else "symlink"
        for action in actions:
            if action.action == "conflict":
                continue  # 冲突绑定不建链接（版本不满足声明区间）
            kind_dir = COMPONENT_KINDS.get(action.kind)
            if kind_dir is None:
                continue
            target_dir = (self.installer.base_dir / "capabilities" / kind_dir
                          / action.capability_id)
            if not target_dir.is_dir():
                continue
            # §3.6①：target 解析须在数据根内（越界即拒绝）
            resolved = target_dir.resolve()
            if self.installer.data_root.resolve() not in resolved.parents:
                raise PluginInstallError(CAPABILITY_LINK_ESCAPE,
                                         f"链接 target 越出数据根：{resolved}")
            link_path = links_dir / action.capability_id
            relative = os.path.relpath(target_dir, links_dir)
            if link_path.is_symlink() or link_path.is_file():
                link_path.unlink()  # 幂等重建（SCENARIO-02/03 重复链接）
            elif link_path.is_dir() and not link_path.is_symlink():
                shutil.rmtree(link_path)
            link_type, used_copy = self._make_link(link_path, target_dir, relative, mode)
            if used_copy:
                degraded = True
            entries.append(LinkAction(action.capability_id, link_type,
                                      relative.replace(os.sep, "/")))
        return entries, degraded

    def _make_link(self, link_path: Path, target_dir: Path, relative: str,
                   mode: str) -> tuple[str, bool]:
        """按平台建链接；junction 失败回退复制（§3.5）。"""
        if mode == "symlink":
            try:
                os.symlink(relative, link_path)
                return "symlink", False
            except OSError as exc:  # 显式报错不静默降级（§3.5）
                raise PluginInstallError(
                    CAPABILITY_LINK_FAILED, f"符号链接创建失败：{exc}") from exc
        if mode == "junction":
            try:
                import _winapi  # 仅 win32 分支可达

                create_junction: Callable[[str, str], None] = _winapi.CreateJunction  # type: ignore[attr-defined]
                create_junction(str(target_dir), str(link_path))
                return "junction", False
            except (ImportError, OSError):
                pass  # 回退复制＋links.json（§3.5 Windows 失败处理）
        shutil.copytree(target_dir, link_path)  # 复制回退：links/＝副本＋links.json
        manifest = link_path.parent / "links.json"
        mapping: dict[str, dict[str, str]] = (
            json.loads(manifest.read_text(encoding="utf-8"))
            if manifest.is_file() else {})
        mapping[link_path.name] = {"type": "copy", "target": str(target_dir)}
        manifest.write_text(json.dumps(mapping, ensure_ascii=False, indent=1),
                            encoding="utf-8")
        return "copy", True

    def _record_plugin(self, plugin_id: str, links: list[LinkAction],
                       conflicts: list[dict[str, str]], actions: list[ComponentAction]) -> None:
        links_json = [{"component_id": lk.component_id, "type": lk.type,
                       "target": lk.target} for lk in links]
        with contextlib.closing(self.installer.db_connect()) as conn:
            with conn:
                for action in actions:  # 引用登记（§3.9：plugin 引用与组件清单对应）
                    if action.action == "conflict":
                        continue
                    row = conn.execute(
                        "SELECT references_json FROM business_capability_install"
                        " WHERE scope=? AND capability_id=? AND status!='uninstalled'",
                        (self.installer.scope, action.capability_id)).fetchone()
                    if row is None:
                        continue
                    refs = json.loads(str(row[0]))
                    if not any(r.get("kind") == "plugin"
                               and r.get("ref_id") == plugin_id for r in refs):
                        refs.append({"kind": "plugin", "ref_id": plugin_id,
                                     "compat_range": action.required or action.version})
                        conn.execute(
                            "UPDATE business_capability_install SET"
                            " references_json=? WHERE scope=? AND capability_id=?",
                            (json.dumps(refs), self.installer.scope,
                             action.capability_id))
                conn.execute(
                    "UPDATE business_capability_install SET links_json=?, conflict=?"
                    " WHERE scope=? AND capability_id=?", (json.dumps(links_json),
                     json.dumps(conflicts) if conflicts else None,
                     self.installer.scope, plugin_id))


