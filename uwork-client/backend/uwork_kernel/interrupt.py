"""统一打断（聊天窗口重设计 Task 6 重写；设计 §10.4/§11.4；R-19 收口）。

旧实现 ``_settle_interrupted`` 直写旧 pending ``status`` 列与手拼 outbox
INSERT——对新 schema 必 500（R-19 已证），本版删除全部直写 SQL，收口为：

1. 官方透传：``ChatService.interrupt``（202 受理；运行中取消 chat-run 任务、
   HITL 挂起轮走同清理路径、空闲幂等 no-op，挂起工具确认由官方清理路径关闭）；
2. 本地收尾：会话仍有非终态 pending 时经
   ``RoundCloseCoordinator.mark_terminal(product_state="interrupted",
   finished_reason="interrupted", stop_reason=None)``——terminal 幂等、单
   outbox 行、``run_state``/``close_finished_reason``/``local_version`` 等新
   schema 列全经 store/coordinator，不手写 SQL；
3. 空闲会话（无在途轮）no-op 不建行；waiting_admission 轮同样打断官方挂起轮
   后本地收尾；BYOK 轮本地收尾且无财务 close（coordinator 按 billable 门控）。

端点返回 200＋安全摘要（reply_id/run_state）；重复打断幂等（无新结算行）。
打断收尾标注 ``finished_reason='interrupted'``，与 ``EMPTY_ASSISTANT_OUTPUT``
（空回复错误码）路径无关；官方清理路径产出 fallback 消息与
``ReplyEndEvent(INTERRUPTED)``，计费中间件按 §11.4 映射收敛。
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel


class InterruptPayload(BaseModel):
    """interrupt 请求体：agent_id=官方会话归属代理（客户端创建时已知）。"""

    agent_id: str


def build_interrupt_router(store: Any, close: Any) -> APIRouter:
    """§8.14 打断端点（POST /v1/chat/{session_id}/interrupt）。

    ``store``＝PendingReplyStore（非终态 pending 查找经 ``list_nonterminal``）；
    ``close``＝RoundCloseCoordinator 形制（``mark_terminal`` 单一收口）。
    """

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
        view = None
        # 同会话多条非终态行时只收口 started_at 最早一条；异常堆积行由恢复扫描兜底（审查 P2-4 口径）
        record = next(
            (item for item in store.list_nonterminal() if item.session_id == session_id),
            None,
        )
        if record is not None:
            # coordinator 单一收口：terminal 幂等、单 outbox 行、billable 才有财务 close
            view = await close.mark_terminal(
                record.reply_id,
                product_state="interrupted",
                finished_reason="interrupted",
                stop_reason=None,
            )
        return {
            "session_id": session_id,
            "accepted": True,
            "reply_id": view.reply_id if view is not None else None,
            "run_state": view.run_state if view is not None else None,
        }

    return router
