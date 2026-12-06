"""运行时认证本地更新端点（Q12；US-CLI-52；§7.1.1）。"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException

from uwork_kernel.platform.runtime_auth import (
    KERNEL_AUTH_INVALID,
    RuntimeAuthInvalid,
    RuntimeAuthState,
)

_AUTH_FIELDS = ("login_token", "gateway_token")


def build_runtime_auth_router(state: RuntimeAuthState) -> APIRouter:
    router = APIRouter()

    @router.put("/v1/kernel/auth")
    async def update_auth(payload: dict[str, Any]) -> dict[str, int]:
        if set(payload) - set(_AUTH_FIELDS):
            raise HTTPException(status_code=422, detail={"code": KERNEL_AUTH_INVALID})
        values: dict[str, Any] = {key: payload[key] for key in _AUTH_FIELDS if key in payload}
        try:
            revision = state.update(**values)
        except RuntimeAuthInvalid as exc:
            raise HTTPException(status_code=422, detail={"code": str(exc)}) from exc
        return {"revision": revision}

    return router
