"""启动器取数端点（票据门由壳层中间件统一收口；令牌消费即失效）。"""

from __future__ import annotations

from collections.abc import Callable

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.connector.launcher import SpawnEnvDenied, SpawnTokenRegistry


class SpawnEnvRequest(BaseModel):
    spawn_token: str = ""


def build_spawn_env_router(
    registry: SpawnTokenRegistry, *, spawn_payload: Callable[[str], dict[str, object]]
) -> APIRouter:
    router = APIRouter()

    @router.post("/v1/connector-secrets/spawn-env")
    def spawn_env(payload: SpawnEnvRequest) -> dict[str, object]:
        capability_id = registry.consume(payload.spawn_token)
        if capability_id is None:
            raise HTTPException(
                status_code=403, detail={"message": "spawn 令牌无效、已消费或已过期"}
            )
        try:
            return spawn_payload(capability_id)
        except SpawnEnvDenied as exc:
            detail: dict[str, object] = {"message": exc.message}
            if exc.code is not None:
                detail["code"] = exc.code
            raise HTTPException(status_code=exc.status, detail=detail) from exc

    return router
