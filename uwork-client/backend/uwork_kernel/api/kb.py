"""``/v1/kb`` 本地端点面（§8.13；票据门后）——文件经 b64 载体过 IPC。"""

from __future__ import annotations

import inspect
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.knowledge.importer import ImportFile, materialize_b64
from uwork_kernel.knowledge.projection import project_created_kb
from uwork_kernel.knowledge.service import (
    KB_CONFIRM_REQUIRED,
    KB_DISCLOSURE_REQUIRED,
    KB_EMBEDDING_LOCKED,
    KB_EMBEDDING_UNAVAILABLE,
    KB_NOT_FOUND,
    KbError,
    KbService,
    require_disclosure,
)
from uwork_kernel.model.config import ModelConfigUnavailable, model_config_http_error
from uwork_kernel.platform.errors import error_to_http
from uwork_kernel.turn.auxiliary import AuxiliaryRoundError

_STATUS_BY_CODE = {
    KB_NOT_FOUND: 404,
    KB_CONFIRM_REQUIRED: 422,
    KB_EMBEDDING_LOCKED: 409,
    KB_EMBEDDING_UNAVAILABLE: 409,
    KB_DISCLOSURE_REQUIRED: 400,
}


class ImportFilePayload(BaseModel):
    filename: str
    content_b64: str


class KbCreateRequest(BaseModel):
    name: str
    description: str = ""


class KbImportRequest(BaseModel):
    files: list[ImportFilePayload]
    confirmed_disclosure: bool = False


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
            raise error_to_http(exc, _STATUS_BY_CODE) from exc
        except ModelConfigUnavailable as exc:
            raise model_config_http_error(exc) from exc
        except AuxiliaryRoundError as exc:
            raise HTTPException(
                status_code=exc.status_code,
                detail={"code": exc.code, "message": exc.message},
            ) from exc
        except ValueError as exc:
            raise HTTPException(422, detail={"message": str(exc)}) from exc

    @router.get("/v1/kb")
    async def list_kbs() -> dict[str, Any]:
        async def call() -> dict[str, Any]:
            return {"kbs": await service.list_kbs()}

        return await _guard(call)

    @router.post("/v1/kb")
    async def create_kb(body: KbCreateRequest) -> dict[str, Any]:
        async def call() -> dict[str, Any]:
            meta = await service.create_kb(body.name, description=body.description)
            return project_created_kb(
                kb_id=meta.kb_id,
                name=meta.name,
                description=meta.description,
                created_at=meta.created_at,
            )

        return await _guard(call)

    @router.delete("/v1/kb/{kb_id}")
    async def delete_kb(kb_id: str, body: KbConfirmRequest) -> dict[str, Any]:
        return await _guard(lambda: service.delete_kb(kb_id, confirm=body.confirm))

    @router.get("/v1/kb/{kb_id}/docs")
    async def list_docs(kb_id: str, keyword: str | None = None) -> dict[str, Any]:
        async def call() -> dict[str, Any]:
            docs = await service.list_docs(kb_id, keyword=keyword)
            return {"docs": docs}

        return await _guard(call)

    @router.post("/v1/kb/{kb_id}/disclosure")
    async def disclosure(kb_id: str, body: KbImportRequest) -> dict[str, Any]:
        files = [
            ImportFile(path=Path("/dev/null"), filename=f.filename)
            for f in body.files
        ]
        return await _guard(lambda: service.cloud_embedding_disclosure(kb_id, files))

    @router.post("/v1/kb/{kb_id}/import")
    async def import_docs(kb_id: str, body: KbImportRequest) -> dict[str, Any]:
        async def call() -> dict[str, Any]:  # H-1：确认门先行，b64 物化后移至门后
            require_disclosure(body.confirmed_disclosure)
            staged = materialize_b64(
                [(item.filename, item.content_b64) for item in body.files]
            )
            runs = await service.import_docs(kb_id, staged, confirmed_disclosure=True)
            return {"runs": runs}

        payload = await _guard(call)
        return {"runs": payload["runs"]}

    @router.post("/v1/kb/{kb_id}/rebuild")
    async def rebuild(kb_id: str, body: KbConfirmRequest) -> dict[str, Any]:
        async def call() -> dict[str, Any]:  # 协程在 _guard 内先 await 再装帧
            runs = await service.rebuild_index(kb_id, confirm=body.confirm)
            return {"runs": runs}

        payload = await _guard(call)
        return {"runs": payload["runs"]}

    @router.post("/v1/kb/{kb_id}/search")
    async def search(kb_id: str, body: KbSearchRequest) -> dict[str, Any]:
        return {
            "results": await _guard(
                lambda: service.search(kb_id, body.query, top_k=body.top_k)
            )
        }

    return router
