"""插件标准容器安装与共享提取（§3.20/§3.3.2/§3.8/§3.9）。

七步：校验→解包→共享提取（标准固定位 skills/ 与 mcp.json，确定性组件短 ID，同 ID 兼容
跳过/不兼容冲突不阻断）→本体 rename 入 plugins/→登记组件清单（无链接机器，由标准容器
目录推导）→写安装记录（引用边含 account_id/compat_range，幂等去重）→装配刷新提示。
卸载：删插件目录＋按 account_id 释放引用边＋标孤儿（原件保留、返回 kept/orphaned）
＋清理插件绑定组件状态行（提取组件状态行保留）。组件/本体复用核心阶段机。
"""

from __future__ import annotations

import contextlib
import json
import logging
import shutil
import sqlite3
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import cast

from uwork_kernel.capability.plugin_manifest import (
    CAPABILITY_MANIFEST_INVALID,
    EXTRACTED_KINDS,
    ComponentDecl,
    PluginManifestError,
    component_capability_id,
    discover_components,
)
from uwork_kernel.installer.component_archive import (
    ComponentArchiveError,
    build_component_archive,
)
from uwork_kernel.installer.core import CapabilityInstaller, InstallError
from uwork_kernel.installer.guard import InstallerGuard, satisfies_range, sha256_file
from uwork_kernel.installer.plugin_edges import (
    ComponentClaim,
    InstalledComponentRow,
    derive_plugin_reference_edges,
    resolve_account_id,
)
from uwork_kernel.platform.errors import CodeMessageError

LOGGER = logging.getLogger("uwork_kernel.installer.plugin_installer")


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
class PluginInstallResult:
    plugin_id: str
    version: str
    status: str
    already_installed: bool
    components: tuple[ComponentAction, ...]
    conflicts: tuple[dict[str, str], ...] = ()
    degraded: bool = False
    refresh: str = "next_session"  # 第 7 步：下一会话生效


@dataclass(frozen=True)
class UninstallReport:
    plugin_id: str
    kept_components: tuple[str, ...] = ()  # 仍有引用或用户显式启用，保留
    orphaned_components: tuple[str, ...] = ()  # 无剩余引用且未单独启用，成孤儿


class PluginInstaller:
    """插件安装器（复用核心阶段机；设备域为主，域随传入安装器）。"""

    def __init__(self, installer: CapabilityInstaller, *,
                 crash_hooks: Mapping[str, Callable[[], None]] | None = None) -> None:
        self.installer = installer
        self._crash_hooks = crash_hooks or {}
        self._guard = InstallerGuard()

    def install_plugin(self, archive: Path, plugin_id: str, origin: str,
                       *, signature: bytes | None = None,
                       expected_sha256: str | None = None,
                       origin_ref: str | None = None) -> PluginInstallResult:
        # 七步共用一个安装编排：安装前对账只在此触发一次，避免中途清扫本编排的 tmp/ 暂存
        with self.installer.prechecked():
            return self._run_plugin(
                archive, plugin_id, origin, signature, expected_sha256, origin_ref)

    def _run_plugin(self, archive: Path, plugin_id: str, origin: str, signature: bytes | None,
                    expected_sha256: str | None,
                    origin_ref: str | None = None) -> PluginInstallResult:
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
                    declared = self._declared(payload)
                    comps = tuple(
                        ComponentAction(component_capability_id(d.kind, d.name),
                                        d.kind, "skipped", d.version, d.compat_range)
                        for d in declared)
                    return PluginInstallResult(plugin_id, report.manifest.version,
                                               "installed", True, comps)
            self._guard.safe_extract(archive, payload)
            declared = self._declared(payload)
        except InstallError as exc:
            raise PluginInstallError(exc.code, exc.message) from exc
        except PluginManifestError as exc:
            raise PluginInstallError(exc.code, exc.message) from exc
        # 第 3 步：共享提取（未装提取/版本兼容跳过/不兼容冲突不阻断）
        actions: list[ComponentAction] = []
        conflicts: list[dict[str, str]] = []
        for comp in declared:
            cid = component_capability_id(comp.kind, comp.name)
            rng = comp.compat_range or comp.version
            row = self._component_row(cid)
            if row is not None and satisfies_range(str(row["version"]), rng):
                if str(row["version"]) == comp.version and not self._same_component_content(
                        payload, comp, cid, staging_root,
                        str(row["archive_sha256"] or "")):
                    conflicts.append({"capability_id": cid, "required": rng,
                                      "installed": str(row["version"])})
                    actions.append(ComponentAction(cid, comp.kind, "conflict",
                                                   str(row["version"]), rng))
                    continue
                actions.append(ComponentAction(cid, comp.kind, "skipped",
                                               str(row["version"]), rng))
                continue
            if row is not None:
                conflicts.append({"capability_id": cid, "required": rng,
                                  "installed": str(row["version"])})
                actions.append(ComponentAction(cid, comp.kind, "conflict",
                                               str(row["version"]), rng))
                continue
            self._install_component(payload, comp, cid, plugin_id, staging_root)
            actions.append(ComponentAction(cid, comp.kind, "installed",
                                           comp.version, rng))
        self._crash("after_components")
        # 第 4 步：本体原子 rename 入 plugins/<pid>/（经核心阶段机）
        self._install_body(archive, plugin_id, origin, signature, origin_ref)
        self._crash("after_body")
        # 第 5/6 步：无链接；写引用边（含 account_id）＋冲突记录
        self._record_plugin(plugin_id, conflicts, actions)
        self._crash("after_links")
        shutil.rmtree(staging_root, ignore_errors=True)
        body_row = self._plugin_row(plugin_id)
        version = str(body_row["version"]) if body_row is not None else ""
        return PluginInstallResult(plugin_id, version, "installed", False,
                                   tuple(actions), tuple(conflicts), False)

    def uninstall_plugin(self, plugin_id: str) -> UninstallReport:
        """卸载＝删插件目录＋按 account_id 释放引用边＋标孤儿（§3.9）。"""
        row = self._plugin_row(plugin_id)
        if row is None or str(row["status"]) != "installed":
            raise PluginInstallError("CAPABILITY_NOT_INSTALLED", f"插件未安装：{plugin_id}")
        account_id = self._account_id()
        kept: list[str] = []
        orphaned: list[str] = []
        with contextlib.closing(self.installer.db_connect()) as conn:
            conn.row_factory = sqlite3.Row
            comps = conn.execute(
                "SELECT capability_id, origin_ref, references_json FROM"
                " business_capability_install WHERE scope=? AND"
                " origin='plugin_component' AND status!='uninstalled'",
                (self.installer.scope,)).fetchall()
            with conn:
                for comp in comps:
                    cid = str(comp["capability_id"])
                    refs = json.loads(str(comp["references_json"]))
                    remaining = [r for r in refs if not (
                        r.get("kind") == "plugin" and r.get("ref_id") == plugin_id
                        and r.get("account_id") == account_id)]
                    if remaining == refs:
                        continue
                    origin_ref = (f"独立安装 · 原由插件 {plugin_id} 补装"
                                  if str(comp["origin_ref"]) == f"plugin:{plugin_id}"
                                  else str(comp["origin_ref"]))
                    conn.execute(
                        "UPDATE business_capability_install SET origin_ref=?,"
                        " references_json=? WHERE capability_id=? AND scope=?",
                        (origin_ref, json.dumps(remaining),
                         cid, self.installer.scope))
                    if remaining or self._user_enabled(cid):
                        kept.append(cid)
                    else:
                        orphaned.append(cid)
        self.installer.uninstall(plugin_id)  # 只删 plugins/<pid>/＋行置 uninstalled
        self._cleanup_bound_states(plugin_id)  # DEC-3：绑定组件状态行清理，提取组件保留
        return UninstallReport(plugin_id, tuple(kept), tuple(orphaned))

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
    def _declared(payload: Path) -> list[ComponentDecl]:
        """标准容器组件声明（单源 plugin_manifest；错误统一为插件域产品错误）。"""
        try:
            # 绑定组件（命令/子代理/CLI）随插件本体留存，不参与共享提取
            return [d for d in discover_components(payload) if d.kind in EXTRACTED_KINDS]
        except PluginManifestError as exc:
            raise PluginInstallError(exc.code, exc.message) from exc

    def _same_component_content(self, payload: Path, comp: ComponentDecl, cid: str,
                                staging_root: Path, installed_sha: str) -> bool:
        """同版本内容身份强判据：确定性组件归档 sha256 须与已装记录一致（不覆盖已装）。"""
        if not installed_sha:
            return False
        archive = staging_root / f"compare-{cid}.zip"
        try:
            build_component_archive(payload, comp, cid, archive)
            return sha256_file(archive) == installed_sha
        except ComponentArchiveError as exc:
            raise PluginInstallError(exc.code, exc.message) from exc
        finally:
            archive.unlink(missing_ok=True)

    def _install_component(self, payload: Path, comp: ComponentDecl, cid: str,
                           plugin_id: str, staging_root: Path) -> None:
        """共享提取：确定性组件归档→核心阶段机（origin=plugin_component）。"""
        archive = staging_root / f"component-{cid}.zip"
        archive.parent.mkdir(parents=True, exist_ok=True)
        try:
            build_component_archive(payload, comp, cid, archive)
            # 组件归档由已验签插件 payload 本地合成，origin=plugin_component 非市场源
            self._via_core(archive, cid, "plugin_component",
                           None, f"plugin:{plugin_id}")
        except ComponentArchiveError as exc:
            raise PluginInstallError(exc.code, exc.message) from exc
        finally:
            archive.unlink(missing_ok=True)

    def _install_body(self, archive: Path, plugin_id: str, origin: str,
                      signature: bytes | None, origin_ref: str | None = None) -> None:
        self._via_core(archive, plugin_id, origin, signature, origin_ref)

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
        own = {"uwork-install.json"}
        staged_files = {p.relative_to(staged).as_posix(): sha256_file(p)
                        for p in staged.rglob("*") if p.is_file()}
        installed_files = {
            p.relative_to(installed).as_posix(): sha256_file(p)
            for p in installed.rglob("*") if p.is_file()
            and p.relative_to(installed).parts[0] not in own}
        return staged_files == installed_files

    def _record_plugin(self, plugin_id: str, conflicts: list[dict[str, str]],
                       actions: list[ComponentAction]) -> None:
        account_id = self._account_id()
        claims = [
            ComponentClaim(a.capability_id, a.required or a.version)
            for a in actions
        ]
        with contextlib.closing(self.installer.db_connect()) as conn:
            installed: dict[str, InstalledComponentRow] = {}
            for claim in claims:
                row = conn.execute(
                    "SELECT version, references_json FROM business_capability_install"
                    " WHERE scope=? AND capability_id=? AND status!='uninstalled'",
                    (self.installer.scope, claim.capability_id)).fetchone()
                if row is None:
                    continue
                try:
                    refs = json.loads(str(row[1]))
                except ValueError:
                    refs = []
                installed[claim.capability_id] = InstalledComponentRow(
                    str(row[0]), refs if isinstance(refs, list) else [])
            updates = derive_plugin_reference_edges(
                plugin_id=plugin_id, account_id=account_id, claims=claims,
                installed=installed, conflicts=conflicts)
            with conn:
                for update in updates:
                    conn.execute(
                        "UPDATE business_capability_install SET references_json=?"
                        " WHERE scope=? AND capability_id=?",
                        (json.dumps(update.references), self.installer.scope,
                         update.capability_id))
                conn.execute(
                    "UPDATE business_capability_install SET conflict=?"
                    " WHERE scope=? AND capability_id=?",
                    (json.dumps(conflicts) if conflicts else None,
                     self.installer.scope, plugin_id))

    def _account_id(self) -> str:
        account_dir = self.installer.account_dir
        if account_dir is not None:
            return account_dir.name
        with contextlib.closing(self.installer.db_connect()) as conn:
            return resolve_account_id(conn, self.installer.data_root, "")

    def _user_enabled(self, capability_id: str) -> bool:
        """用户是否单独显式启用（source='user' 且 enabled=1；无状态库＝未知按未启用）。"""
        account_dir = self.installer.account_dir
        if account_dir is None:
            return False
        db = account_dir / "platform.db"
        if not db.is_file():
            return False
        try:
            with contextlib.closing(sqlite3.connect(db)) as conn:
                row = conn.execute(
                    "SELECT enabled, source FROM business_capability_state"
                    " WHERE capability_id=?", (capability_id,)).fetchone()
        except sqlite3.Error:
            return False
        return row is not None and int(row[0]) == 1 and str(row[1]) == "user"

    def _cleanup_bound_states(self, plugin_id: str) -> None:
        """DEC-3：卸载清理插件绑定组件状态行（`plugin:<pid>:*`），提取组件状态行保留。"""
        account_dir = self.installer.account_dir
        if account_dir is None:
            return
        db = account_dir / "platform.db"
        if not db.is_file():
            return
        try:
            with contextlib.closing(sqlite3.connect(db)) as conn:
                with conn:
                    conn.execute(
                        "DELETE FROM business_capability_state WHERE capability_id LIKE ?",
                        (f"plugin:{plugin_id}:%",))
        except sqlite3.Error as exc:
            LOGGER.warning("插件绑定组件状态清理失败（%s）：%s", plugin_id,
                           type(exc).__name__)
