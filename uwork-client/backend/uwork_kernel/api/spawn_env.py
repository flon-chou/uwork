"""启动器取数端点（票据门由壳层中间件统一收口；令牌消费即失效）。

- ``/v1/connector-secrets/spawn-env``：连接器 stdio 启动器，内核票据＋一次性令牌；
- ``/v1/cli-spawn-env``：CLI managed-bin 启动器，作用域令牌即可（shim 无内核票据），
  路径在票据中间件开放前缀内，由端点自身校验令牌并回查当前 CLI 可用性。
"""

from __future__ import annotations

from collections.abc import Callable

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.connector.launcher import SpawnEnvDenied, SpawnTokenRegistry


class SpawnEnvRequest(BaseModel):
    spawn_token: str = ""


def _exchange(
    target_id: str | None,
    spawn_payload: Callable[[str], dict[str, object]],
    *,
    denied_message: str,
) -> dict[str, object]:
    if target_id is None:
        raise HTTPException(status_code=403, detail={"message": denied_message})
    try:
        return spawn_payload(target_id)
    except SpawnEnvDenied as exc:
        detail: dict[str, object] = {"message": exc.message}
        if exc.code is not None:
            detail["code"] = exc.code
        raise HTTPException(status_code=exc.status, detail=detail) from exc


def build_spawn_env_router(
    registry: SpawnTokenRegistry, *, spawn_payload: Callable[[str], dict[str, object]]
) -> APIRouter:
    router = APIRouter()

    @router.post("/v1/connector-secrets/spawn-env")
    def spawn_env(payload: SpawnEnvRequest) -> dict[str, object]:
        capability_id = registry.consume(payload.spawn_token)
        return _exchange(
            capability_id, spawn_payload,
            denied_message="spawn 令牌无效、已消费或已过期")

    return router


def build_cli_spawn_env_router(
    registry: SpawnTokenRegistry, *, spawn_payload: Callable[[str], dict[str, object]]
) -> APIRouter:
    router = APIRouter()

    @router.post("/v1/cli-spawn-env")
    def cli_spawn_env(payload: SpawnEnvRequest) -> dict[str, object]:
        scope_id = registry.resolve_cli(payload.spawn_token)
        return _exchange(
            scope_id, spawn_payload,
            denied_message="CLI 启动令牌无效或已撤销")

    return router
