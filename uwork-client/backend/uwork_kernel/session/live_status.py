"""会话五态事实投影（设计 §8.17.4/§8.17.7；侧栏种子与状态推送共用）。

输入相同事实、产出同一 ``(phase, waiting)`` 映射，禁止聊天页与侧栏两套判定：

- 非终态 ``business_pending_reply``（含 admission_rejected 之外的未收尾轮）→
  ``running``；官方停驻态且确有本地未收尾轮 → ``waiting=true``；等待云端容量
  （``waiting_admission``）不算等待确认。
- 无进行中轮，但存在 ``accepted`` 派发且其后尚无轮行（REPLY_START）→ ``sending``。
- 无进行中轮与在途受理，按时间取最近一次结果：终态轮失败 / 派发失败 →
  ``failed``；否则 ``idle``。
- ``unread_position`` 为最近一次终态轮的 ``reply_id``；``last_terminal_state``
  由终态原因归一（completed/failed/interrupted/stopped/expired）。
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from uwork_kernel.platform.db import connect_db
from uwork_kernel.turn.contract import PARKED_STATUSES, product_state_of_finished

Phase = Literal["idle", "sending", "running", "failed"]
TerminalState = Literal["completed", "failed", "interrupted", "stopped", "expired"]

_TERMINAL_RUN_STATES = frozenset({"terminal", "admission_rejected"})


@dataclass(frozen=True, slots=True)
class TerminalFact:
    reply_id: str
    finished_reason: str | None
    stop_reason: str | None
    at: str | None


@dataclass(slots=True)
class SessionFacts:
    active: bool = False
    run_state: str | None = None
    latest_started_at: str | None = None
    last_terminal: TerminalFact | None = None
    accepted_at: str | None = None
    failed_at: str | None = None


@dataclass(frozen=True, slots=True)
class StatusView:
    phase: Phase
    waiting: bool
    unread_position: str | None
    last_terminal_state: TerminalState | None


def load_facts(db_path: Path, account_id: str) -> dict[str, SessionFacts]:
    """单账号事实批量读取（按会话聚合，避免按会话 N+1 查询）。"""
    facts: dict[str, SessionFacts] = {}
    with connect_db(db_path) as conn:
        pending_rows = conn.execute(
            "SELECT reply_id, session_id, run_state, started_at, terminal_at,"
            " close_finished_reason, stop_reason FROM business_pending_reply"
            " ORDER BY started_at, reply_id"
        ).fetchall()
        dispatch_rows = conn.execute(
            "SELECT owner_id, status, updated_at FROM business_chat_dispatch"
            " WHERE account_id=? AND owner_type='session'"
            " AND status IN ('accepted','failed') ORDER BY updated_at",
            (account_id,),
        ).fetchall()
    for reply_id, session_id, run_state, started_at, terminal_at, finished, stop in pending_rows:
        item = facts.setdefault(str(session_id), SessionFacts())
        started = str(started_at)
        item.latest_started_at = started
        state = str(run_state)
        if state not in _TERMINAL_RUN_STATES:
            item.active = True
            item.run_state = state
            continue
        item.last_terminal = TerminalFact(
            reply_id=str(reply_id),
            finished_reason=None if finished is None else str(finished),
            stop_reason=None if stop is None else str(stop),
            at=str(terminal_at) if terminal_at is not None else started,
        )
    for owner_id, status, updated_at in dispatch_rows:
        item = facts.setdefault(str(owner_id), SessionFacts())
        stamp = str(updated_at)
        if str(status) == "accepted":
            item.accepted_at = stamp
        else:
            item.failed_at = stamp
    return facts


def derive_status(facts: SessionFacts, raw_status: str) -> StatusView:
    """统一映射：官方 status 仅用于停驻态确认，绝不把 ``is_running`` 当输入。"""
    terminal = facts.last_terminal
    unread = terminal.reply_id if terminal is not None else None
    last_state = _terminal_state_of(terminal) if terminal is not None else None
    if facts.active:
        waiting = raw_status in PARKED_STATUSES and facts.run_state != "waiting_admission"
        return StatusView("running", waiting, unread, last_state)
    if _accepting(facts):
        return StatusView("sending", False, unread, last_state)
    if _failed(facts):
        return StatusView("failed", False, unread, last_state)
    return StatusView("idle", False, unread, last_state)


def _accepting(facts: SessionFacts) -> bool:
    """受理后尚无 REPLY_START 轮行（轮行 started_at 晚于受理时刻）。"""
    if facts.accepted_at is None:
        return False
    return facts.latest_started_at is None or facts.latest_started_at < facts.accepted_at


def _failed(facts: SessionFacts) -> bool:
    terminal = facts.last_terminal
    if terminal is not None and _terminal_state_of(terminal) == "failed":
        return True
    if facts.failed_at is None:
        return False
    return terminal is None or terminal.at is None or facts.failed_at > terminal.at


def _terminal_state_of(terminal: TerminalFact) -> TerminalState:
    if terminal.stop_reason == "expired":
        return "expired"
    product = product_state_of_finished(terminal.finished_reason)
    if product in ("completed", "interrupted", "stopped"):
        return product  # type: ignore[return-value]
    return "failed"


def sidebar_status(phase: Phase, waiting: bool) -> str:
    """侧栏行既有 ``status`` 字段（四态兼容）：running＋waiting 折叠为待确认。"""
    if phase == "running":
        return "awaiting_confirmation" if waiting else "running"
    return phase


def status_fields(facts: SessionFacts, raw_status: str) -> dict[str, Any]:
    """侧栏种子与状态条目的公共字段（不含标题/修订号/更新时间）。"""
    view = derive_status(facts, raw_status)
    return {
        "phase": view.phase,
        "waiting": view.waiting,
        "unread_position": view.unread_position,
        "last_terminal_state": view.last_terminal_state,
    }