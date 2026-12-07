"""会话状态推送路由（设计 §8.17.4；主进程唯一订阅）。

独立于 ``api/chat.py``（已顶格 400 行）：只做 SSE 帧输出，事实/修订号在
``session/status_stream``。内核票据由全局中间件校验。
"""

from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import StreamingResponse

from uwork_kernel.session.status_stream import SessionStatusHub, session_event_stream


def build_session_status_router(hub: SessionStatusHub) -> APIRouter:
    router = APIRouter()

    @router.get("/v1/chat/sessions/stream")
    async def get_session_status_stream() -> StreamingResponse:
        return StreamingResponse(
            session_event_stream(hub),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    return router