"""本机会话标题批量查询面（§5.14.4；POST /v1/chat/sessions/lookup）。

票据与当前账号校验由壳层统一承担；本模块只做参数校验、按本页 session_ids
批量查询本机存在会话并返回安全标题映射，不上云、不读文件、不拉全量侧栏。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.session.sidebar import MAX_LOOKUP_SESSION_IDS, SessionLookupService
from uwork_kernel.transport.client import OfficialClientError


class SessionLookupPayload(BaseModel):
    session_ids: list[str]


def build_session_lookup_router(
    *, account_id: str, db_path: Path, official: Any
) -> APIRouter:
    router = APIRouter()
    service = SessionLookupService(account_id=account_id, db_path=db_path, official=official)

    @router.post("/v1/chat/sessions/lookup")
    async def post_session_lookup(payload: SessionLookupPayload) -> dict[str, Any]:
        unique = list(dict.fromkeys(payload.session_ids))
        if len(unique) == 0 or len(unique) > MAX_LOOKUP_SESSION_IDS:
            raise HTTPException(
                422,
                detail={"message": f"session_ids 须为 1..{MAX_LOOKUP_SESSION_IDS} 个会话 ID"},
            )
        if any(not isinstance(item, str) or item == "" or len(item) > 64 for item in unique):
            raise HTTPException(422, detail={"message": "session_ids 含非法会话 ID"})
        try:
            sessions = await service.lookup(unique)
        except OfficialClientError as exc:
            raise HTTPException(502, detail={"message": "会话查询失败"}) from exc
        return {"sessions": sessions}

    return router


__all__ = ["build_session_lookup_router"]
