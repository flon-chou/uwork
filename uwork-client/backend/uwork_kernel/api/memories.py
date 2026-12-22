"""§8.13 记忆与 dream 端点（GET/DELETE memories、POST dream）。"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.knowledge.dream import (
    DreamService,
    delete_space_memory,
    list_space_memories,
    trigger_space_dream,
)
from uwork_kernel.model.config import ModelConfigUnavailable, model_config_http_error
from uwork_kernel.turn.auxiliary import AuxiliaryRoundError


class DreamPayload(BaseModel):
    """dream 请求体：source 省缺=manual（记忆页按钮）；idle 供客户端空闲调度。"""

    source: str = "manual"


def build_dream_router(service: DreamService, manager: Any) -> APIRouter:
    router = APIRouter()

    @router.get("/v1/spaces/{space_id}/memories")
    async def list_memories(space_id: str) -> dict[str, object]:
        try:
            entries = await list_space_memories(service, manager, space_id)
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
        return {
            "memories": [
                {
                    "id": entry.id,
                    "kind": entry.kind,
                    "title": entry.title,
                    "content": entry.content,
                    "updated_at": entry.updated_at,
                }
                for entry in entries
            ]
        }

    @router.delete("/v1/spaces/{space_id}/memories/{memory_id}")
    async def delete_memory(space_id: str, memory_id: str) -> dict[str, object]:
        try:
            await delete_space_memory(service, manager, space_id, memory_id)
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
        except ModelConfigUnavailable as exc:
            raise model_config_http_error(exc) from exc
        except AuxiliaryRoundError as exc:
            raise HTTPException(
                status_code=exc.status_code,
                detail={"code": exc.code, "message": exc.message},
            ) from exc
        return {"deleted": True}

    @router.post("/v1/spaces/{space_id}/dream")
    async def trigger_dream(
        space_id: str, payload: DreamPayload | None = None
    ) -> dict[str, object]:
        source = payload.source if payload is not None else "manual"
        try:
            run = await trigger_space_dream(service, manager, space_id, source)
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail={"message": str(exc)}) from exc
        except ModelConfigUnavailable as exc:
            raise model_config_http_error(exc) from exc
        except AuxiliaryRoundError as exc:
            raise HTTPException(
                status_code=exc.status_code,
                detail={"code": exc.code, "message": exc.message},
            ) from exc
        return {
            "space_id": run.space_id,
            "source": run.source,
            "ran": run.ran,
            "reason": run.reason,
            "triggered_at": run.triggered_at,
        }

    return router
