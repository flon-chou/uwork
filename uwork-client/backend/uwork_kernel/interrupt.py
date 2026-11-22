"""打断当前轮（T-a07；US-CLI-53；§8.13 interrupt 行/P-10e 核证）。

透传官方停止端点语义：``ChatService.interrupt(user_id, session_id,
agent_id)``（官方 202 受理；运行中→取消 chat-run 任务，HITL 挂起轮→同清理
路径，空闲→幂等 no-op——挂起工具确认一并取消由官方清理路径覆盖）。

产品收尾（官方透传面之上的内核侧工作，P-10e）：

- 已产生 usage 的在途 reply（``business_pending_reply`` status=pending，
  行由计费中间件轮起时落）→ 同事务闭合为 ``interrupted``＋写结算批次
  （``business_settle_outbox``，payload ``finished_reason='interrupted'``）；
- 竞态幂等：``business_settle_outbox.reply_id`` 唯一索引兜底——末事件已落
  后重复打断/结算不重复落账（仅首笔成功）；
- 打断不产生空正文错误码：收尾以 ``finished_reason='interrupted'' 标注，
  与 ``EMPTY_ASSISTANT_OUTPUT``（空回复错误码）路径无关；官方清理路径本身
  产出 fallback 消息与 ``ReplyEndEvent(INTERRUPTED)``。
"""

from __future__ import annotations

import contextlib
import json
import secrets
import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel


@dataclass(frozen=True)
class InterruptResult:
    """打断结果（settled=本次是否落收尾结算；False=无在途轮或已结算）。"""

    session_id: str
    accepted: bool
    reply_id: str | None
    settled: bool
    reason: str


class InterruptPayload(BaseModel):
    """interrupt 请求体：agent_id=官方会话归属代理（客户端创建时已知）。"""

    agent_id: str


def _settle_interrupted(db_path: Path, session_id: str) -> tuple[str | None, bool]:
    """在途 reply 打断收尾：闭合 pending＋结算批次（reply_id 幂等）。

    返回 (reply_id, settled)；无在途轮=(None, False)；已有同 reply 批次
    （竞态末事件先落）=(reply_id, False)。
    """
    now = datetime.now(UTC).isoformat()
    with contextlib.closing(sqlite3.connect(db_path)) as conn:
        with conn:
            row = conn.execute(
                "SELECT reply_id FROM business_pending_reply"
                " WHERE session_id=? AND status='pending' ORDER BY started_at"
                " DESC LIMIT 1",
                (session_id,),
            ).fetchone()
            if row is None:
                return None, False
            reply_id = str(row[0])
            conn.execute(
                "UPDATE business_pending_reply SET status='interrupted',"
                " committed_at=? WHERE reply_id=? AND status='pending'",
                (now, reply_id),
            )
            payload = json.dumps(
                {
                    "kind": "round_settle",
                    "finished_reason": "interrupted",  # 打断收尾标注（非错误码）
                    "reply_id": reply_id,
                    "session_id": session_id,
                    "occurred_at": now,
                },
                ensure_ascii=False,
                sort_keys=True,
            )
            try:
                conn.execute(
                    "INSERT INTO business_settle_outbox"
                    " (id, reply_id, payload_json, status, attempt_count,"
                    "  next_attempt_at, created_at) VALUES (?, ?, ?, 'pending', 0, ?, ?)",
                    (
                        f"stl{secrets.token_hex(5)}",
                        reply_id,
                        payload,
                        now,
                        now,
                    ),
                )
            except sqlite3.IntegrityError:
                # 竞态：末事件已落同 reply 批次（uq reply_id）——不重复结算
                return reply_id, False
    return reply_id, True


def build_interrupt_router(account_dir_of: Any) -> APIRouter:
    """§8.13 打断端点（POST /v1/chat/{session_id}/interrupt）。

    ``account_dir_of(session_id)`` 注入账号目录解析（app.py 装配时闭包
    runtime_paths.account_dir）。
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
        account_dir = account_dir_of(session_id)
        reply_id, settled = _settle_interrupted(account_dir / "platform.db", session_id)
        if settled:
            reason = "已打断：在途轮按已产生 usage 收尾（finished_reason=interrupted）"
        elif reply_id is not None:
            reason = "已打断：结算批次已存在（竞态幂等，不重复结算）"
        else:
            reason = "已打断：无在途轮（官方幂等 no-op）"
        result = InterruptResult(
            session_id=session_id,
            accepted=True,
            reply_id=reply_id if settled else (reply_id if reply_id is not None else None),
            settled=settled,
            reason=reason,
        )
        return {
            "session_id": result.session_id,
            "accepted": result.accepted,
            "reply_id": result.reply_id,
            "settled": result.settled,
            "reason": result.reason,
        }

    return router
