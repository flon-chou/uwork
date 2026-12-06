"""空间文件夹端点族（§8.13：GET/POST/DELETE folders、POST primary）。"""

from __future__ import annotations

import sqlite3

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.platform.errors import error_to_http
from uwork_kernel.space.crud import SpaceError
from uwork_kernel.space.folders import (
    FOLDER_STATUS_BY_CODE,
    SpaceFolderManager,
    folder_view,
)


class BindFolderPayload(BaseModel):
    """绑定请求体（confirmed=网络盘/可移动盘绑定确认，§8.5-L1）。"""

    real_path: str
    confirmed: bool = False


def register_space_folder_routes(router: APIRouter, manager: SpaceFolderManager) -> None:
    """§8.13 文件夹端点族（GET/POST/DELETE folders、POST primary）。"""

    @router.get("/v1/spaces/{space_id}/folders")
    def list_folders(space_id: str) -> dict[str, object]:
        try:
            return {"folders": [folder_view(row) for row in manager.list_folders(space_id)]}
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @router.post("/v1/spaces/{space_id}/folders")
    def bind_folder(space_id: str, payload: BindFolderPayload) -> dict[str, object]:
        try:
            return folder_view(
                manager.bind_folder(space_id, payload.real_path, confirmed=payload.confirmed)
            )
        except SpaceError as exc:
            raise error_to_http(exc, FOLDER_STATUS_BY_CODE) from exc
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail={"message": str(exc)}) from exc
        except sqlite3.Error as exc:
            raise HTTPException(
                status_code=503, detail={"message": f"绑定写入失败：{exc}"}
            ) from exc

    @router.post("/v1/spaces/{space_id}/folders/{folder_id}/primary")
    def set_primary(space_id: str, folder_id: str) -> dict[str, object]:
        try:
            return folder_view(manager.set_primary(space_id, folder_id))
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
        except sqlite3.Error as exc:
            raise HTTPException(status_code=503, detail={"message": f"设主失败：{exc}"}) from exc

    @router.delete("/v1/spaces/{space_id}/folders/{folder_id}")
    def unbind(space_id: str, folder_id: str) -> dict[str, object]:
        try:
            manager.unbind(space_id, folder_id)
            return {"deleted": True}
        except SpaceError as exc:
            raise error_to_http(exc, FOLDER_STATUS_BY_CODE) from exc
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
