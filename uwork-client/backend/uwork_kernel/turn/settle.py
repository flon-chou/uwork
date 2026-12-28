"""settle outbox 唯一投递器（聊天窗口重设计 Task 4；设计 §11.6）。

- 扫描 ``business_settle_outbox`` pending 行投递云端 close：2xx 在同一事务标
  acked 并写 ``committed_at``；仅 409 重查权威终态后 ack。404/不可达/open 均
  按指数退避保留（R-15：404 不能证明无轮；云端租期扫描兜底）。
  终态入列后 ``kick()`` 立即唤醒投递（辅助轮无会话锁阻塞，收口即释放并发名额），
  30 秒周期扫描保留为兜底。
- 兜底补扫 pending 表：terminal 无 outbox 行（历史崩溃窗口）按 pending 记录
  补建并入列；batch unknown＋close_intent 行交 coordinator 核对（可达即收口）。
- reply_id 唯一：同轮只 close 一次（INSERT OR IGNORE＋uq reply_id 兜底）。

R-6：app.py 在账号运行时 startup 启动、shutdown 按相反顺序停止（取消任务并
等待当前扫描收尾）。
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Final

from uwork_kernel.platform.db import tx_db
from uwork_kernel.turn.contract import (
    CLOUD_TERMINAL_STATUSES,
    BatchState,
    insert_outbox_row,
    product_state_of_finished,
)
from uwork_kernel.turn.ledger import CloudRoundUnavailable
from uwork_kernel.turn.store import PendingReplyStore

OUTBOX_SCAN_INTERVAL_SECONDS: Final = 30.0
_BACKOFF_BASE_SECONDS: Final = 5.0
_BACKOFF_MAX_SECONDS: Final = 300.0
_OUTBOX_COLUMNS = "id, reply_id, payload_json"


def _utc_now() -> datetime:
    return datetime.now(UTC)


class SettleOutboxWorker:
    """pending outbox 与 terminal/unknown pending 的唯一投递器。"""

    def __init__(
        self,
        db_path: Path,
        store: PendingReplyStore,
        cloud: Any,
        close: Any,
        *,
        interval_seconds: float = OUTBOX_SCAN_INTERVAL_SECONDS,
        run_active: Callable[[str], Awaitable[bool]] | None = None,
    ) -> None:
        self._db_path = db_path
        self._store = store
        self._cloud = cloud
        self._close = close  # RoundCloseCoordinator 形制（mark_terminal）
        self._interval = interval_seconds
        # 官方会话锁仍在（含锁内自动命名）时不得置云端终态；无门（单测）按空闲处理。
        self._run_active = run_active
        self._task: asyncio.Task[None] | None = None
        self._wake = asyncio.Event()
        self.stopped = False

    # —— 生命周期（R-6） ——

    async def start(self) -> None:
        self.stopped = False
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        """取消循环任务并等待当前扫描/在途请求收尾（shutdown 反序停止）。"""
        self.stopped = True
        task = self._task
        self._task = None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    def kick(self) -> None:
        """唤醒等待中的扫描，立即投递新入列 outbox（周期扫描保留为兜底）。"""
        self._wake.set()

    async def _loop(self) -> None:
        while not self.stopped:
            try:
                await self.run_once()
            except Exception:
                pass  # 单轮失败不阻断周期扫描
            try:
                await asyncio.wait_for(self._wake.wait(), timeout=self._interval)
            except TimeoutError:
                pass
            self._wake.clear()

    # —— 扫描主流程 ——

    async def run_once(self) -> None:
        """先兜底补扫 pending 表（核对/补建入列），再统一投递（单轮收敛）。"""
        await self._sweep_pending()
        await self._deliver_outbox()

    async def _deliver_outbox(self) -> None:
        with tx_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT " + _OUTBOX_COLUMNS + " FROM business_settle_outbox"
                " WHERE status='pending' AND next_attempt_at<=?"
                " ORDER BY created_at, id",
                (_utc_now().isoformat(),),
            ).fetchall()
        for row in rows:
            await self._deliver(str(row[0]), str(row[1]), str(row[2]))

    async def _deliver(self, row_id: str, reply_id: str, payload_json: str) -> None:
        payload = _payload_of(payload_json)
        if await self._blocked_by_run({**payload, "reply_id": reply_id}):
            return  # 官方仍持会话锁：本轮命名/收尾尚未结束，下一轮扫描再投递
        finished = payload.get("finished_reason")
        stop = payload.get("stop_reason")
        finished_text = str(finished) if finished else "error"
        stop_text = str(stop) if stop else None
        try:
            response = await self._cloud.close(reply_id, finished_text, stop_text)
        except Exception:
            self._backoff(row_id)  # 网络/未持有登录态：退避保留
            return
        status = response.status_code
        if 200 <= status < 300:
            self._ack(row_id, reply_id)
            return
        if status == 409:
            # 仅 409＋权威轮读终态可 ack；open/不可达/404 都保留重试
            cloud_round = await self._cloud_round(reply_id)
            if cloud_round is not None and str(
                cloud_round.get("status")
            ) in CLOUD_TERMINAL_STATUSES:
                self._ack(row_id, reply_id)
                return
            self._backoff(row_id)
            return
        # R-15：close 的 404 与轮读 404 均不能证明无轮；401/403/5xx 同样保留
        self._backoff(row_id)

    async def _sweep_pending(self) -> None:
        # ① batch unknown＋close_intent：交 coordinator 核对（可达即收口）
        for record in self._store.list_nonterminal():
            if (
                record.batch_state == BatchState.UNKNOWN
                and record.close_intent is not None
            ):
                if await self._blocked_by_run(
                    {"session_id": record.session_id, "reply_id": record.reply_id}
                ):
                    continue
                try:
                    await self._close.mark_terminal(
                        reply_id=record.reply_id,
                        product_state=product_state_of_finished(
                            record.close_finished_reason
                        ),
                        finished_reason=record.close_finished_reason,
                        stop_reason=record.stop_reason,
                    )
                except Exception:
                    continue  # 单行失败跳过，下轮再核对
        # ② terminal 无 committed 且无 outbox 行（崩溃窗口）：补建入列
        with tx_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT reply_id, session_id, close_finished_reason, stop_reason,"
                " billable, round_kind FROM business_pending_reply"
                " WHERE run_state='terminal' AND committed_at IS NULL AND billable=1"
                " ORDER BY terminal_at, reply_id"
            ).fetchall()
        for row in rows:
            reply_id, session_id = str(row[0]), str(row[1])
            if self._has_outbox_row(reply_id):
                continue  # 在途投递由 _deliver_outbox 负责
            with tx_db(self._db_path) as conn:
                insert_outbox_row(
                    conn,
                    reply_id,
                    session_id,
                    str(row[2]) if row[2] is not None else None,
                    str(row[3]) if row[3] is not None else None,
                    round_kind=str(row[5]),
                )

    # —— 内部 ——

    async def _blocked_by_run(self, payload: dict[str, Any]) -> bool:
        """后轮已开始即证明前轮释放了官方会话锁，不应阻塞前轮封账。"""
        session_id = payload.get("session_id")
        if self._run_active is None or not isinstance(session_id, str) or not session_id:
            return False
        reply_id = payload.get("reply_id")
        if not isinstance(reply_id, str) or not reply_id:
            return True  # 无法确认本轮：宁迟不早
        try:
            locked = bool(await self._run_active(session_id))
        except Exception:
            return True  # 无法确认运行结束＝不封账（宁迟不早）
        if not locked:
            return False
        record = self._store.get(reply_id)
        if record is None or record.started_at is None:
            return True
        return not self._store.has_newer_reply_started(session_id, record.started_at)

    def _has_outbox_row(self, reply_id: str) -> bool:
        with tx_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT 1 FROM business_settle_outbox WHERE reply_id=?", (reply_id,)
            ).fetchone()
        return row is not None

    async def _cloud_round(self, reply_id: str) -> dict[str, Any] | None:
        """轮读重查；404 与不可达均为 unknown，不能确认无轮。"""
        try:
            result: dict[str, Any] | None = await self._cloud.get_round(reply_id)
            return result
        except CloudRoundUnavailable:
            return None
        except Exception:
            return None

    def _ack(self, row_id: str, reply_id: str) -> None:
        """同一事务标 acked＋写 committed_at/local_version；其他 DB 错误上抛。"""
        now = _utc_now().isoformat()
        with tx_db(self._db_path) as conn:
            conn.execute(
                "UPDATE business_settle_outbox SET status='acked' WHERE id=?",
                (row_id,),
            )
            conn.execute(
                "UPDATE business_pending_reply SET committed_at=?,"
                " local_version=local_version+1"
                " WHERE reply_id=? AND committed_at IS NULL",
                (now, reply_id),
            )

    def _backoff(self, row_id: str) -> None:
        """指数退避保留（5s 起步、封顶 300s；云端租期扫描兜底）。"""
        with tx_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT attempt_count FROM business_settle_outbox WHERE id=?",
                (row_id,),
            ).fetchone()
            if row is None:
                return
            attempts = int(row[0]) + 1
            delay = min(_BACKOFF_BASE_SECONDS * (2 ** (attempts - 1)),
                        _BACKOFF_MAX_SECONDS)
            conn.execute(
                "UPDATE business_settle_outbox SET attempt_count=?,"
                " next_attempt_at=? WHERE id=?",
                (attempts, (_utc_now() + timedelta(seconds=delay)).isoformat(), row_id),
            )


def _payload_of(payload_json: str) -> dict[str, Any]:
    try:
        parsed = json.loads(payload_json)
    except ValueError:
        return {}
    return parsed if isinstance(parsed, dict) else {}
