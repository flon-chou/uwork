"""自定义能力域 HTTP 面（T-b06；§3.18 内核本地端点登记）。

installer_api 触 P-1 单文件 400 行上限后按先例拆出：自定义能力创建与导入
预览端点在此，安装器基座（安装/卸载/启停/详情）留在 installer_api。导入
预览不落盘（安装表零行），先过 cache/ 白名单（防任意路径读），解析单源＝
custom_staging.scan_import_archive / parse_import_manifest（zip/目录同治）。
"""

from __future__ import annotations

import asyncio
from typing import NoReturn

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.capability.custom import (
    CAPABILITY_CONFIRM_REQUIRED,
    CAPABILITY_CUSTOM_INVALID,
    CAPABILITY_CUSTOM_SCAN_REJECTED,
    CustomCapabilityError,
    CustomCapabilityManager,
)
from uwork_kernel.capability.dialect import CAPABILITY_DIALECT_INVALID
from uwork_kernel.capability.staging import scan_import_archive, validated_import_path
from uwork_kernel.capability.state import CapabilityStateStore
from uwork_kernel.installer.core import (
    CAPABILITY_NOT_INSTALLED,
    CapabilityInstaller,
)
from uwork_kernel.installer.guard import CAPABILITY_MANIFEST_INVALID


class CustomPayload(BaseModel):
    """§3.18 POST /v1/capabilities/custom 请求体（语义回写见同节）。"""

    kind: str
    payload: dict[str, object]
    origin: str = "custom"
    confirmed: bool = False
    method: str = "form"


class PreviewPayload(BaseModel):
    """§3.18 POST /v1/capabilities/import/preview 请求体。"""

    archive_path: str


class RollbackPayload(BaseModel):
    """§3.18 POST /v1/capabilities/{id}/rollback 请求体。"""

    version: str


_CUSTOM_STATUS_BY_CODE: dict[str, int] = {
    CAPABILITY_CONFIRM_REQUIRED: 409,
    CAPABILITY_CUSTOM_INVALID: 422,
    CAPABILITY_CUSTOM_SCAN_REJECTED: 422,
    CAPABILITY_DIALECT_INVALID: 422,
    CAPABILITY_MANIFEST_INVALID: 422,
    CAPABILITY_NOT_INSTALLED: 404,
}


def _raise_custom_error(exc: CustomCapabilityError) -> NoReturn:
    raise HTTPException(
        status_code=_CUSTOM_STATUS_BY_CODE.get(exc.code, 422),
        detail={"code": exc.code, "message": exc.message}) from exc


def build_custom_router(installer: CapabilityInstaller, *,
                        signing_secret: bytes = b"",
                        state: CapabilityStateStore | None = None,
                        mutation_lock: asyncio.Lock | None = None,
                        ) -> APIRouter:
    """自定义能力路由（§3.18 custom 与 import/preview 端点；账号运行时挂接）。

    与市场安装共用同一编排：账号级变更锁串行、``state`` 幂等初始化本机启停状态、
    安装前对账钩子由传入的 installer 承载（§3.1/§3.3.2）。

    个人创建自由（§3.12.3 DEC-4）：创建端点不做组织策略校验，组织治理在
    组织空间启用/装配门生效。
    """
    manager = CustomCapabilityManager(
        installer, signing_secret=signing_secret, state=state)
    router = APIRouter()
    lock = mutation_lock if mutation_lock is not None else asyncio.Lock()

    @router.post("/v1/capabilities/custom")
    async def create_custom(payload: CustomPayload) -> dict[str, object]:
        # 账号级变更锁——与安装/启停/卸载串行（同 wiring 注入的同一把）
        # §3.18 契约：顶层 kind 为请求载荷种类（payload 内无需重复携带，以顶层为准）
        body: dict[str, object] = {**payload.payload, "kind": payload.kind}
        async with lock:
            try:
                result = manager.create_custom(
                    body, payload.origin, confirmed=payload.confirmed,
                    method=payload.method)
            except CustomCapabilityError as exc:
                _raise_custom_error(exc)
        return {"capability_id": result.capability_id, "kind": result.kind,
                "version": result.version, "origin": result.origin,
                "directory": result.directory}

    @router.post("/v1/capabilities/{capability_id}/rollback")
    async def rollback_capability(capability_id: str,
                                  payload: RollbackPayload) -> dict[str, object]:
        async with lock:
            try:
                result = manager.rollback(capability_id, payload.version)
            except CustomCapabilityError as exc:
                _raise_custom_error(exc)
        return {"capability_id": result.capability_id, "kind": result.kind,
                "version": result.version, "origin": result.origin,
                "directory": result.directory}

    @router.post("/v1/capabilities/import/preview")
    def import_preview(payload: PreviewPayload) -> dict[str, object]:
        """导入预览（不落盘）：白名单→三防→解析投影，零制品正文。"""
        try:
            archive = validated_import_path(
                {"archive_path": payload.archive_path}, installer.data_root)
            normalized, manifest = scan_import_archive(
                archive, data_root=installer.data_root)
        except CustomCapabilityError as exc:
            _raise_custom_error(exc)
        try:
            return {
                "kind": manifest.kind,
                "display_name": manifest.display_name,
                "entries": list(manifest.entries),
                "authorization": list(manifest.authorization),
                "dialect": manifest.dialect,
                "skipped": list(manifest.skipped),
            }
        finally:
            if normalized != archive:  # 目录归一临时 zip：预览不留物
                normalized.unlink(missing_ok=True)

    return router
