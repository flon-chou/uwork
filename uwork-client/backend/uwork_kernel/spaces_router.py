"""空间产品面路由：CRUD、文件夹、会话绑定与迁移（§8.13）。"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel

from uwork_kernel.errors import error_to_http
from uwork_kernel.spaces_crud import (
    SPACE_SESSION_BUSY,
    STATUS_BY_CODE,
    SpaceError,
    register_space_crud_routes,
    space_view,
)
from uwork_kernel.spaces_folders import FOLDER_STATUS_BY_CODE, register_space_folder_routes

if TYPE_CHECKING:
    from uwork_kernel.spaces import SpaceWorkspaceManager

RunningCheck = Callable[[str], Awaitable[bool]]
EvictHook = Callable[[str], Awaitable[None]]


class FolderPayload(BaseModel):
    real_path: str
    confirmed: bool = False


class CreateSpacePayload(BaseModel):
    name: str
    icon: str | None = None
    color: str | None = None
    folder: FolderPayload | None = None


class BindSessionPayload(BaseModel):
    """bind 请求体：space_id 省缺＝按会话默认空间（§8.6/D-09）。"""

    space_id: str | None = None


class MigrateSessionPayload(BaseModel):
    """migrate 请求体：org_admin=客户端经云端核验后的管理员权限声明（§8.6）。"""

    target_space_id: str
    org_admin: bool = False


def _space_http(exc: Exception) -> HTTPException:
    if isinstance(exc, SpaceError):
        return error_to_http(exc, STATUS_BY_CODE | FOLDER_STATUS_BY_CODE)
    if isinstance(exc, LookupError):
        return HTTPException(status_code=404, detail={"message": str(exc)})
    if isinstance(exc, ValueError):
        return HTTPException(status_code=422, detail={"message": str(exc)})
    return HTTPException(
        status_code=503,
        detail={"message": f"本地关联写入失败，可重试补齐：{exc}"},
    )


def build_spaces_router(
    manager: SpaceWorkspaceManager,
    *,
    is_session_running: RunningCheck | None = None,
    evict_session_workspace: EvictHook | None = None,
) -> APIRouter:
    """泳道 a 空间产品面路由（§8.13 登记；账号运行时挂接，票据鉴权复用壳层）。"""

    router = APIRouter()
    register_space_crud_routes(router, manager)  # T-a02：/v1/spaces 读取/更新（§8.13）
    register_space_folder_routes(router, manager)  # T-a03：folders 端点族（§8.13）

    @router.post("/v1/spaces")
    def create_space(payload: CreateSpacePayload) -> dict[str, object]:
        try:
            if payload.folder is None:
                row = manager.create_space(payload.name, icon=payload.icon, color=payload.color)
            else:
                row = manager.create_with_folder(
                    payload.name,
                    payload.folder.real_path,
                    confirmed=payload.folder.confirmed,
                    icon=payload.icon,
                    color=payload.color,
                )
            return space_view(row)
        except Exception as exc:
            raise _space_http(exc) from exc

    @router.get("/v1/sessions/bindings")
    def list_bindings() -> dict[str, object]:
        """会话→空间归属全量清单（US-CLI-16 侧栏两组列表的数据半边；§8.13）。"""
        return {"bindings": manager.list_bindings()}

    @router.get("/v1/sessions/archived")
    def list_archived_sessions() -> dict[str, object]:
        return {"archived": manager.list_archived_sessions()}

    @router.post("/v1/sessions/{session_id}/archive", status_code=204)
    def archive_session(session_id: str) -> Response:
        manager.archive_session(session_id)
        return Response(status_code=204)

    @router.post("/v1/sessions/{session_id}/unarchive", status_code=204)
    def unarchive_session(session_id: str) -> Response:
        manager.unarchive_session(session_id)
        return Response(status_code=204)

    @router.post("/v1/sessions/{session_id}/bind")
    def bind_session(
        session_id: str, payload: BindSessionPayload | None = None
    ) -> dict[str, object]:
        try:
            binding = manager.bind_session(
                session_id, payload.space_id if payload is not None else None
            )
            space = manager.get_space(binding.space_id)
        except Exception as exc:
            raise _space_http(exc) from exc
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
        except Exception as exc:
            raise _space_http(exc) from exc
        return {
            "session_id": binding.session_id,
            "space_id": binding.space_id,
            "execution_root": binding.execution_root,
            "device_id": binding.device_id,
            "created_at": binding.created_at,
        }

    return router
