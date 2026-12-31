"""执行报告构建、终态判定与摘要/消耗口径（§10.7）。"""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace

from uwork_kernel.automation import report
from uwork_kernel.automation.schedule import iso_utc
from uwork_kernel.turn.ledger import (
    BILLING_INSUFFICIENT_CREDIT,
    BILLING_QUOTA_EXCEEDED,
    BILLING_ROUND_INVALID,
    BILLING_SUBJECT_SUSPENDED,
)

NOW = "2026-12-31T00:00:00+00:00"


def _record(**overrides: object) -> SimpleNamespace:
    values = {
        "run_state": "terminal",
        "close_finished_reason": "completed",
        "stop_reason": None,
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def test_outcome_maps_terminal_and_admission_rejection() -> None:
    assert report.outcome_from_record(_record()) == ("done", None, False)
    assert report.outcome_from_record(
        _record(close_finished_reason="partial_due_to_credit")
    ) == ("done", None, True)
    assert report.outcome_from_record(
        _record(stop_reason="credit_exhausted")
    ) == ("done", None, True)
    assert report.outcome_from_record(
        _record(stop_reason="billing_stopped")
    ) == ("done", None, True)
    assert report.outcome_from_record(
        _record(stop_reason="quota_exhausted")
    ) == ("failed", BILLING_QUOTA_EXCEEDED, False)
    assert report.outcome_from_record(
        _record(stop_reason="permission_revoked")
    ) == ("failed", BILLING_SUBJECT_SUSPENDED, False)
    assert report.outcome_from_record(
        _record(close_finished_reason="interrupted")
    ) == ("failed", report.FAILURE_INTERRUPTED, False)
    assert report.outcome_from_record(
        _record(close_finished_reason="error", stop_reason="error")
    ) == ("failed", report.FAILURE_EXECUTION, False)
    assert report.outcome_from_record(
        _record(close_finished_reason="error", stop_reason="SOME_CODE")
    ) == ("failed", "SOME_CODE", False)
    assert report.outcome_from_record(
        _record(run_state="admission_rejected", stop_reason=BILLING_INSUFFICIENT_CREDIT)
    ) == ("failed", BILLING_INSUFFICIENT_CREDIT, False)
    assert report.outcome_from_record(
        _record(run_state="admission_rejected", stop_reason=None)
    ) == ("failed", BILLING_ROUND_INVALID, False)


def test_summary_extracts_text_blocks_and_truncates() -> None:
    history = {
        "messages": [
            {
                "id": "reply-1",
                "role": "assistant",
                "content": [
                    {"type": "tool_call", "name": "Read"},
                    {"type": "text", "text": "  今日晴，\n适合出行  "},
                    {"type": "text", "text": "带伞"},
                ],
            }
        ]
    }
    assert report.summary_from_history(history, "reply-1") == "今日晴， 适合出行 带伞"
    assert report.summary_from_history(history, "missing") is None
    assert report.summary_from_history(None, "reply-1") is None
    assert (
        report.summary_from_history(
            {"messages": [{"id": "r", "role": "assistant", "content": "纯文本"}]}, "r"
        )
        == "纯文本"
    )
    long_text = "字" * 600
    truncated = report.truncate_summary(long_text)
    assert len(truncated) == report.SUMMARY_MAX
    assert truncated.endswith("…")


def test_summary_walks_round_to_last_text_and_stops_at_next_user_message() -> None:
    history = {
        "messages": [
            {"id": "u1", "role": "user", "content": "查天气"},
            {
                "id": "reply-1",
                "role": "assistant",
                "content": [{"type": "tool_call", "id": "t1", "name": "WebSearch"}],
            },
            {"id": "reply-1", "role": "assistant", "content": "正在查询"},
            {
                "id": "reply-1",
                "role": "assistant",
                "content": [{"type": "text", "text": "今天晴，22℃，适合出行"}],
            },
            {"id": "u2", "role": "user", "content": "下一轮"},
            {"id": "reply-2", "role": "assistant", "content": "下一轮答复"},
        ]
    }
    assert report.summary_from_history(history, "reply-1") == "今天晴，22℃，适合出行"
    # 本轮只有工具调用块（无正文）：不给固定假文案，交由调用方回落
    tool_only = {
        "messages": [
            {
                "id": "reply-9",
                "role": "assistant",
                "content": [{"type": "tool_call", "id": "t1", "name": "Read"}],
            }
        ]
    }
    assert report.summary_from_history(tool_only, "reply-9") is None


def test_credits_round_prefers_settled_then_accrued_then_observed() -> None:
    assert report.credits_of_round(
        {"status": "closed", "settled_credits": "12.5000", "accrued_credits": "13"}
    ) == 12.5
    assert report.credits_of_round({"status": "closed", "settled_credits": 3}) == 3
    assert report.credits_of_round(
        {"status": "open", "accrued_credits": "1.25", "observed_credits": "9"}
    ) == 1.25
    assert report.credits_of_round(
        {"status": "open", "accrued_credits": None, "observed_credits": "0.7500"}
    ) == 0.75
    assert report.credits_of_round({"status": "closed", "settled_credits": "bad"}) == 0
    assert report.credits_of_round(None) == 0


def test_build_report_contains_required_fields_and_fallbacks() -> None:
    occurrence = SimpleNamespace(
        planned_at="2026-12-31T07:30:00+00:00",
        created_at="2026-12-31T07:30:00+00:00",
        rerun_of=None,
    )
    done = report.build_report(
        status="done",
        occurrence=occurrence,
        started_at="2026-12-31T07:30:00.500000+00:00",
        finished_at="2026-12-31T07:31:00+00:00",
        credits_consumed=2,
        summary="结论",
    )
    assert done == {
        "status": "done",
        "partial_due_to_credit": False,
        "planned_at": "2026-12-31T07:30:00+00:00",
        "started_at": "2026-12-31T07:30:00.500000+00:00",
        "finished_at": "2026-12-31T07:31:00+00:00",
        "queued_ms": 500,
        "credits_consumed": 2,
        "summary": "结论",
    }
    failed = report.build_report(
        status="failed",
        occurrence=SimpleNamespace(
            planned_at="p", created_at="2026-12-31T07:30:00+00:00", rerun_of="missed-1"
        ),
        started_at=None,
        finished_at=NOW,
        failure_reason=BILLING_INSUFFICIENT_CREDIT,
    )
    assert failed["failure_reason"] == BILLING_INSUFFICIENT_CREDIT
    assert failed["credits_consumed"] == 0
    assert failed["queued_ms"] == 0
    assert failed["summary"] == "任务执行失败，未生成回复。"
    assert failed["rerun_of"] == "missed-1"
    partial = report.build_report(
        status="done",
        occurrence=occurrence,
        started_at=iso_utc(datetime(2026, 12, 31, 7, 30, tzinfo=UTC)),
        finished_at=NOW,
        partial_due_to_credit=True,
    )
    assert partial["partial_due_to_credit"] is True
    assert partial["summary"] == "积分不足，已提前收尾。"


def test_failure_code_of_uses_exception_code_attr() -> None:
    class Coded(RuntimeError):
        code = "SPACE_EXECUTION_ROOT_UNAVAILABLE"

    assert report.failure_code_of(Coded("x")) == "SPACE_EXECUTION_ROOT_UNAVAILABLE"
    assert report.failure_code_of(RuntimeError("x")) == "execution_error"
    assert report.failure_code_of(RuntimeError("x"), default="X") == "X"
