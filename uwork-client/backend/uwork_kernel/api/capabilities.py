"""能力启停端点（§3.18：写云端单源＋本地缓存）；与安装/卸载共享账号级变更锁。"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException, Request

from uwork_kernel.capability.assembly import (
    CAPABILITY_NOT_INSTALLED,
    CAPABILITY_POLICY_DENIED,
    PREFERENCE_SYNC_FAILED,
    AssemblyError,
    AssemblyInput,
    RuntimeAssembly,
    apply_enable_disable,
    sync_enabled,
)
from uwork_kernel.capability.prefs import OrgFetch, PrefGet, PrefPut

_STATUS_BY_CODE = {CAPABILITY_POLICY_DENIED: 403, PREFERENCE_SYNC_FAILED: 503}


def build_enable_disable_router(
    assembly: AssemblyInput,
    *,
    pref_get: PrefGet | None = None,
    pref_put: PrefPut | None = None,
    org_fetch: OrgFetch | None = None,
    runtime: RuntimeAssembly | None = None,
    mutation_lock: asyncio.Lock | None = None,
) -> APIRouter:
    """M2：与安装/卸载共享变更锁，锁内复核再装配。"""
    router = APIRouter()
    lock = mutation_lock if mutation_lock is not None else asyncio.Lock()

    async def _handle(capability_id: str, request: Request, enable: bool) -> dict[str, object]:
        token = request.headers.get("x-uwork-cloud-token", "")
        # M2：账号级变更锁——安装/启停/卸载串行；锁内复核启用集合与安装实体后装配
        async with lock:
            if enable and assembly.installed_capability(capability_id) is None:
                # US-CLI-37：启用失败给具体原因（缺安装实体；缺凭证不算未安装）
                raise HTTPException(
                    status_code=404,
                    detail={
                        "code": CAPABILITY_NOT_INSTALLED,
                        "message": f"启用须先安装（缺安装实体）：{capability_id}",
                    },
                )
            try:
                result = sync_enabled(
                    assembly,
                    token,
                    capability_id,
                    enable,
                    pref_get=pref_get,
                    pref_put=pref_put,
                    org_fetch=org_fetch,
                )
            except AssemblyError as exc:
                raise HTTPException(
                    status_code=_STATUS_BY_CODE.get(exc.code, 422),
                    detail={"code": exc.code, "message": exc.message},
                ) from exc
            return await apply_enable_disable(
                assembly,
                runtime,
                capability_id,
                enable,
                result,
            )

    @router.post("/v1/capabilities/{capability_id}/enable")
    async def enable_capability(capability_id: str, request: Request) -> dict[str, object]:
        return await _handle(capability_id, request, True)

    @router.post("/v1/capabilities/{capability_id}/disable")
    async def disable_capability(capability_id: str, request: Request) -> dict[str, object]:
        return await _handle(capability_id, request, False)

    return router
