"""产品执行轮存储（聊天窗口重设计 Task 2；软件设计 §2.7.2）。

``business_pending_reply`` 契约（设计 §7.2）：
- ``reply_id`` 官方主键；``upsert_started`` 在 REPLY_START 首次写入，同 reply 读既有。
- ``local_version`` 是本地状态 CAS 轴：每次状态更新递增；与云端 state_version
  不同轴，互不充当对方 CAS 值。
- terminal 不可逆；interrupt 同样使用 run_state；admission_rejected 被恢复扫描
  视为终态，官方 error 终态不得覆盖 admission_rejected（设计 §11.4）。
- ``list_nonterminal`` 排除 terminal 与 admission_rejected（不重复恢复/封账）。
- ``worked_ms``/``segment_started_at``＝净执行时长计时（2026-12-01 五轮反馈，
  术语表 A.2.4）：``begin_segment``/``accumulate`` 由 RoundTimingMiddleware
  在 invocation 入口/出口调用，挂起等待不计；计时写不递增 local_version。
"""

from __future__ import annotations

import json
import os
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Final

from uwork_kernel.platform import lifecycle
from uwork_kernel.platform.db import tx_db

PENDING_COLUMNS = (
    "reply_id, session_id, space_id, model_id, billable, batch_state,"
    " admission_status, rejection_code, run_state, stop_reason, expires_at,"
    " local_version, close_intent, close_finished_reason, started_at,"
    " committed_at, terminal_at, worked_ms, segment_started_at, monitor_json,"
    " owner_pid, owner_epoch, round_kind"
)

# 恢复/封账视为终态的 run_state（设计 §11.4：admission_rejected 不重复预检）。
_TERMINAL_STATES: Final[frozenset[str]] = frozenset({"terminal", "admission_rejected"})


class PendingReplyStateError(RuntimeError):
    """pending 状态机 misuse（内部编程错误，无产品错误码）。"""


@dataclass(frozen=True, slots=True)
class PendingReplyRecord:
    """``business_pending_reply`` 行投影（字段与 DDL 一一对应）。"""

    reply_id: str
    session_id: str
    space_id: str | None
    model_id: str | None
    billable: bool
    batch_state: str
    admission_status: str
    rejection_code: str | None
    run_state: str
    stop_reason: str | None
    expires_at: str | None
    local_version: int
    close_intent: str | None
    close_finished_reason: str | None
    started_at: str
    committed_at: str | None
    terminal_at: str | None
    worked_ms: int
    segment_started_at: str | None
    monitor_json: str | None = None
    owner_pid: int | None = None
    owner_epoch: str | None = None
    round_kind: str = "chat"


class _Unset:
    """「未传参」哨兵：区别于显式传 None（清空字段）。"""

    __slots__ = ()


UNSET: Final = _Unset()
FieldValue = str | None | _Unset


def _record_from_row(row: tuple[object, ...]) -> PendingReplyRecord:
    return PendingReplyRecord(
        reply_id=str(row[0]),
        session_id=str(row[1]),
        space_id=row[2] if row[2] is None else str(row[2]),
        model_id=row[3] if row[3] is None else str(row[3]),
        billable=bool(row[4]),
        batch_state=str(row[5]),
        admission_status=str(row[6]),
        rejection_code=row[7] if row[7] is None else str(row[7]),
        run_state=str(row[8]),
        stop_reason=row[9] if row[9] is None else str(row[9]),
        expires_at=row[10] if row[10] is None else str(row[10]),
        local_version=int(str(row[11])),
        close_intent=row[12] if row[12] is None else str(row[12]),
        close_finished_reason=row[13] if row[13] is None else str(row[13]),
        started_at=str(row[14]),
        committed_at=row[15] if row[15] is None else str(row[15]),
        terminal_at=row[16] if row[16] is None else str(row[16]),
        worked_ms=int(str(row[17])),
        segment_started_at=row[18] if row[18] is None else str(row[18]),
        monitor_json=row[19] if row[19] is None else str(row[19]),
        owner_pid=int(str(row[20])) if row[20] is not None else None,
        owner_epoch=row[21] if row[21] is None else str(row[21]),
        round_kind=str(row[22]),
    )


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


class PendingReplyStore:
    """``business_pending_reply`` 读写全契约（单账号运行时）。"""

    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path

    def upsert_started(
        self,
        reply_id: str,
        session_id: str,
        *,
        space_id: str | None = None,
        model_id: str | None = None,
        billable: bool = True,
        batch_state: str = "unknown",
        admission_status: str = "in_progress",
        expires_at: str | None = None,
        round_kind: str = "chat",
    ) -> PendingReplyRecord:
        """轮首次写入（running/in_progress/local_version=1）；同 reply 读既有。"""
        if round_kind not in ("chat", "auxiliary"):
            raise ValueError(f"非法 round_kind：{round_kind!r}")
        with tx_db(self._db_path) as conn:
            # 归属进程随行落库（pid＋启动墙钟，§11.8 恢复扫描跨进程防护）
            conn.execute(
                "INSERT INTO business_pending_reply (" + PENDING_COLUMNS + ") VALUES"
                " (?, ?, ?, ?, ?, ?, ?, NULL, 'running', NULL, ?, 1, NULL, NULL, ?,"
                " NULL, NULL, 0, NULL, NULL, ?, ?, ?) ON CONFLICT(reply_id) DO NOTHING",
                (
                    reply_id,
                    session_id,
                    space_id,
                    model_id,
                    int(billable),
                    batch_state,
                    admission_status,
                    expires_at,
                    _utc_now(),
                    os.getpid(),
                    lifecycle.owner_epoch(),
                    round_kind,
                ),
            )
            return self._read(conn, reply_id)  # type: ignore[return-value]

    def begin_segment(self, reply_id: str) -> None:
        """写入当前段起点墙钟（invocation 入口；live 投影基准，五轮反馈）。

        计时写不递增 local_version（遥测量，非状态 CAS 轴）；行尚不存在
        （billing 在 REPLY_START 之后才建行，RoundTimingMiddleware 逐事件
        重试至成功）或已 terminal 时静默 no-op——遥测缺失不阻断轮次。
        """
        with tx_db(self._db_path) as conn:
            conn.execute(
                "UPDATE business_pending_reply SET segment_started_at=?"
                " WHERE reply_id=? AND run_state NOT IN ('terminal')",
                (_utc_now(), reply_id),
            )

    def accumulate(self, reply_id: str, delta_ms: int) -> None:
        """累加净执行时长并清空段起点（invocation 出口，try/finally 调用）。

        delta_ms 传入前已按 ``max(0, …)`` 归零负值；终态行同样累加（计时
        与状态机解耦，terminal 不可逆不受影响）；行不存在＝无从计时，
        静默 no-op（finally 不得掩盖原异常）。
        """
        clamped = max(0, int(delta_ms))
        with tx_db(self._db_path) as conn:
            conn.execute(
                "UPDATE business_pending_reply SET"
                " worked_ms=worked_ms+?, segment_started_at=NULL"
                " WHERE reply_id=?",
                (clamped, reply_id),
            )

    def get(self, reply_id: str) -> PendingReplyRecord | None:
        with tx_db(self._db_path) as conn:
            return self._read(conn, reply_id)

    def list_session(self, session_id: str, reply_ids: list[str]) -> list[PendingReplyRecord]:
        """只读当前历史页关联轮，包含终态，不全量加载会话监控。"""
        if not reply_ids:
            return []
        with tx_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT " + PENDING_COLUMNS + " FROM business_pending_reply"
                " WHERE session_id=? AND reply_id IN (" + ",".join("?" for _ in reply_ids)
                + ") ORDER BY started_at, reply_id", (session_id, *reply_ids),
            ).fetchall()
        return [_record_from_row(row) for row in rows]

    def latest_for_session(self, session_id: str) -> PendingReplyRecord | None:
        """该会话最近一轮（含终态）：快照 latest_round 的唯一取数口。"""
        with tx_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT " + PENDING_COLUMNS + " FROM business_pending_reply"
                " WHERE session_id=? ORDER BY started_at DESC, reply_id DESC LIMIT 1",
                (session_id,),
            ).fetchone()
        return _record_from_row(row) if row is not None else None

    def update_monitor(self, reply_id: str,
                       change: Callable[[dict[str, Any]], None]) -> PendingReplyRecord:
        """事务内基于最新快照归并；事实允许补齐，绝不改写轮终态。"""
        with tx_db(self._db_path) as conn:
            conn.execute("BEGIN IMMEDIATE")
            current = self._read(conn, reply_id)
            if current is None:
                raise PendingReplyStateError(f"pending 不存在：{reply_id}")
            monitor = json.loads(current.monitor_json) if current.monitor_json else {
                "schema_version": 1, "capability_references": [], "capabilities": [],
                "resources": [], "coverage": [],
            }
            before = json.dumps(monitor, sort_keys=True, ensure_ascii=False)
            change(monitor)
            after = json.dumps(monitor, sort_keys=True, ensure_ascii=False)
            if current.monitor_json is None or after != before:
                conn.execute(
                    "UPDATE business_pending_reply SET monitor_json=?,"
                    " local_version=local_version+1 WHERE reply_id=? AND local_version=?",
                    (after, reply_id, current.local_version),
                )
            result = self._read(conn, reply_id)
            assert result is not None
            return result

    def clear_monitor(self, reply_id: str) -> PendingReplyRecord:
        """编辑截断：清被截断轮监控快照（不删用户文件）；无快照零改动。"""
        with tx_db(self._db_path) as conn:
            current = self._read(conn, reply_id)
            if current is None:
                raise PendingReplyStateError(f"pending 不存在：{reply_id}")
            if current.monitor_json is not None:
                conn.execute(
                    "UPDATE business_pending_reply SET monitor_json=NULL,"
                    " local_version=local_version+1 WHERE reply_id=?",
                    (reply_id,),
                )
            result = self._read(conn, reply_id)
            assert result is not None
            return result

    def list_nonterminal(self) -> list[PendingReplyRecord]:
        """恢复扫描口径：排除 terminal 与 admission_rejected（设计 §11.4）。"""
        with tx_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT " + PENDING_COLUMNS + " FROM business_pending_reply"
                " WHERE run_state NOT IN ('terminal','admission_rejected')"
                " ORDER BY started_at, reply_id"
            ).fetchall()
        return [_record_from_row(row) for row in rows]

    def transition(
        self,
        reply_id: str,
        *,
        run_state: FieldValue = UNSET,
        admission_status: FieldValue = UNSET,
        rejection_code: FieldValue = UNSET,
        batch_state: FieldValue = UNSET,
        stop_reason: FieldValue = UNSET,
        close_intent: FieldValue = UNSET,
        close_finished_reason: FieldValue = UNSET,
        expected_local_version: int | None = None,
    ) -> PendingReplyRecord:
        """条件状态迁移：任一字段实际变化即递增 local_version；terminal 不可逆。

        - 显式传 None 表示清空该字段；不传（UNSET）表示不改动。
        - 落 terminal 时自动写 ``terminal_at``（若未显式提供）。
        - admission_rejected 之后 run_state 不得被覆盖（官方 error 不掩盖预检拒绝）。
        - expected_local_version 非空时按该版本条件写，版本已变抛 PendingReplyStateError。
        """
        updates: dict[str, str | None] = {}
        for column, value in (
            ("run_state", run_state),
            ("admission_status", admission_status),
            ("rejection_code", rejection_code),
            ("batch_state", batch_state),
            ("stop_reason", stop_reason),
            ("close_intent", close_intent),
            ("close_finished_reason", close_finished_reason),
        ):
            if value is UNSET:
                continue
            updates[column] = None if value is None else str(value)
        with tx_db(self._db_path) as conn:
            current = self._read(conn, reply_id)
            if current is None:
                raise PendingReplyStateError(f"pending 不存在：{reply_id}")
            if (
                expected_local_version is not None
                and current.local_version != expected_local_version
            ):
                raise PendingReplyStateError("local_version 已变化，条件写失败")
            changed = {
                column: value
                for column, value in updates.items()
                if getattr(current, column) != value
            }
            if not changed:
                return current  # 幂等：无实际变化不递增版本
            if current.run_state == "terminal":
                raise PendingReplyStateError("pending 已 terminal，状态不可逆")
            if (
                current.run_state == "admission_rejected"
                and changed.get("run_state") not in (None, "admission_rejected")
            ):
                raise PendingReplyStateError("admission_rejected 不允许被覆盖")
            if (
                changed.get("run_state") in ("terminal", "admission_rejected")
                and current.terminal_at is None
            ):
                changed["terminal_at"] = _utc_now()
            set_clause = ", ".join(f"{column}=?" for column in changed)
            where = " WHERE reply_id=? AND run_state NOT IN ('terminal')"
            params: list[object] = [*changed.values(), reply_id]
            if expected_local_version is not None:
                where += " AND local_version=?"
                params.append(expected_local_version)
            cursor = conn.execute(
                "UPDATE business_pending_reply SET " + set_clause
                + ", local_version=local_version+1" + where,
                params,
            )
            if cursor.rowcount == 0:  # 并发竞态：以库内终态/最新版本为准
                raise PendingReplyStateError("pending 已 terminal 或版本已变，条件写失败")
            return self._read(conn, reply_id)  # type: ignore[return-value]

    def has_newer_reply_started(self, session_id: str, started_at: str) -> bool:
        """同会话是否已有更晚开始的轮（官方按会话串行，后轮开跑即前轮锁已释放）。"""
        with tx_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT 1 FROM business_pending_reply"
                " WHERE session_id=? AND started_at > ? LIMIT 1",
                (session_id, started_at),
            ).fetchone()
        return row is not None

    def mark_committed(self, reply_id: str) -> PendingReplyRecord:
        """settle outbox ack 后写财务封账完成时刻。

        仅实际变更（committed_at 从空到有）时递增 local_version；幂等重复 ack
        不递增（DDL 口径：每次实际变更的状态更新才递增）。
        """
        with tx_db(self._db_path) as conn:
            cursor = conn.execute(
                "UPDATE business_pending_reply SET committed_at=?,"
                " local_version=local_version+1"
                " WHERE reply_id=? AND committed_at IS NULL",
                (_utc_now(), reply_id),
            )
            if cursor.rowcount == 0 and self._read(conn, reply_id) is None:
                raise PendingReplyStateError(f"pending 不存在：{reply_id}")
            return self._read(conn, reply_id)  # type: ignore[return-value]

    @staticmethod
    def _read(conn: sqlite3.Connection, reply_id: str) -> PendingReplyRecord | None:
        row = conn.execute(
            "SELECT " + PENDING_COLUMNS + " FROM business_pending_reply"
            " WHERE reply_id=?",
            (reply_id,),
        ).fetchone()
        return _record_from_row(row) if row is not None else None
