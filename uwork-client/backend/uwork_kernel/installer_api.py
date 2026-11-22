"""能力安装域 HTTP 面（T-b01；§3.18 内核本地端点登记）。

installer_core 触 P-1 单文件 400 行上限后按裁定拆出：端点层与只读视图在此，
阶段机/切换留在 installer_core。基座端点：GET /v1/capabilities、POST
/v1/capabilities/install、POST /v1/capabilities/{id}/uninstall、GET
/v1/capabilities/operations（enable/disable 随 T-b04、custom 随 T-b06、
migration 随 T-b09 扩展本路由）。制品下载由客户端主进程编排入数据根
cache/ 后交内核（§3.18 语义的实现分工）。
"""

from __future__ import annotations

import contextlib
import json
import sqlite3
from collections.abc import Callable
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.installer_core import (
    CAPABILITY_ARCHIVE_LOCATION_INVALID,
    CAPABILITY_INSTALL_SWITCH_FAILED,
    CAPABILITY_NOT_INSTALLED,
    CAPABILITY_OPERATION_IN_PROGRESS,
    CAPABILITY_SAME_VERSION,
    CapabilityInstaller,
    InstallError,
)
from uwork_kernel.installer_guard import CAPABILITY_MANIFEST_INVALID
from uwork_kernel.installer_recover import reconcile


class InstallPayload(BaseModel):
    """§3.18 install 请求体。"""

    capability_id: str
    version: str | None = None
    archive_path: str
    archive_sha256: str | None = None
    origin: str = "marketplace"
    scope: str = "device"


_STATUS_BY_CODE: dict[str, int] = {
    CAPABILITY_SAME_VERSION: 409,
    CAPABILITY_OPERATION_IN_PROGRESS: 409,
    CAPABILITY_NOT_INSTALLED: 404,
    CAPABILITY_ARCHIVE_LOCATION_INVALID: 422,
    CAPABILITY_INSTALL_SWITCH_FAILED: 500,
}


def _raise_install_error(exc: InstallError) -> None:
    raise HTTPException(
        status_code=_STATUS_BY_CODE.get(exc.code, 422),
        detail={"code": exc.code, "message": exc.message},
    ) from exc


def list_installed_view(installer: CapabilityInstaller) -> list[dict[str, object]]:
    """本地安装清单视图（§3.18 GET /v1/capabilities）。"""
    with contextlib.closing(installer.db_connect()) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT capability_id, kind, version, origin, status, directory,"
            " archive_sha256, conflict, links_json, references_json, installed_at"
            " FROM business_capability_install"
            " WHERE scope=? AND status!='uninstalled' AND deleted_at IS NULL"
            " ORDER BY installed_at",
            (installer.scope,),
        ).fetchall()
    return [
        {
            "capability_id": str(r["capability_id"]),
            "kind": str(r["kind"]),
            "version": str(r["version"]),
            "origin": str(r["origin"]),
            "status": str(r["status"]),
            "directory": str(installer.base_dir / str(r["directory"])),
            "archive_sha256": str(r["archive_sha256"]),
            "conflict": r["conflict"],
            "links": json.loads(str(r["links_json"])),
            "references": json.loads(str(r["references_json"])),
            "installed_at": str(r["installed_at"]),
        }
        for r in rows
    ]


def list_operations_view(installer: CapabilityInstaller) -> list[dict[str, object]]:
    """安装操作对账视图（§3.18 GET /v1/capabilities/operations；§3.7 恢复状态面）。"""
    with contextlib.closing(installer.db_connect()) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT id, capability_id, operation_type, stage, target_version,"
            " previous_version, target_path, staging_path, backup_path, error,"
            " created_at, updated_at, finished_at"
            " FROM business_capability_install_operation"
            " WHERE scope=? ORDER BY created_at",
            (installer.scope,),
        ).fetchall()
    return [
        {
            "id": str(r["id"]),
            "capability_id": str(r["capability_id"]),
            "operation_type": str(r["operation_type"]),
            "stage": str(r["stage"]),
            "target_version": str(r["target_version"]),
            "previous_version": r["previous_version"],
            "target_path": str(r["target_path"]),
            "staging_path": str(r["staging_path"]),
            "backup_path": r["backup_path"],
            "error": r["error"],
            "created_at": str(r["created_at"]),
            "updated_at": str(r["updated_at"]),
            "finished_at": r["finished_at"],
        }
        for r in rows
    ]


def build_installer_router(
    data_root: Path,
    *,
    account_dir: Path | None = None,
    platform_public_key: bytes | None = None,
    before_install: Callable[[], None] | None = None,
) -> APIRouter:
    """泳道 b 能力安装路由（§3.18 登记；账号运行时挂接，票据鉴权复用壳层）。"""

    if before_install is None:
        def before_install() -> None:  # §3.7：每次安装前对账（默认接线）
            reconcile(data_root)

    installers: dict[str, CapabilityInstaller] = {
        "device": CapabilityInstaller(
            data_root, platform_public_key=platform_public_key, before_install=before_install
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

    def _installer(scope: str) -> CapabilityInstaller:
        installer = installers.get(scope)
        if installer is None:
            raise HTTPException(
                status_code=422, detail={"message": f"账号运行时未就绪，scope={scope}"}
            )
        return installer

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

    @router.get("/v1/capabilities")
    def list_capabilities(scope: str = "device") -> dict[str, object]:
        return {"capabilities": list_installed_view(_installer(scope))}

    @router.post("/v1/capabilities/install")
    def install_capability(payload: InstallPayload) -> dict[str, object]:
        try:
            archive = _validated_archive(payload)
            result = _installer(payload.scope).install(
                archive,
                payload.capability_id,
                payload.origin,
                expected_sha256=payload.archive_sha256,
            )
            if payload.version is not None and payload.version != result.version:
                raise InstallError(
                    CAPABILITY_MANIFEST_INVALID,
                    f"制品版本与请求不符：{result.version}≠{payload.version}",
                )
        except InstallError as exc:
            _raise_install_error(exc)
        return {
            "install_id": result.install_id,
            "capability_id": result.capability_id,
            "kind": result.kind,
            "version": result.version,
            "origin": result.origin,
            "status": result.status,
            "directory": result.directory,
            "archive_sha256": result.archive_sha256,
        }

    @router.post("/v1/capabilities/{capability_id}/uninstall")
    def uninstall_capability(capability_id: str, scope: str = "device") -> dict[str, object]:
        try:
            result = _installer(scope).uninstall(capability_id)
        except InstallError as exc:
            _raise_install_error(exc)
        return {
            "install_id": result.install_id,
            "capability_id": result.capability_id,
            "status": result.status,
        }

    @router.get("/v1/capabilities/operations")
    def list_operations(scope: str = "device") -> dict[str, object]:
        return {"operations": list_operations_view(_installer(scope))}

    return router
