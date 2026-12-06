"""统一打断的本地收尾（聊天窗口重设计 Task 6 重写；设计 §10.4/§11.4；R-19 收口）。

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

打断收尾标注 ``finished_reason='interrupted'``，与 ``EMPTY_ASSISTANT_OUTPUT``
（空回复错误码）路径无关；官方清理路径产出 fallback 消息与
``ReplyEndEvent(INTERRUPTED)``，计费中间件按 §11.4 映射收敛。
"""

from __future__ import annotations

from typing import Any


async def close_interrupted_round(store: Any, close: Any, session_id: str) -> Any | None:
    """打断后的本地收尾；无在途轮返回 None（不建行）。

    ``store``＝PendingReplyStore（非终态 pending 查找经 ``list_nonterminal``）；
    ``close``＝RoundCloseCoordinator 形制（``mark_terminal`` 单一收口）。
    同会话多条非终态行时只收口 started_at 最早一条；异常堆积行由恢复扫描兜底。
    """
    records = (item for item in store.list_nonterminal() if item.session_id == session_id)
    record = next(records, None)
    if record is None:
        return None
    # coordinator 单一收口：terminal 幂等、单 outbox 行、billable 才有财务 close
    return await close.mark_terminal(
        record.reply_id,
        product_state="interrupted",
        finished_reason="interrupted",
        stop_reason=None,
    )
