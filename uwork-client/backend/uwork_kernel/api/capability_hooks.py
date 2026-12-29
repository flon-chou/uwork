"""hooks 统一读面与用户级写面端点（§3.18/§3.20.8）。

薄路由：GET 统一清单/用户配置/插件正文；PUT 用户级整份保存（账号级 mutation_lock＋
服务端校验，失败 USER_HOOKS_CONFIG_INVALID＋字段标识）。存储与校验在 user_hooks/registry。
"""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.hooks_overview import hooks_overview, plugin_hooks_body
from uwork_kernel.capability.user_hooks import (
    USER_HOOKS_CONFIG_INVALID,
    UserHooksError,
    save_user_hooks,
    user_hooks_view,
)
from uwork_kernel.platform.errors import error_to_http

_STATUS_BY_CODE = {USER_HOOKS_CONFIG_INVALID: 422}


def build_hooks_router(
    assembly: AssemblyInput | None,
    *,
    account_id: str | None = None,
    mutation_lock: asyncio.Lock | None = None,
) -> APIRouter:
    """hooks 四端点：统一清单＋用户级 GET/PUT＋插件正文只读（绑定启停走既有 enable/disable）。"""
    router = APIRouter()
    lock = mutation_lock if mutation_lock is not None else asyncio.Lock()

    @router.get("/v1/capabilities/hooks")
    def get_hooks() -> dict[str, object]:
        return hooks_overview(assembly, account_id)

    @router.get("/v1/capabilities/hooks/user")
    def get_user_hooks() -> dict[str, Any]:
        if account_id is None:
            return {"hooks": {}, "state": {}}
        try:
            return user_hooks_view(account_id)
        except UserHooksError as exc:
            raise error_to_http(exc, _STATUS_BY_CODE) from exc

    @router.put("/v1/capabilities/hooks/user")
    async def put_user_hooks(request: Request) -> dict[str, Any]:
        if account_id is None:
            raise HTTPException(
                status_code=404,
                detail={"code": USER_HOOKS_CONFIG_INVALID, "message": "无账号运行时"},
            )
        try:
            raw: object = await request.json()
        except ValueError as exc:
            raise error_to_http(UserHooksError("payload"), _STATUS_BY_CODE) from exc
        if not isinstance(raw, dict):
            raise error_to_http(UserHooksError("payload"), _STATUS_BY_CODE)
        try:
            async with lock:
                return save_user_hooks(account_id, raw)
        except UserHooksError as exc:
            raise error_to_http(exc, _STATUS_BY_CODE) from exc

    @router.get("/v1/capabilities/{plugin_id}/hooks")
    def get_plugin_hooks(plugin_id: str) -> dict[str, object]:
        return plugin_hooks_body(assembly, plugin_id)

    return router