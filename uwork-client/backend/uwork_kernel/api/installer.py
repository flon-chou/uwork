"""能力安装域 HTTP 面（T-b01；§3.18 内核本地端点登记）。

installer_core 触 P-1 单文件 400 行上限后按裁定拆出：端点层与只读视图在此，
阶段机/切换留在 installer_core。基座端点：GET /v1/capabilities、POST
/v1/capabilities/install、POST /v1/capabilities/{id}/uninstall、GET
/v1/capabilities/operations（enable/disable 随 T-b04 扩展本路由；custom 与
import/preview 端点按 P-1 先例拆至 custom_api，
2026-12-06）。制品下载由客户端主进程编排入数据根
cache/ 后交内核（§3.18 语义的实现分工）。技能面无装配与撤销动作（§3.2.1）：
安装、卸载只改安装记录，技能下一轮按自持技能目录的有效集生效；连接器与插件变更
触发连接器同步。安装路径统一走 ``PluginInstaller``（插件）与核心阶段机（技能/连接器），市场与
自定义不分叉（§3.3.2）。C7（2026-12-04）：新增已安装详情端点，内容一律读本地
安装目录，不依赖云端可达。
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import NoReturn, cast

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.capability.assembly import RuntimeAssembly
from uwork_kernel.capability.installed import (
    CAPABILITY_REFERENCE_UNAVAILABLE,
    builtin_skill_rows,
    installed_detail_view,
    list_installed_view,
)
from uwork_kernel.capability.state import INSTALL_DEFAULT, CapabilityStateStore
from uwork_kernel.installer.core import (
    CAPABILITY_ARCHIVE_LOCATION_INVALID,
    CAPABILITY_INSTALL_SWITCH_FAILED,
    CAPABILITY_NOT_INSTALLED,
    CAPABILITY_OPERATION_IN_PROGRESS,
    CAPABILITY_SAME_VERSION,
    CapabilityInstaller,
    InstallError,
)
from uwork_kernel.installer.guard import (
    CAPABILITY_MANIFEST_INVALID,
    CAPABILITY_SIGNATURE_REQUIRED,
    GuardViolation,
    InstallerGuard,
)
from uwork_kernel.installer.plugin_installer import PluginInstaller, PluginInstallError
from uwork_kernel.installer.recover import reconcile
from uwork_kernel.installer.views import list_operations_view, uninstall_impact_view


class InstallPayload(BaseModel):
    """§3.18 install 请求体（signature?：marketplace 源必填，H-2 裁定）。"""

    capability_id: str
    version: str | None = None
    archive_path: str
    archive_sha256: str | None = None
    signature: str | None = None  # Ed25519 签名 base64（市场源必填）
    origin: str = "marketplace"
    scope: str = "device"


@dataclass(frozen=True)
class _Installed:
    """安装完成事实（两条安装路径归一，供端点响应与启停初始化共用）。"""

    install_id: str
    capability_id: str
    kind: str
    version: str
    origin: str
    status: str
    directory: str
    archive_sha256: str
    initialized_ids: tuple[str, ...]


_STATUS_BY_CODE: dict[str, int] = {
    CAPABILITY_SAME_VERSION: 409,
    CAPABILITY_OPERATION_IN_PROGRESS: 409,
    CAPABILITY_NOT_INSTALLED: 404,
    CAPABILITY_ARCHIVE_LOCATION_INVALID: 422,
    CAPABILITY_SIGNATURE_REQUIRED: 422,
    CAPABILITY_INSTALL_SWITCH_FAILED: 500,
    CAPABILITY_REFERENCE_UNAVAILABLE: 409,  # C7 详情：安装实体不可用（§3.9 登记码复用）
}


def _raise_install_error(exc: InstallError) -> NoReturn:
    raise HTTPException(
        status_code=_STATUS_BY_CODE.get(exc.code, 422),
        detail={"code": exc.code, "message": exc.message},
    ) from exc


def _installed_row(installer: CapabilityInstaller, capability_id: str) -> sqlite3.Row | None:
    with contextlib.closing(installer.db_connect()) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT * FROM business_capability_install WHERE scope=? AND capability_id=?"
            " AND status!='uninstalled' AND deleted_at IS NULL",
            (installer.scope, capability_id),
        ).fetchone()
    return None if row is None else cast(sqlite3.Row, row)


def build_installer_router(
    data_root: Path,
    *,
    account_dir: Path | None = None,
    platform_public_key: bytes | None = None,
    before_install: Callable[[], None] | None = None,
    state: CapabilityStateStore | None = None,
    runtime: RuntimeAssembly | None = None,
    mutation_lock: asyncio.Lock | None = None,
) -> APIRouter:
    """泳道 b 能力安装路由（§3.18 登记；账号运行时挂接，票据鉴权复用壳层）。

    M2：安装/卸载与启停共享账号级变更锁（app 注入同一把），锁内复核启停状态再装配。
    """

    if before_install is None:
        def before_install() -> None:  # §3.7：每次安装前对账（默认接线；M-5 双库）
            reconcile(data_root, account_dir)

    installers: dict[str, CapabilityInstaller] = {
        "device": CapabilityInstaller(
            data_root,
            account_dir=account_dir,
            platform_public_key=platform_public_key,
            before_install=before_install,
        )
    }
    if account_dir is not None:
        installers["account"] = CapabilityInstaller(
            data_root,
            scope="account",
            account_dir=account_dir,
            platform_public_key=platform_public_key,
            before_install=before_install,
        )
    router = APIRouter()
    lock = mutation_lock if mutation_lock is not None else asyncio.Lock()

    def _installer(scope: str) -> CapabilityInstaller:
        installer = installers.get(scope)
        if installer is None:
            raise HTTPException(
                status_code=422, detail={"message": f"账号运行时未就绪，scope={scope}"}
            )
        return installer

    def _scope_names(scope: str | None) -> list[str]:
        """未指定 scope 时读面聚合 device+account（账号运行时未就绪只读 device）。"""
        if scope is not None:
            _installer(scope)
            return [scope]
        return ["device", "account"] if "account" in installers else ["device"]

    def _resolve_installer(
        capability_id: str, scope: str | None
    ) -> CapabilityInstaller:
        """跨域定位安装行（显式 scope 单域；默认 device 优先）。"""
        for name in _scope_names(scope):
            installer = _installer(name)
            if _installed_row(installer, capability_id) is not None:
                return installer
        _raise_install_error(
            InstallError(CAPABILITY_NOT_INSTALLED, f"能力未安装：{capability_id}")
        )

    def _validated_archive(payload: InstallPayload) -> Path:
        # 制品路径白名单：仅数据根 cache/ 内（§1.4 cache 属性；防任意路径安装）
        cache_root = (data_root / "cache").resolve()
        archive = Path(payload.archive_path).resolve()
        if cache_root not in archive.parents:
            raise InstallError(
                CAPABILITY_ARCHIVE_LOCATION_INVALID,
                f"制品路径须位于数据根 cache/ 内：{payload.archive_path}",
            )
        return archive

    def _signature_of(payload: InstallPayload) -> bytes | None:
        # H-2：marketplace 源必带 signature（base64；非法 base64 按缺签拒）
        if payload.signature is None:
            return None
        try:
            return base64.b64decode(payload.signature, validate=True)
        except ValueError:
            raise InstallError(
                CAPABILITY_SIGNATURE_REQUIRED, "制品签名不是合法 base64") from None

    def _install(payload: InstallPayload, archive: Path) -> _Installed:
        """安装单源：插件走 PluginInstaller 七步，技能/连接器走核心阶段机。"""
        installer = _installer(payload.scope)
        try:
            peeked = InstallerGuard().peek_manifest(archive)
        except GuardViolation as exc:  # 清单不可读按登记码上抛（不落盘）
            raise InstallError(exc.code, exc.message) from exc
        if peeked.capability_id != payload.capability_id:
            raise InstallError(
                CAPABILITY_MANIFEST_INVALID,
                f"清单 capability_id 与请求不符：{peeked.capability_id}≠{payload.capability_id}",
            )
        if peeked.kind != "plugin":
            result = installer.install(
                archive,
                payload.capability_id,
                payload.origin,
                expected_sha256=payload.archive_sha256,
                signature=_signature_of(payload),
            )
            return _Installed(
                result.install_id, result.capability_id, result.kind, result.version,
                result.origin, result.status, result.directory, result.archive_sha256,
                (result.capability_id,),
            )
        plugin = PluginInstaller(installer).install_plugin(
            archive, payload.capability_id, payload.origin,
            signature=_signature_of(payload),
            expected_sha256=payload.archive_sha256,
        )
        row = _installed_row(installer, payload.capability_id)
        directory = str(installer.base_dir / str(row["directory"])) if row else ""
        return _Installed(
            str(row["id"]) if row else "", plugin.plugin_id, "plugin", plugin.version,
            payload.origin, plugin.status, directory, payload.archive_sha256 or "",
            (plugin.plugin_id, *(a.capability_id for a in plugin.components)),
        )

    @router.get("/v1/capabilities")
    def list_capabilities(scope: str | None = None) -> dict[str, object]:
        rows: list[dict[str, object]] = []
        for name in _scope_names(scope):
            rows.extend(list_installed_view(_installer(name)))
        rows.extend(builtin_skill_rows())
        for row in rows:
            # 无状态表（无账号上下文）＝未初始化＝已安装即启用（§3.11.1）
            cid = str(row["capability_id"])
            row["enabled"] = True if state is None else state.is_enabled(cid)
        return {"capabilities": rows}

    @router.post("/v1/capabilities/install")
    async def install_capability(payload: InstallPayload) -> dict[str, object]:
        # M2：账号级变更锁——与启停/卸载串行；锁内复核启停状态再装配
        async with lock:
            try:
                archive = _validated_archive(payload)
                installed = _install(payload, archive)
                if payload.version is not None and payload.version != installed.version:
                    raise InstallError(
                        CAPABILITY_MANIFEST_INVALID,
                        f"制品版本与请求不符：{installed.version}≠{payload.version}",
                    )
            except (InstallError, PluginInstallError) as exc:
                _raise_install_error(InstallError(exc.code, exc.message))
            # 首次安装默认启用：仅无行时幂等插入 enabled=1，不覆盖既有显式停用（§3.11.1）
            if state is not None:
                state.initialize_many(list(installed.initialized_ids), source=INSTALL_DEFAULT)
            # 技能下一轮按自持目录有效集生效；连接器与插件变更触发连接器同步（§3.2.1/§3.2.2）
            if runtime is not None and installed.kind != "skill":
                await runtime.apply_connectors()
            return {
                "install_id": installed.install_id,
                "capability_id": installed.capability_id,
                "kind": installed.kind,
                "version": installed.version,
                "origin": installed.origin,
                "status": installed.status,
                "directory": installed.directory,
                "archive_sha256": installed.archive_sha256,
            }

    @router.post("/v1/capabilities/{capability_id}/uninstall")
    async def uninstall_capability(
        capability_id: str, scope: str | None = None
    ) -> dict[str, object]:
        async with lock:
            installer = _resolve_installer(capability_id, scope)
            try:
                impact = uninstall_impact_view(installer, capability_id)  # 卸载前校验影响面
                row = _installed_row(installer, capability_id)
                if row is None:
                    raise InstallError(CAPABILITY_NOT_INSTALLED, f"能力未安装：{capability_id}")
                kind = str(row["kind"])
                kept: list[str] = []
                orphaned: list[str] = []
                if kind == "plugin":
                    report = PluginInstaller(installer).uninstall_plugin(capability_id)
                    kept, orphaned = list(report.kept_components), list(report.orphaned_components)
                else:
                    installer.uninstall(capability_id)
            except (InstallError, PluginInstallError) as exc:
                _raise_install_error(InstallError(exc.code, exc.message))
            # 技能副本随下一轮自持目录对账删除（§3.2.1）；连接器与插件变更触发连接器同步
            if runtime is not None and kind != "skill":
                await runtime.apply_connectors()
            # 卸载不删提取组件启停状态行（§3.11.1）；插件绑定组件状态行由 uninstall_plugin 清理
            return {
                "install_id": str(row["id"]),
                "capability_id": capability_id,
                "status": "uninstalled",
                "impact": impact,
                "kept_components": kept,
                "orphaned_components": orphaned,
            }

    @router.get("/v1/capabilities/operations")
    def list_operations(scope: str | None = None) -> dict[str, object]:
        operations: list[dict[str, object]] = []
        for name in _scope_names(scope):
            operations.extend(
                {**row, "scope": name} for row in list_operations_view(_installer(name)))
        return {"operations": operations}

    @router.get("/v1/capabilities/{capability_id}/detail")
    def capability_detail(capability_id: str, scope: str | None = None) -> dict[str, object]:
        """C7：已安装详情（事实＋入口内容＋凭证键态＋组件；读本地安装目录）。"""
        installer = _resolve_installer(capability_id, scope)
        try:
            return installed_detail_view(installer, capability_id)
        except InstallError as exc:
            _raise_install_error(exc)

    return router
