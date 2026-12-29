"""§8.14 永久删除端点组（账号运行时装配；服务与审计写入器随 builder 单例）。"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel

from uwork_kernel.platform.errors import CodeMessageError, error_to_http
from uwork_kernel.space.delete import (
    DeleteSessionCommand,
    LocalCleanupError,
    MemoryCleanupError,
    OfficialDeleteUnavailable,
)
from uwork_kernel.space.delete_space import (
    DELETE_STATUS_BY_CODE,
    DeleteSpaceCommand,
    build_delete_services,
)


class DeleteSpacePayload(BaseModel):
    """DELETE /v1/spaces 请求体（§8.14：必须 {confirm:true}）。"""

    confirm: bool = False


def build_spaces_delete_router(
    *,
    account_id: str,
    account_dir: Path,
    official: Any,
    cloud: Any = None,
    memory: Any = None,
    hooks: Any = None,
) -> APIRouter:
    """``official``＝删除服务协议（生产经 ``OfficialDeleteGateway`` 适配 ``OfficialClient``）。"""
    sessions, spaces = build_delete_services(
        account_id=account_id,
        account_dir=account_dir,
        official=official,
        cloud=cloud,
        memory=memory,
        hooks=hooks,
    )
    router = APIRouter()

    @router.delete("/v1/sessions/{session_id}", status_code=204)
    async def delete_session_endpoint(session_id: str) -> Response:
        try:
            await sessions.delete_session(DeleteSessionCommand(session_id=session_id))
        except CodeMessageError as exc:
            raise error_to_http(exc, DELETE_STATUS_BY_CODE) from exc
        except (OfficialDeleteUnavailable, LocalCleanupError, MemoryCleanupError) as exc:
            raise HTTPException(
                status_code=503, detail={"message": f"删除未完成，可重试：{exc}"}
            ) from exc
        return Response(status_code=204)

    @router.delete("/v1/spaces/{space_id}", status_code=204)
    async def delete_space_endpoint(space_id: str, payload: DeleteSpacePayload) -> Response:
        try:
            await spaces.delete_space(
                DeleteSpaceCommand(space_id=space_id, confirm=payload.confirm)
            )
        except CodeMessageError as exc:
            raise error_to_http(exc, DELETE_STATUS_BY_CODE) from exc
        except (OfficialDeleteUnavailable, LocalCleanupError, MemoryCleanupError) as exc:
            raise HTTPException(
                status_code=503, detail={"message": f"删除未完成，可重试：{exc}"}
            ) from exc
        return Response(status_code=204)

    return router
