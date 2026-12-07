"""会话手动改名薄路由（设计 §8.14 ``PATCH /v1/sessions/{session_id}/title``）。

只做载荷解析与错误映射，命名/校验/官方 PATCH 编排在 session.title 服务。
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, ValidationError

from uwork_kernel.session.title import SessionRenameService, SessionTitleInvalid
from uwork_kernel.transport.client import OfficialClientError


class SessionTitleCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str


def register_title_route(router: APIRouter, titles: SessionRenameService) -> None:
    @router.patch("/v1/sessions/{session_id}/title")
    async def patch_title(session_id: str, request: Request) -> dict[str, Any]:
        try:
            command = SessionTitleCommand.model_validate(await request.json())
        except (ValueError, ValidationError) as exc:
            raise HTTPException(
                422, detail={"message": "载荷须为 {name: str}"}
            ) from exc
        try:
            return await titles.rename_manual(session_id, command.name)
        except SessionTitleInvalid as exc:
            raise HTTPException(
                422, detail={"code": exc.code, "message": str(exc)}
            ) from exc
        except LookupError as exc:
            raise HTTPException(
                404, detail={"message": "会话不存在或不属于当前账号"}
            ) from exc
        except OfficialClientError as exc:
            if exc.status_code == 409:
                raise HTTPException(
                    409, detail={"message": "会话运行中，结束后可改名"}
                ) from exc
            if exc.status_code == 404:
                raise HTTPException(
                    404, detail={"message": "会话不存在或不属于当前账号"}
                ) from exc
            raise HTTPException(502, detail={"message": str(exc)}) from exc