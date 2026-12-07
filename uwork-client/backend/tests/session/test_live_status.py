"""五态事实投影（设计 §8.17.4/§8.17.7）：纯映射与真实库事实读取。"""

from __future__ import annotations

from pathlib import Path

import pytest

from uwork_kernel.platform import db
from uwork_kernel.session.live_status import (
    SessionFacts,
    TerminalFact,
    derive_status,
    load_facts,
    sidebar_status,
    status_fields,
)
from uwork_kernel.turn.store import PendingReplyStore


def _terminal(
    reply_id: str = "reply-t",
    finished: str | None = "completed",
    stop: str | None = None,
    at: str = "2026-12-07T10:00:00+00:00",
) -> TerminalFact:
    return TerminalFact(reply_id=reply_id, finished_reason=finished, stop_reason=stop, at=at)


def test_idle_without_facts() -> None:
    view = derive_status(SessionFacts(), "idle")

    assert (view.phase, view.waiting, view.unread_position, view.last_terminal_state) == (
        "idle", False, None, None,
    )


def test_active_round_is_running_even_if_official_idle() -> None:
    view = derive_status(SessionFacts(active=True, run_state="running"), "idle")

    assert (view.phase, view.waiting) == ("running", False)


def test_parked_status_with_local_round_waits_for_user() -> None:
    view = derive_status(SessionFacts(active=True, run_state="running"), "awaiting_permission")

    assert (view.phase, view.waiting) == ("running", True)


def test_waiting_admission_is_not_user_waiting() -> None:
    view = derive_status(
        SessionFacts(active=True, run_state="waiting_admission"), "awaiting_permission"
    )

    assert (view.phase, view.waiting) == ("running", False)


def test_accepted_dispatch_without_round_start_is_sending() -> None:
    view = derive_status(
        SessionFacts(accepted_at="2026-12-07T10:00:00+00:00",
                     latest_started_at="2026-12-07T09:00:00+00:00"),
        "idle",
    )

    assert view.phase == "sending"


def test_accepted_dispatch_after_round_start_is_not_sending() -> None:
    view = derive_status(
        SessionFacts(accepted_at="2026-12-07T09:00:00+00:00",
                     latest_started_at="2026-12-07T10:00:00+00:00"),
        "idle",
    )

    assert view.phase == "idle"


@pytest.mark.parametrize(
    ("terminal", "expected"),
    [
        (_terminal(finished="completed"), "idle"),
        (_terminal(finished="error"), "failed"),
        (_terminal(finished="interrupted"), "idle"),
        (_terminal(finished="partial_due_to_credit", stop="billing_stopped"), "idle"),
        (_terminal(finished=None, stop="BILLING_ROUND_INVALID"), "failed"),
    ],
)
def test_terminal_round_projects_failure(terminal: TerminalFact, expected: str) -> None:
    view = derive_status(SessionFacts(last_terminal=terminal), "idle")

    assert view.phase == expected
    assert view.unread_position == terminal.reply_id


@pytest.mark.parametrize(
    ("terminal", "expected"),
    [
        (_terminal(finished="completed"), "completed"),
        (_terminal(finished="error"), "failed"),
        (_terminal(finished="interrupted"), "interrupted"),
        (_terminal(finished="partial_due_to_credit", stop="billing_stopped"), "stopped"),
        (_terminal(finished="interrupted", stop="expired"), "expired"),
    ],
)
def test_last_terminal_state_mapping(terminal: TerminalFact, expected: str) -> None:
    view = derive_status(SessionFacts(last_terminal=terminal), "idle")
    assert view.last_terminal_state == expected


def test_failed_dispatch_after_terminal_round_wins() -> None:
    facts = SessionFacts(
        last_terminal=_terminal(finished="completed"),
        failed_at="2026-12-07T11:00:00+00:00",
    )

    assert derive_status(facts, "idle").phase == "failed"


def test_failed_dispatch_before_terminal_round_is_ignored() -> None:
    facts = SessionFacts(
        last_terminal=_terminal(finished="completed"),
        failed_at="2026-12-07T09:00:00+00:00",
    )

    assert derive_status(facts, "idle").phase == "idle"


def test_sidebar_status_folds_waiting_into_legacy_value() -> None:
    assert sidebar_status("running", False) == "running"
    assert sidebar_status("running", True) == "awaiting_confirmation"
    assert sidebar_status("sending", False) == "sending"


def test_status_fields_include_unread_and_terminal() -> None:
    fields = status_fields(SessionFacts(last_terminal=_terminal(finished="completed")), "idle")

    assert fields == {
        "phase": "idle",
        "waiting": False,
        "unread_position": "reply-t",
        "last_terminal_state": "completed",
    }


def test_load_facts_reads_real_rows(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path))
    account_dir = tmp_path / "accounts" / "account"
    db.init_databases(account_dir)
    store = PendingReplyStore(account_dir / "platform.db")
    store.upsert_started("reply-live", "session-a")
    store.upsert_started("reply-done", "session-a")
    store.transition("reply-done", run_state="terminal", close_finished_reason="completed")
    store.upsert_started("reply-bad", "session-b")
    store.transition("reply-bad", run_state="terminal", close_finished_reason="error")

    facts = load_facts(account_dir / "platform.db", "account")

    assert facts["session-a"].active is True
    assert facts["session-a"].last_terminal is not None
    assert facts["session-a"].last_terminal.reply_id == "reply-done"
    assert facts["session-b"].last_terminal is not None
    assert facts["session-b"].last_terminal.finished_reason == "error"