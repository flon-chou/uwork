"""§8.13 记忆条目与 dream 端点（memories / memory-entry / dream）。

- ``{space_id}`` 为记忆作用域：``default`` 或自定义空间 id；传 kind=default
  空间 id 也解析到默认对话域，未知 404。
- 清空记忆（DELETE /v1/spaces/{id}/memories）仅默认对话域提供，非默认域 422。
- 文件操作成功即 200；索引重建失败只标注（``indexUpdated=false``、
  ``indexError``），不谎报成功也不回滚文件操作。
- 路径非法 422、条目不存在 404、编辑 mtime 冲突 409。
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from uwork_kernel.knowledge.dream import (
    DreamService,
    EntryMutationResult,
    clear_space_entries,
    create_space_entry,
    delete_space_entry,
    get_space_entry,
    list_space_entries,
    trigger_space_dream,
    update_space_entry,
)
from uwork_kernel.knowledge.memory_entries import (
    EntryDetail,
    EntryView,
    MemoryEntryConflict,
)
from uwork_kernel.model.config import ModelConfigUnavailable, model_config_http_error
from uwork_kernel.turn.auxiliary import AuxiliaryRoundError


class CreateMemoryPayload(BaseModel):
    """新建记忆载荷（分类默认约定）。"""

    category: str = "personal"
    title: str
    content: str
    description: str | None = None


class UpdateMemoryPayload(BaseModel):
    """保存记忆载荷（整文件原文＋基准 mtime 版本标识）。"""

    id: str
    content: str
    baseMtime: str


class DreamPayload(BaseModel):
    """dream 请求体：source 仅 manual（记忆页「立即整理记忆」）。"""

    source: str = "manual"


def _view_body(entry: EntryView) -> dict[str, object]:
    return {
        "id": entry.id,
        "category": entry.category,
        "title": entry.title,
        "description": entry.description,
        "date": entry.date,
        "updated_at": entry.updated_at,
    }


def _detail_body(detail: EntryDetail) -> dict[str, object]:
    return {
        "id": detail.id,
        "content": detail.content,
        "mtime": detail.mtime,
        "title": detail.title,
        "description": detail.description,
        "category": detail.category,
        "date": detail.date,
        "updated_at": detail.updated_at,
    }


def _mutation_body(result: EntryMutationResult) -> dict[str, object]:
    body: dict[str, object] = {
        "ok": result.ok,
        "indexUpdated": result.index_updated,
    }
    if result.index_error is not None:
        body["indexError"] = result.index_error
    return body


_ERRORS = (
    LookupError,
    MemoryEntryConflict,
    ValueError,
    ModelConfigUnavailable,
    AuxiliaryRoundError,
)


def _error_http(exc: Exception) -> HTTPException:
    if isinstance(exc, LookupError):
        return HTTPException(status_code=404, detail={"message": str(exc)})
    if isinstance(exc, MemoryEntryConflict):
        return HTTPException(status_code=409, detail={"message": str(exc)})
    if isinstance(exc, ValueError):
        return HTTPException(status_code=422, detail={"message": str(exc)})
    if isinstance(exc, ModelConfigUnavailable):
        return model_config_http_error(exc)
    assert isinstance(exc, AuxiliaryRoundError)
    return HTTPException(
        status_code=exc.status_code,
        detail={"code": exc.code, "message": exc.message},
    )


def build_dream_router(service: DreamService, manager: Any) -> APIRouter:
    router = APIRouter()

    @router.get("/v1/spaces/{space_id}/memories")
    async def list_memories(space_id: str) -> dict[str, object]:
        try:
            entries = await list_space_entries(service, manager, space_id)
        except _ERRORS as exc:
            raise _error_http(exc) from exc
        return {"memories": [_view_body(entry) for entry in entries]}

    @router.post("/v1/spaces/{space_id}/memories")
    async def create_memory(space_id: str, payload: CreateMemoryPayload) -> dict[str, object]:
        try:
            result = await create_space_entry(
                service,
                manager,
                space_id,
                category=payload.category,
                title=payload.title,
                description=payload.description,
                content=payload.content,
            )
        except _ERRORS as exc:
            raise _error_http(exc) from exc
        return _mutation_body(result)

    @router.get("/v1/spaces/{space_id}/memory-entry")
    async def get_memory_entry(
        space_id: str, entry_id: str = Query(alias="id")
    ) -> dict[str, object]:
        try:
            detail = await get_space_entry(service, manager, space_id, entry_id)
        except _ERRORS as exc:
            raise _error_http(exc) from exc
        return _detail_body(detail)

    @router.put("/v1/spaces/{space_id}/memory-entry")
    async def save_memory_entry(
        space_id: str, payload: UpdateMemoryPayload
    ) -> dict[str, object]:
        try:
            result = await update_space_entry(
                service,
                manager,
                space_id,
                payload.id,
                payload.content,
                payload.baseMtime,
            )
        except _ERRORS as exc:
            raise _error_http(exc) from exc
        return _mutation_body(result)

    @router.delete("/v1/spaces/{space_id}/memory-entry")
    async def delete_memory_entry(
        space_id: str, entry_id: str = Query(alias="id")
    ) -> dict[str, object]:
        try:
            result = await delete_space_entry(service, manager, space_id, entry_id)
        except _ERRORS as exc:
            raise _error_http(exc) from exc
        return _mutation_body(result)

    @router.delete("/v1/spaces/{space_id}/memories")
    async def clear_memories(space_id: str) -> dict[str, object]:
        try:
            result = await clear_space_entries(service, manager, space_id)
        except _ERRORS as exc:
            raise _error_http(exc) from exc
        return _mutation_body(result)

    @router.post("/v1/spaces/{space_id}/dream")
    async def trigger_dream(
        space_id: str, payload: DreamPayload | None = None
    ) -> dict[str, object]:
        source = payload.source if payload is not None else "manual"
        try:
            run = await trigger_space_dream(service, manager, space_id, source)
        except _ERRORS as exc:
            raise _error_http(exc) from exc
        return {
            "space_id": run.space_id,
            "source": run.source,
            "ran": run.ran,
            "reason": run.reason,
            "triggered_at": run.triggered_at,
        }

    return router
