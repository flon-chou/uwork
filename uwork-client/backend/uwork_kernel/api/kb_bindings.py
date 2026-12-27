"""知识库空间绑定与会话挂接端点（US-CLI-206；§8.13／§8.19.4；ADR-038）。

- GET/POST/DELETE ``/v1/spaces/{space_id}/kbs``：空间绑定清单／绑定／解绑；
- GET ``/v1/kb/{kb_id}/spaces``：知识库已绑定的工作空间清单；
- GET/PUT ``/v1/sessions/{session_id}/knowledge-bases``：会话挂接清单／整体设置
  （写官方会话配置字段 ``knowledge_config.knowledge_base_ids``）。
"""

from __future__ import annotations

import inspect
from collections.abc import Callable
from typing import Any, cast

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.knowledge.base import KB_NOT_FOUND, KbError
from uwork_kernel.knowledge.bindings import (
    SESSION_KB_NOT_FOUND,
    SPACE_KB_DEFAULT_SPACE_FORBIDDEN,
    SPACE_KB_NOT_FOUND,
)
from uwork_kernel.platform.errors import error_to_http

_STATUS_BY_CODE = {
    KB_NOT_FOUND: 404,
    SPACE_KB_NOT_FOUND: 404,
    SESSION_KB_NOT_FOUND: 404,
    SPACE_KB_DEFAULT_SPACE_FORBIDDEN: 409,
}


class BindSpaceKbPayload(BaseModel):
    kb_id: str


class SetSessionKbsPayload(BaseModel):
    kb_ids: list[str]


def build_kb_bindings_router(service: Any) -> APIRouter:
    router = APIRouter()
    bindings = service.bindings

    async def _guard(call: Callable[[], Any]) -> Any:
        try:
            result = call()
            if inspect.isawaitable(result):
                result = await result
            return result
        except KbError as exc:
            raise error_to_http(exc, _STATUS_BY_CODE) from exc
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail={"message": str(exc)}) from exc

    @router.get("/v1/spaces/{space_id}/kbs")
    async def list_space_kbs(space_id: str) -> dict[str, Any]:
        return cast(
            dict[str, Any],
            await _guard(lambda: _wrap("kbs", bindings.list_space_kbs(space_id))),
        )

    @router.post("/v1/spaces/{space_id}/kbs")
    async def bind_space_kb(space_id: str, body: BindSpaceKbPayload) -> dict[str, Any]:
        return cast(
            dict[str, Any],
            await _guard(lambda: bindings.bind_space_kb(space_id, body.kb_id)),
        )

    @router.delete("/v1/spaces/{space_id}/kbs")
    async def unbind_space_kb(
        space_id: str, body: BindSpaceKbPayload
    ) -> dict[str, Any]:
        return cast(
            dict[str, Any],
            await _guard(lambda: bindings.unbind_space_kb(space_id, body.kb_id)),
        )

    @router.get("/v1/kb/{kb_id}/spaces")
    async def list_kb_spaces(kb_id: str) -> dict[str, Any]:
        return cast(
            dict[str, Any],
            await _guard(lambda: _wrap("spaces", bindings.list_kb_spaces(kb_id))),
        )

    @router.get("/v1/sessions/{session_id}/knowledge-bases")
    async def get_session_kbs(session_id: str) -> dict[str, Any]:
        return cast(
            dict[str, Any],
            await _guard(
                lambda: _wrap("kb_ids", bindings.get_session_kb_ids(session_id))
            ),
        )

    @router.put("/v1/sessions/{session_id}/knowledge-bases")
    async def set_session_kbs(
        session_id: str, body: SetSessionKbsPayload
    ) -> dict[str, Any]:
        return cast(
            dict[str, Any],
            await _guard(
                lambda: _wrap(
                    "kb_ids", bindings.set_session_kb_ids(session_id, body.kb_ids)
                )
            ),
        )

    return router


async def _wrap(key: str, awaitable: Any) -> dict[str, Any]:
    return {key: await awaitable}


__all__ = ["build_kb_bindings_router"]
