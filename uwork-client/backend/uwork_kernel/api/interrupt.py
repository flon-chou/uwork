"""§8.14 统一打断端点（POST /v1/chat/{session_id}/interrupt）。"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from uwork_kernel.turn.interrupt import close_interrupted_round


class InterruptPayload(BaseModel):
    """interrupt 请求体：agent_id=官方会话归属代理（客户端创建时已知）。"""

    agent_id: str


def build_interrupt_router(store: Any, close: Any) -> APIRouter:
    """``store``＝PendingReplyStore；``close``＝RoundCloseCoordinator 形制。"""

    router = APIRouter()

    @router.post("/v1/chat/{session_id}/interrupt")
    async def interrupt(
        session_id: str, payload: InterruptPayload, request: Request
    ) -> dict[str, object]:
        user_id = request.headers.get("x-user-id", "")
        chat_service = request.app.state.chat_service  # 官方 DI 面（deps.get_chat_service 同源）
        try:
            await chat_service.interrupt(user_id, session_id, payload.agent_id)
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
        view = await close_interrupted_round(store, close, session_id)
        return {
            "session_id": session_id,
            "accepted": True,
            "reply_id": view.reply_id if view is not None else None,
            "run_state": view.run_state if view is not None else None,
        }

    return router
