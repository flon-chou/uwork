"""空间产品面路由（T-a01/T-a02/T-a03/T-a05；§8.13 登记）。

spaces.py 触 400 行的第三个拆分产物（计划 §7 预算台账口径）：会话关联域
端点（bind/migrate）与路由装配落本模块；CRUD（spaces_crud）与文件夹域
（spaces_folders）端点族经注册函数并入同一路由。

migrate 端点运行钩子（可注入，app.py 装配）：
- ``is_session_running(session_id)``：官方会话锁探测（MessageBusKeys.
  session_lock）；在途返回 409 SPACE_SESSION_BUSY（§8.6）。
- ``evict_session_workspace(session_id)``：迁移成功后驱逐旧工作区缓存
  （§8.3 迁移段；次序＝事务提交后、响应返回前）。
"""

from __future__ import annotations

import sqlite3
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.spaces_crud import (
    SPACE_EXECUTION_ROOT_UNAVAILABLE,
    SPACE_MIGRATE_FORBIDDEN,
    SPACE_SESSION_BUSY,
    SPACE_SESSION_UNBOUND,
    SpaceError,
    register_space_crud_routes,
)
from uwork_kernel.spaces_folders import register_space_folder_routes

if TYPE_CHECKING:
    from uwork_kernel.spaces import SpaceWorkspaceManager

RunningCheck = Callable[[str], Awaitable[bool]]
EvictHook = Callable[[str], Awaitable[None]]


class BindSessionPayload(BaseModel):
    """bind 请求体：space_id 省缺＝按会话默认空间（§8.6/D-09）。"""

    space_id: str | None = None


class MigrateSessionPayload(BaseModel):
    """migrate 请求体：org_admin=客户端经云端核验后的管理员权限声明（§8.6）。"""

    target_space_id: str
    org_admin: bool = False


# 错误码→HTTP 状态映射（内核本地端点沿 §8.13 登记语义；409=状态冲突）
_STATUS_BY_CODE: dict[str, int] = {
    SPACE_SESSION_UNBOUND: 409,
    SPACE_EXECUTION_ROOT_UNAVAILABLE: 409,
    SPACE_SESSION_BUSY: 409,
    SPACE_MIGRATE_FORBIDDEN: 409,
}


def _space_http(exc: SpaceError) -> HTTPException:
    detail: dict[str, object] = {"code": exc.code, "message": exc.message}
    if exc.extra:
        detail.update(exc.extra)
    return HTTPException(status_code=_STATUS_BY_CODE.get(exc.code, 400), detail=detail)


def build_spaces_router(
    manager: SpaceWorkspaceManager,
    *,
    is_session_running: RunningCheck | None = None,
    evict_session_workspace: EvictHook | None = None,
) -> APIRouter:
    """泳道 a 空间产品面路由（§8.13 登记；账号运行时挂接，票据鉴权复用壳层）。"""

    router = APIRouter()
    register_space_crud_routes(router, manager)  # T-a02：/v1/spaces CRUD（§8.13）
    register_space_folder_routes(router, manager)  # T-a03：folders 端点族（§8.13）

    @router.post("/v1/sessions/{session_id}/bind")
    def bind_session(
        session_id: str, payload: BindSessionPayload | None = None
    ) -> dict[str, object]:
        try:
            binding = manager.bind_session(
                session_id, payload.space_id if payload is not None else None
            )
            space = manager.get_space(binding.space_id)
        except SpaceError as exc:
            raise _space_http(exc) from exc
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail={"message": str(exc)}) from exc
        except sqlite3.Error as exc:
            # a01-2：本地关联写入失败（注入中断）显式报错，客户端可幂等补齐
            raise HTTPException(
                status_code=503,
                detail={"message": f"本地关联写入失败，可重试补齐：{exc}"},
            ) from exc
        return {
            "session_id": binding.session_id,
            "space_id": binding.space_id,
            "space_name": space.name,
            "kind": space.kind,
            "execution_root": binding.execution_root,
            "device_id": binding.device_id,
            "created_at": binding.created_at,
        }

    @router.post("/v1/sessions/{session_id}/migrate")
    async def migrate_session(
        session_id: str, payload: MigrateSessionPayload
    ) -> dict[str, object]:
        if is_session_running is not None and await is_session_running(session_id):
            raise HTTPException(
                status_code=409,
                detail={
                    "code": SPACE_SESSION_BUSY,
                    "message": "会话在途（官方会话锁持有中），迁移禁用（§8.6）",
                },
            )
        try:
            binding = manager.migrate_session(
                session_id, payload.target_space_id, org_admin=payload.org_admin
            )
            if evict_session_workspace is not None:
                await evict_session_workspace(session_id)  # 事务提交后驱逐（§8.3）
        except SpaceError as exc:
            raise _space_http(exc) from exc
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail={"message": str(exc)}) from exc
        except sqlite3.Error as exc:
            raise HTTPException(
                status_code=503,
                detail={"message": f"迁移写入失败，可重试：{exc}"},
            ) from exc
        return {
            "session_id": binding.session_id,
            "space_id": binding.space_id,
            "execution_root": binding.execution_root,
            "device_id": binding.device_id,
            "created_at": binding.created_at,
        }

    return router
