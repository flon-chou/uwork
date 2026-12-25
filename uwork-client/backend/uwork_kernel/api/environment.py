"""设备环境推送端点（§7.14；US-CLI-209）。

路径留在设备域（`/v1/device/*`）：引导运行时只放行设备通道与 /health，
主进程在引导与账号两种运行时就绪后都会推送同一入口。
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.platform import environment


class EnvironmentPayload(BaseModel):
    timezone: str


def build_environment_router() -> APIRouter:
    router = APIRouter()

    @router.put("/v1/device/environment")
    def put_environment(payload: EnvironmentPayload) -> dict[str, str]:
        try:
            timezone = environment.current.set_timezone(payload.timezone)
        except environment.EnvironmentInvalid as exc:
            raise HTTPException(status_code=422, detail={"code": str(exc)}) from exc
        return {"timezone": timezone}

    return router
