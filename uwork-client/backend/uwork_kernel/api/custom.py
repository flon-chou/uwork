"""自定义能力域 HTTP 面（T-b06；§3.18 内核本地端点登记）。

installer_api 触 P-1 单文件 400 行上限后按先例拆出：自定义能力创建与导入
预览端点在此，安装器基座（安装/卸载/启停/详情）留在 installer_api。导入
预览不落盘（安装表零行），先过 cache/ 白名单（防任意路径读），解析单源＝
custom_staging.scan_import_archive / parse_import_manifest（zip/目录同治）。
"""

from __future__ import annotations

import asyncio
from typing import NoReturn

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from uwork_kernel.capability.custom import (
    CAPABILITY_CONFIRM_REQUIRED,
    CAPABILITY_CUSTOM_INVALID,
    CAPABILITY_CUSTOM_SCAN_REJECTED,
    CAPABILITY_POLICY_DENIED,
    CustomCapabilityError,
    CustomCapabilityManager,
    OrgPolicyFetch,
)
from uwork_kernel.capability.staging import scan_import_archive, validated_import_path
from uwork_kernel.capability.state import CapabilityStateStore
from uwork_kernel.installer.core import (
    CAPABILITY_NOT_INSTALLED,
    CapabilityInstaller,
)
from uwork_kernel.installer.guard import CAPABILITY_MANIFEST_INVALID
from uwork_kernel.platform.observability import outbound_trace_headers


def _default_org_policy_fetch(server_url: str) -> OrgPolicyFetch:
    """内核层策略核验：以调用方令牌经控制面读 /me/organization（不自报可信）。"""

    def fetch(token: str) -> dict[str, object] | None:
        import httpx

        try:
            resp = httpx.get(
                f"{server_url}/api/v1/me/organization",
                headers={"Authorization": token, **outbound_trace_headers()},
                trust_env=False, timeout=10,
            )
        except httpx.HTTPError:
            raise CustomCapabilityError(
                CAPABILITY_POLICY_DENIED, "组织策略核验不可达，请联网后重试") from None
        if resp.status_code == 200:
            value: dict[str, object] | None = resp.json()
            return value
        if resp.status_code == 404:  # 无组织归属（§3.11.1：无上下文跳过判定）
            return None
        raise CustomCapabilityError(
            CAPABILITY_POLICY_DENIED, f"组织策略核验失败：{resp.status_code}")

    return fetch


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


_CUSTOM_STATUS_BY_CODE: dict[str, int] = {
    CAPABILITY_POLICY_DENIED: 403,
    CAPABILITY_CONFIRM_REQUIRED: 409,
    CAPABILITY_CUSTOM_INVALID: 422,
    CAPABILITY_CUSTOM_SCAN_REJECTED: 422,
    CAPABILITY_MANIFEST_INVALID: 422,
    CAPABILITY_NOT_INSTALLED: 404,
}


def _raise_custom_error(exc: CustomCapabilityError) -> NoReturn:
    raise HTTPException(
        status_code=_CUSTOM_STATUS_BY_CODE.get(exc.code, 422),
        detail={"code": exc.code, "message": exc.message}) from exc


def build_custom_router(installer: CapabilityInstaller, *,
                        org_policy_fetch: OrgPolicyFetch | None = None,
                        signing_secret: bytes = b"",
                        state: CapabilityStateStore | None = None,
                        mutation_lock: asyncio.Lock | None = None,
                        ) -> APIRouter:
    """自定义能力路由（§3.18 custom 与 import/preview 端点；账号运行时挂接）。

    与市场安装共用同一编排：账号级变更锁串行、``state`` 幂等初始化本机启停状态、
    安装前对账钩子由传入的 installer 承载（§3.1/§3.3.2）。

    内核层策略核验令牌取 ``x-uwork-cloud-token`` 请求头（渲染层经 preload
    白名单透传云端会话令牌；内核以之向控制面核验，不信任自报策略）。
    """
    manager = CustomCapabilityManager(
        installer, org_policy_fetch=org_policy_fetch, signing_secret=signing_secret,
        state=state)
    router = APIRouter()
    lock = mutation_lock if mutation_lock is not None else asyncio.Lock()

    @router.post("/v1/capabilities/custom")
    async def create_custom(payload: CustomPayload,
                            request: Request) -> dict[str, object]:
        token = request.headers.get("x-uwork-cloud-token", "")
        # 账号级变更锁——与安装/启停/卸载串行（同 wiring 注入的同一把）
        async with lock:
            try:
                result = manager.create_custom(
                    payload.payload, payload.origin, confirmed=payload.confirmed,
                    method=payload.method, cloud_token=token)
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
            }
        finally:
            if normalized != archive:  # 目录归一临时 zip：预览不留物
                normalized.unlink(missing_ok=True)

    return router
