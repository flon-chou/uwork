"""空间读取/更新端点（§8.13：GET /v1/spaces、PATCH /v1/spaces/{id}）。"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.platform.errors import error_to_http
from uwork_kernel.space.crud import (
    STATUS_BY_CODE,
    SpaceCrudManager,
    SpaceError,
    space_view,
    space_view_with_count,
)


class PatchSpacePayload(BaseModel):
    """PATCH 请求体（§8.13：名称/展示元数据/转普通/归档，至少一项）。"""

    name: str | None = None
    icon: str | None = None
    color: str | None = None
    convert_default: bool = False
    archived: bool | None = None


def register_space_crud_routes(router: APIRouter, manager: SpaceCrudManager) -> None:
    """§8.13 空间读取/更新端点（POST 在 spaces_router 组合创建）。"""

    @router.get("/v1/spaces")
    def list_spaces() -> dict[str, object]:
        rows = manager.list_spaces()
        counts = manager.session_counts([row.id for row in rows])
        views: list[dict[str, object]] = []
        for row in rows:
            view = space_view(row)
            view["session_count"] = counts.get(row.id, 0)
            views.append(view)
        return {"spaces": views}

    @router.patch("/v1/spaces/{space_id}")
    def patch_space(space_id: str, payload: PatchSpacePayload) -> dict[str, object]:
        if (
            payload.name is None
            and payload.icon is None
            and payload.color is None
            and not payload.convert_default
            and payload.archived is None
        ):
            raise HTTPException(status_code=422, detail={"message": "PATCH 须至少携带一项变更"})
        if payload.archived is not None and not payload.archived:
            raise HTTPException(
                status_code=422, detail={"message": "空间恢复不在登记面（§8.13）"}
            )
        try:
            if payload.convert_default:
                manager.convert_default(space_id)
            if payload.archived:
                manager.archive_space(space_id)
            if payload.name is not None or payload.icon is not None or payload.color is not None:
                return space_view_with_count(manager, manager.update_space(
                    space_id, name=payload.name, icon=payload.icon, color=payload.color
                ))
            return space_view_with_count(manager, manager.get_space(space_id))
        except SpaceError as exc:
            raise error_to_http(exc, STATUS_BY_CODE) from exc
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail={"message": str(exc)}) from exc
