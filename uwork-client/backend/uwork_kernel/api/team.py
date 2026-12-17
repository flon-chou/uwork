"""团队详情薄路由（设计 §8.14 ``GET /v1/chat/{session_id}/team``）。

只做错误映射，读取编排在 session.team 服务。
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException

from uwork_kernel.session.team import TeamDetailService
from uwork_kernel.transport.client import OfficialClientError


def register_team_route(router: APIRouter, teams: TeamDetailService) -> None:
    @router.get("/v1/chat/{session_id}/team")
    async def get_team(session_id: str) -> dict[str, Any]:
        try:
            return await teams.team_detail(session_id)
        except LookupError as exc:
            raise HTTPException(
                404, detail={"message": "会话不存在或不属于当前账号"}
            ) from exc
        except OfficialClientError as exc:
            raise HTTPException(502, detail={"message": str(exc)}) from exc
