"""陈旧停驻态判定、官方 interrupt 收敛与编辑/发送前置（2026-12-06 修复）。"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

from uwork_kernel.session.status import (
    edit_block_reason,
    effective_status,
    repair_stale_parked,
    repair_stale_parked_before_send,
)

ACCOUNT = "account-status"
SESSION = "session-1"
AGENT = "agent-1"


class RecordingOfficial:
    def __init__(self, statuses: list[str]) -> None:
        self.statuses = list(statuses)
        self.calls: list[str] = []
        self.interrupts: list[tuple[str, str]] = []
        self.queued: list[dict[str, Any]] = []

    async def status(self, agent_id: str, session_id: str) -> dict[str, Any]:
        self.calls.append("status")
        value = self.statuses.pop(0) if len(self.statuses) > 1 else self.statuses[0]
        return {"status": value}

    async def interrupt(self, agent_id: str, session_id: str) -> None:
        self.interrupts.append((agent_id, session_id))

    async def queue(self, agent_id: str, session_id: str) -> list[dict[str, Any]]:
        self.calls.append("queue")
        return self.queued


class Pending:
    def __init__(self, session_ids: list[str] | None = None) -> None:
        self.records = [SimpleNamespace(session_id=s) for s in session_ids or []]

    def list_nonterminal(self) -> list[Any]:
        return self.records


class Dispatches:
    def __init__(self, records: list[Any] | None = None) -> None:
        self.records = records or []

    def list_by_owner(self, account_id: str, owner_type: str, owner_id: str) -> list[Any]:
        return self.records


def test_effective_status_only_stale_without_unresolved_round() -> None:
    assert effective_status("awaiting_permission", has_unresolved_round=False) == "idle"
    assert (
        effective_status("awaiting_permission", has_unresolved_round=True)
        == "awaiting_permission"
    )
    assert effective_status("running", has_unresolved_round=False) == "running"


async def test_repair_waits_out_running_then_returns_idle() -> None:
    official = RecordingOfficial(["awaiting_permission", "running", "idle"])
    status = await repair_stale_parked(
        official, Pending(), Dispatches(), ACCOUNT, AGENT, SESSION,
        raw_status="awaiting_permission", attempts=3, interval_seconds=0.001,
    )
    assert status == "idle"
    assert official.interrupts == [(AGENT, SESSION)]


async def test_repair_projects_idle_when_cleanup_never_settles() -> None:
    official = RecordingOfficial(["awaiting_permission", "running"])
    status = await repair_stale_parked(
        official, Pending(), Dispatches(), ACCOUNT, AGENT, SESSION,
        raw_status="awaiting_permission", attempts=2, interval_seconds=0.001,
    )
    assert status == "idle"
    assert official.interrupts == [(AGENT, SESSION)]


async def test_repair_leaves_real_parked_round_untouched() -> None:
    official = RecordingOfficial(["awaiting_permission"])
    status = await repair_stale_parked(
        official, Pending([SESSION]), Dispatches(), ACCOUNT, AGENT, SESSION,
        raw_status="awaiting_permission", attempts=1, interval_seconds=0.001,
    )
    assert status == "awaiting_permission"
    assert official.calls == []


async def test_repair_skips_when_dispatch_in_flight() -> None:
    dispatch = SimpleNamespace(status="dispatching", client_message_id="cmid-other")
    official = RecordingOfficial(["awaiting_permission"])
    status = await repair_stale_parked(
        official, Pending(), Dispatches([dispatch]), ACCOUNT, AGENT, SESSION,
        raw_status="awaiting_permission", attempts=1, interval_seconds=0.001,
    )
    assert status == "awaiting_permission"
    assert official.interrupts == []


async def test_repair_before_send_excludes_reconciling_dispatch() -> None:
    dispatch = SimpleNamespace(status="unknown", client_message_id="cmid-self")
    official = RecordingOfficial(["awaiting_permission", "awaiting_permission", "idle"])
    status = await repair_stale_parked_before_send(
        official, Pending(), Dispatches([dispatch]), ACCOUNT, AGENT, SESSION, "cmid-self",
    )
    assert status == "idle"
    assert official.interrupts == [(AGENT, SESSION)]


async def test_edit_block_reason_allows_stale_and_blocks_real_parked() -> None:
    official = RecordingOfficial(["awaiting_permission"])
    assert (
        await edit_block_reason(official, Pending(), Dispatches(), ACCOUNT, AGENT, SESSION)
        is None
    )
    blocked = await edit_block_reason(
        official, Pending([SESSION]), Dispatches(), ACCOUNT, AGENT, SESSION
    )
    assert blocked == "会话存在未收尾执行轮，禁止编辑"


async def test_edit_block_reason_blocks_running_and_queue() -> None:
    running = RecordingOfficial(["running"])
    assert (
        await edit_block_reason(running, Pending(), Dispatches(), ACCOUNT, AGENT, SESSION)
        == "会话非 idle，禁止编辑"
    )
    queued = RecordingOfficial(["idle"])
    queued.queued = [{"id": "q"}]
    assert (
        await edit_block_reason(queued, Pending(), Dispatches(), ACCOUNT, AGENT, SESSION)
        == "官方待发送队列非空，禁止编辑"
    )