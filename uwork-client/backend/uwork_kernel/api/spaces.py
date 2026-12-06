"""空间产品面路由：CRUD、文件夹、会话绑定（§8.13）。"""

from __future__ import annotations

from typing import TYPE_CHECKING

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel

from uwork_kernel.api.space_crud import register_space_crud_routes
from uwork_kernel.api.space_folders import register_space_folder_routes
from uwork_kernel.platform.errors import error_to_http
from uwork_kernel.space import files
from uwork_kernel.space.crud import STATUS_BY_CODE, SpaceError, space_view_with_count
from uwork_kernel.space.folders import FOLDER_STATUS_BY_CODE

if TYPE_CHECKING:
    from uwork_kernel.space.manager import SpaceWorkspaceManager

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


def _space_http(exc: Exception) -> HTTPException:
    if isinstance(exc, SpaceError):
        return error_to_http(
            exc,
            STATUS_BY_CODE | FOLDER_STATUS_BY_CODE | files.SPACE_FILES_STATUS_BY_CODE,
        )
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
            return space_view_with_count(manager, row)
        except Exception as exc:
            raise _space_http(exc) from exc

    @router.get("/v1/sessions/bindings")
    def list_bindings() -> dict[str, object]:
        """会话→空间归属全量清单（US-CLI-16 侧栏两组列表的数据半边；§8.13）。"""
        return {"bindings": manager.list_bindings()}

    @router.get("/v1/spaces/{space_id}/files")
    def list_space_files(space_id: str, path: str = "") -> dict[str, object]:
        """绑定根内逐层列目录（工作区文件面板；相对路径寻址，越界与硬拒不呈现）。"""
        try:
            return files.list_space_files(manager, space_id, path)
        except Exception as exc:
            raise _space_http(exc) from exc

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

    return router
