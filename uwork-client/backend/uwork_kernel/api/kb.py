"""``/v1/kb`` 本地端点面（§8.13；票据门后）——文件经 b64 载体过 IPC。"""

from __future__ import annotations

import inspect
from collections.abc import Callable
from dataclasses import asdict
from pathlib import Path
from typing import Any, cast

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.knowledge.importer import ImportFile, asdoc, materialize_b64
from uwork_kernel.knowledge.service import (
    KB_NOT_FOUND,
    KbError,
    KbService,
    require_disclosure,
)


class ImportFilePayload(BaseModel):
    filename: str
    content_b64: str


class KbCreateRequest(BaseModel):
    name: str
    embedding_model: str
    dimensions: int


class KbImportRequest(BaseModel):
    files: list[ImportFilePayload]
    confirmed_disclosure: bool


class KbConfirmRequest(BaseModel):
    confirm: bool


class KbSearchRequest(BaseModel):
    query: str
    top_k: int = 5


def build_kb_router(service: KbService) -> APIRouter:
    router = APIRouter()

    async def _guard(call: Callable[[], Any]) -> dict[str, Any]:
        # 形制同 spaces 先例：KbError→HTTPException(detail={code,message})；兼容同步与协程
        try:
            result = call()
            if inspect.isawaitable(result):
                result = await result
            return cast(dict[str, Any], result)
        except KbError as exc:
            status = 404 if exc.code == KB_NOT_FOUND else 400
            raise HTTPException(
                status_code=status,
                detail={"code": exc.code, "message": exc.message},
            ) from exc

    @router.get("/v1/kb")
    async def list_kbs() -> dict[str, Any]:
        return await _guard(lambda: {"kbs": service.list_kbs()})

    @router.post("/v1/kb")
    async def create_kb(body: KbCreateRequest) -> dict[str, Any]:
        return await _guard(
            lambda: asdict(
                service.create_kb(body.name, body.embedding_model, body.dimensions)
            )
        )

    @router.delete("/v1/kb/{kb_id}")
    async def delete_kb(kb_id: str, body: KbConfirmRequest) -> dict[str, Any]:
        return await _guard(lambda: service.delete_kb(kb_id, confirm=body.confirm))

    @router.get("/v1/kb/{kb_id}/docs")
    async def list_docs(kb_id: str) -> dict[str, Any]:
        def call() -> dict[str, Any]:
            return {"docs": [asdoc(run) for run in service.list_docs(kb_id)]}

        return await _guard(call)

    @router.post("/v1/kb/{kb_id}/disclosure")
    async def disclosure(kb_id: str, body: KbImportRequest) -> dict[str, Any]:
        def call() -> dict[str, Any]:
            files = [ImportFile(path=Path("/dev/null"), filename=f.filename) for f in body.files]
            return service.cloud_embedding_disclosure(kb_id, files)

        return await _guard(call)

    @router.post("/v1/kb/{kb_id}/import")
    async def import_docs(kb_id: str, body: KbImportRequest) -> dict[str, Any]:
        async def call() -> dict[str, Any]:  # H-1：确认门先行，b64 物化后移至门后
            require_disclosure(body.confirmed_disclosure)
            staged = materialize_b64([(item.filename, item.content_b64) for item in body.files])
            return {"runs": await service.import_docs(kb_id, staged, confirmed_disclosure=True)}

        try:
            payload = await _guard(call)
        except ValueError as exc:  # 非法文件名拒（422，零落盘）
            raise HTTPException(422, detail={"message": str(exc)}) from exc
        return {"runs": [asdoc(run) for run in payload["runs"]]}

    @router.post("/v1/kb/{kb_id}/rebuild")
    async def rebuild(kb_id: str, body: KbConfirmRequest) -> dict[str, Any]:
        async def call() -> dict[str, Any]:  # 协程在 _guard 内先 await 再装帧
            return {"runs": await service.rebuild_index(kb_id, confirm=body.confirm)}

        payload = await _guard(call)
        return {"runs": [asdoc(run) for run in payload["runs"]]}

    @router.post("/v1/kb/{kb_id}/search")
    async def search(kb_id: str, body: KbSearchRequest) -> dict[str, Any]:
        return {
            "results": await _guard(lambda: service.search(kb_id, body.query, top_k=body.top_k))
        }

    return router
