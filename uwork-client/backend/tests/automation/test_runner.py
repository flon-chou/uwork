"""单次发生执行编排（§10.4）：发送链选项、终态等待、摘要/消耗与失败显式落库。"""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

from uwork_kernel.automation.errors import AUTOMATION_MODEL_INVALID, AutomationError
from uwork_kernel.automation.runner import OccurrenceRunner
from uwork_kernel.automation.schedule import iso_utc

NOW = datetime(2026, 12, 31, 7, 30, tzinfo=UTC)


class _ModelChoice:
    def __init__(self, result: str | Exception = "m-default") -> None:
        self.result = result
        self.calls: list[tuple[Any, str]] = []

    async def resolve(self, model_id: object, *, space_id: str) -> str:
        self.calls.append((model_id, space_id))
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


class _Pending:
    def __init__(self) -> None:
        self.latest: Any = None
        self.records: dict[str, Any] = {}

    def latest_for_session(self, session_id: str) -> Any:
        return self.latest

    def get(self, reply_id: str) -> Any:
        return self.records.get(reply_id)


class _Send:
    def __init__(
        self,
        *,
        status: str = "accepted",
        session_id: str | None = "sess-1",
        agent_id: str | None = "agent-1",
        error_code: str | None = None,
        error: Exception | None = None,
        read_status: str = "accepted",
        read_error: str | None = None,
        cmid_provider: Any = None,
    ) -> None:
        self.status = status
        self.session_id = session_id
        self.agent_id = agent_id
        self.error_code = error_code
        self.error = error
        self.read_status = read_status
        self.read_error = read_error
        self.commands: list[tuple[Any, str | None, str | None]] = []
        self.read_calls = 0
        self.cmid: str | None = None
        self._cmid_provider = cmid_provider

    async def send(
        self, command: Any, *, session_name: str | None = None, session_mode: str | None = None
    ) -> Any:
        self.commands.append((command, session_name, session_mode))
        self.cmid = command.client_message_id
        if self._cmid_provider is not None:
            self._cmid_provider()
        if self.error is not None:
            raise self.error
        return SimpleNamespace(
            status=self.status, session_id=self.session_id,
            agent_id=self.agent_id, error_code=self.error_code,
        )

    async def read(self, cmid: str) -> Any:
        self.read_calls += 1
        return SimpleNamespace(status=self.read_status, error_code=self.read_error)


class _Official:
    def __init__(self, send: _Send, messages: list[dict[str, Any]] | None = None) -> None:
        self._send = send
        self._messages = messages or []
        self.history_calls = 0
        self.dynamic = False
        self.session_model: str | None = None
        self.patch_error: Exception | None = None
        self.patch_calls: list[tuple[str, str, dict[str, Any]]] = []
        self.credential_calls = 0
        self.session_status = "running"
        self.status_calls = 0
        self.interrupts: list[tuple[str, str]] = []
        self.on_interrupt: Any = None
        self.paged_factory: Any = None

    async def status(self, agent_id: str, session_id: str) -> dict[str, Any]:
        self.status_calls += 1
        return {"status": self.session_status}

    async def interrupt(self, agent_id: str, session_id: str) -> None:
        self.interrupts.append((agent_id, session_id))
        if self.on_interrupt is not None:
            self.on_interrupt()

    async def locate_session(self, session_id: str) -> dict[str, Any] | None:
        if self.session_model is None:
            return None
        return {
            "agent_id": "agent-1",
            "session": {
                "id": session_id,
                "config": {"chat_model_config": {"model": self.session_model}},
            },
        }

    async def ensure_credential(self, data: dict[str, Any]) -> str:
        self.credential_calls += 1
        return "cred-new"

    async def patch_session(
        self, agent_id: str, session_id: str, config: dict[str, Any]
    ) -> dict[str, Any]:
        self.patch_calls.append((agent_id, session_id, config))
        if self.patch_error is not None:
            raise self.patch_error
        return {"ok": True}

    async def history(
        self, agent_id: str, session_id: str, *, before: str | None = None, limit: int = 200
    ) -> dict[str, Any]:
        self.history_calls += 1
        if self.dynamic:
            pool = [
                {"id": "u1", "role": "user", "metadata": {"client_message_id": self._send.cmid}},
                {
                    "id": "reply-2",
                    "role": "assistant",
                    "content": [{"type": "text", "text": "合并结论"}],
                },
            ]
        elif self.paged_factory is not None:
            pool = list(self.paged_factory())
        else:
            pool = self._messages
        end = len(pool)
        if before is not None:
            end = [str(item.get("id")) for item in pool].index(before)
        start = max(0, end - limit)
        return {
            "messages": pool[start:end],
            "has_more": start > 0,
            "event_cursor": None,
        }


class _Models:
    def __init__(self, resolved: dict[str, Any]) -> None:
        self.resolved = resolved
        self.calls: list[str] = []

    def resolve(self, model_id: str) -> dict[str, Any]:
        self.calls.append(model_id)
        return self.resolved


class _Billing:
    def __init__(self, cloud_round: Any = None, error: Exception | None = None) -> None:
        self.cloud_round = cloud_round
        self.error = error
        self.calls: list[str] = []

    async def get_round(self, reply_id: str) -> Any:
        self.calls.append(reply_id)
        if self.error is not None:
            raise self.error
        return self.cloud_round


def _occurrence(**snapshot_overrides: Any) -> Any:
    snapshot: dict[str, Any] = {
        "name": "每日天气与出行提醒",
        "prompt": "查今天天气",
        "space_id": "sp-1",
        "model_id": None,
        "output_mode": "new_session",
        "unattended": True,
    }
    snapshot.update(snapshot_overrides)
    return SimpleNamespace(
        id="occ-1", task_id="task-1", planned_at=iso_utc(NOW),
        created_at=iso_utc(NOW), rerun_of=None, definition_snapshot=snapshot,
    )


def _definition(**overrides: Any) -> Any:
    values = {"space_id": "sp-1", "merged_session_id": None, "name": "任务名"}
    values.update(overrides)
    return SimpleNamespace(**values)


def _pending_record(**overrides: Any) -> Any:
    values: dict[str, Any] = {
        "reply_id": "reply-1",
        "started_at": iso_utc(NOW),
        "run_state": "terminal",
        "close_finished_reason": "completed",
        "stop_reason": None,
        "billable": True,
        "batch_state": "yes",
    }
    values.update(overrides)
    return SimpleNamespace(**values)


async def test_new_session_run_builds_done_outcome_and_uses_unattended_mode() -> None:
    pending = _Pending()
    pending.latest = _pending_record()
    send = _Send()
    official = _Official(send, [
        {"id": "reply-1", "role": "assistant", "content": [{"type": "text", "text": "今日晴 22℃"}]}
    ])
    billing = _Billing({"status": "closed", "settled_credits": "1.5000"})
    model_choice = _ModelChoice("m-default")
    sessions: list[tuple[Any, str, bool]] = []
    runner = OccurrenceRunner(
        official=official, send=send, pending=pending, billing=billing,
        model_choice=model_choice, poll_interval=0.001, reconcile_interval=10.0,
        clock=lambda: NOW,
    )
    outcome = await runner.run(
        _occurrence(), _definition(), started_at=iso_utc(NOW),
        on_session=lambda occ, sid, is_new: sessions.append((occ.id, sid, is_new)),
    )

    assert outcome.status == "done"
    assert outcome.failure_reason is None
    assert outcome.partial_due_to_credit is False
    assert outcome.summary == "今日晴 22℃"
    assert outcome.credits_consumed == 1.5
    assert model_choice.calls == [(None, "sp-1")]
    assert len(send.commands) == 1
    command, session_name, session_mode = send.commands[0]
    assert command.owner_type == "draft"
    assert command.owner_id == "occ-1"
    assert command.payload.text == "查今天天气"
    assert command.payload.model_id == "m-default"
    assert command.payload.space_id == "sp-1"
    assert session_name == "每日天气与出行提醒"
    assert session_mode == "dont_ask"
    assert sessions == [("occ-1", "sess-1", True)]
    assert billing.calls == ["reply-1"]


async def test_unattended_false_uses_default_permission_mode() -> None:
    pending = _Pending()
    pending.latest = _pending_record()
    send = _Send()
    runner = OccurrenceRunner(
        official=_Official(send), send=send, pending=pending,
        billing=_Billing({"status": "closed", "settled_credits": 0}),
        model_choice=_ModelChoice("m-default"), poll_interval=0.001,
        clock=lambda: NOW,
    )
    outcome = await runner.run(
        _occurrence(unattended=False), _definition(), started_at=iso_utc(NOW)
    )
    assert outcome.status == "done"
    assert send.commands[0][2] == "accept_edits"


async def test_admission_rejected_maps_failure_without_credits() -> None:
    pending = _Pending()
    pending.latest = _pending_record(
        run_state="admission_rejected", stop_reason="BILLING_INSUFFICIENT_CREDIT"
    )
    send = _Send()
    billing = _Billing({"status": "closed", "settled_credits": "99"})
    runner = OccurrenceRunner(
        official=_Official(send), send=send, pending=pending, billing=billing,
        model_choice=_ModelChoice("m-default"), poll_interval=0.001,
        clock=lambda: NOW,
    )
    outcome = await runner.run(
        _occurrence(), _definition(), started_at=iso_utc(NOW)
    )
    assert outcome.status == "failed"
    assert outcome.failure_reason == "BILLING_INSUFFICIENT_CREDIT"
    assert outcome.credits_consumed == 0
    assert billing.calls == []


async def test_partial_due_to_credit_is_done_with_flag() -> None:
    pending = _Pending()
    pending.latest = _pending_record(
        close_finished_reason="partial_due_to_credit", stop_reason="billing_stopped"
    )
    send = _Send()
    runner = OccurrenceRunner(
        official=_Official(send), send=send, pending=pending,
        billing=_Billing({"status": "closed", "settled_credits": "2"}),
        model_choice=_ModelChoice("m-default"), poll_interval=0.001,
        clock=lambda: NOW,
    )
    outcome = await runner.run(
        _occurrence(), _definition(), started_at=iso_utc(NOW)
    )
    assert outcome.status == "done"
    assert outcome.failure_reason is None
    assert outcome.partial_due_to_credit is True
    assert outcome.credits_consumed == 2


async def test_merged_mode_reuses_session_and_verifies_reply_from_history() -> None:
    pending = _Pending()
    pending.records["reply-2"] = _pending_record(reply_id="reply-2")
    send = _Send(session_id="sess-merged")
    official = _Official(send)
    official.dynamic = True
    sessions: list[tuple[Any, str, bool]] = []
    runner = OccurrenceRunner(
        official=official, send=send, pending=pending,
        billing=_Billing({"status": "closed", "settled_credits": "1"}),
        model_choice=_ModelChoice("m-default"), poll_interval=0.001,
        clock=lambda: NOW,
    )
    outcome = await runner.run(
        _occurrence(output_mode="merged"),
        _definition(merged_session_id="sess-merged"),
        started_at=iso_utc(NOW),
        on_session=lambda occ, sid, is_new: sessions.append((occ.id, sid, is_new)),
    )
    assert outcome.status == "done"
    assert outcome.summary == "合并结论"
    command, session_name, session_mode = send.commands[0]
    assert command.owner_type == "session"
    assert command.owner_id == "sess-merged"
    assert session_name is None
    assert session_mode == "dont_ask"
    assert sessions == [("occ-1", "sess-merged", False)]


async def test_model_resolution_failure_fails_without_sending() -> None:
    send = _Send()
    runner = OccurrenceRunner(
        official=_Official(send), send=send, pending=_Pending(),
        billing=_Billing(None),
        model_choice=_ModelChoice(
            AutomationError(AUTOMATION_MODEL_INVALID, "模型不可用")
        ),
        poll_interval=0.001, clock=lambda: NOW,
    )
    outcome = await runner.run(
        _occurrence(), _definition(), started_at=iso_utc(NOW)
    )
    assert outcome.status == "failed"
    assert outcome.failure_reason == AUTOMATION_MODEL_INVALID
    assert send.commands == []


async def test_send_exception_code_is_recorded_as_failure_reason() -> None:
    class _SpaceFailure(RuntimeError):
        code = "SPACE_EXECUTION_ROOT_UNAVAILABLE"

    send = _Send(error=_SpaceFailure("工作目录不可用"))
    runner = OccurrenceRunner(
        official=_Official(send), send=send, pending=_Pending(),
        billing=_Billing(None), model_choice=_ModelChoice("m-default"),
        poll_interval=0.001, clock=lambda: NOW,
    )
    outcome = await runner.run(
        _occurrence(), _definition(), started_at=iso_utc(NOW)
    )
    assert outcome.status == "failed"
    assert outcome.failure_reason == "SPACE_EXECUTION_ROOT_UNAVAILABLE"


async def test_send_not_accepted_reports_error_code() -> None:
    send = _Send(status="unknown", error_code="CHAT_RESULT_UNKNOWN")
    runner = OccurrenceRunner(
        official=_Official(send), send=send, pending=_Pending(),
        billing=_Billing(None), model_choice=_ModelChoice("m-default"),
        poll_interval=0.001, clock=lambda: NOW,
    )
    outcome = await runner.run(
        _occurrence(), _definition(), started_at=iso_utc(NOW)
    )
    assert outcome.status == "failed"
    assert outcome.failure_reason == "CHAT_RESULT_UNKNOWN"


async def test_dispatch_reconcile_failure_is_surfaced() -> None:
    send = _Send(read_status="failed", read_error="CHAT_DISPATCH_ORPHANED")
    runner = OccurrenceRunner(
        official=_Official(send), send=send, pending=_Pending(),
        billing=_Billing(None), model_choice=_ModelChoice("m-default"),
        poll_interval=0.001, reconcile_interval=0.0, clock=lambda: NOW,
    )
    outcome = await runner.run(
        _occurrence(), _definition(), started_at=iso_utc(NOW)
    )
    assert outcome.status == "failed"
    assert outcome.failure_reason == "CHAT_DISPATCH_ORPHANED"
    assert send.read_calls >= 1


async def test_non_billable_round_skips_credit_read() -> None:
    pending = _Pending()
    pending.latest = _pending_record(billable=False, batch_state="no")
    billing = _Billing({"status": "closed", "settled_credits": "5"})
    runner = OccurrenceRunner(
        official=_Official(_Send()), send=_Send(), pending=pending,
        billing=billing, model_choice=_ModelChoice("m-default"),
        poll_interval=0.001, clock=lambda: NOW,
    )
    outcome = await runner.run(
        _occurrence(), _definition(), started_at=iso_utc(NOW)
    )
    assert outcome.status == "done"
    assert outcome.credits_consumed == 0
    assert billing.calls == []


async def test_unattended_false_uses_remembered_permission_mode() -> None:
    pending = _Pending()
    pending.latest = _pending_record()
    send = _Send()
    runner = OccurrenceRunner(
        official=_Official(send), send=send, pending=pending,
        billing=_Billing({"status": "closed", "settled_credits": 0}),
        model_choice=_ModelChoice("m-default"),
        default_permission=lambda: "default",
        poll_interval=0.001, clock=lambda: NOW,
    )
    outcome = await runner.run(
        _occurrence(unattended=False), _definition(), started_at=iso_utc(NOW)
    )
    assert outcome.status == "done"
    assert send.commands[0][2] == "default"


async def test_unattended_false_invalid_remembered_mode_falls_back() -> None:
    pending = _Pending()
    pending.latest = _pending_record()
    send = _Send()
    runner = OccurrenceRunner(
        official=_Official(send), send=send, pending=pending,
        billing=_Billing({"status": "closed", "settled_credits": 0}),
        model_choice=_ModelChoice("m-default"),
        default_permission=lambda: "bogus",
        poll_interval=0.001, clock=lambda: NOW,
    )
    outcome = await runner.run(
        _occurrence(unattended=False), _definition(), started_at=iso_utc(NOW)
    )
    assert outcome.status == "done"
    assert send.commands[0][2] == "accept_edits"


async def test_parked_round_is_interrupted_and_fails_as_interrupted() -> None:
    pending = _Pending()
    pending.latest = _pending_record()
    send = _Send()
    official = _Official(send)
    official.session_status = "awaiting_permission"

    def _after_interrupt() -> None:
        official.session_status = "idle"
        pending.latest = _pending_record(
            run_state="terminal", close_finished_reason="interrupted", stop_reason=None
        )

    official.on_interrupt = _after_interrupt
    runner = OccurrenceRunner(
        official=official, send=send, pending=pending,
        billing=_Billing({"status": "closed", "settled_credits": 0}),
        model_choice=_ModelChoice("m-default"),
        poll_interval=0.001, reconcile_interval=0.0, clock=lambda: NOW,
    )
    outcome = await runner.run(_occurrence(), _definition(), started_at=iso_utc(NOW))
    assert official.interrupts == [("agent-1", "sess-1")]
    assert outcome.status == "failed"
    assert outcome.failure_reason == "interrupted"


async def test_parked_round_staying_parked_fails_without_waiting() -> None:
    pending = _Pending()
    pending.latest = _pending_record(run_state="running", close_finished_reason=None)
    send = _Send()
    official = _Official(send)
    official.session_status = "awaiting_permission"
    runner = OccurrenceRunner(
        official=official, send=send, pending=pending,
        billing=_Billing(None), model_choice=_ModelChoice("m-default"),
        poll_interval=0.001, reconcile_interval=0.0, clock=lambda: NOW,
    )
    outcome = await runner.run(_occurrence(), _definition(), started_at=iso_utc(NOW))
    assert official.interrupts == [("agent-1", "sess-1")]  # 只打断一次
    assert outcome.status == "failed"
    assert outcome.failure_reason == "interrupted"
    assert outcome.credits_consumed == 0


async def test_merged_round_is_found_beyond_first_history_page() -> None:
    pending = _Pending()
    pending.records["reply-9"] = _pending_record(reply_id="reply-9")
    send = _Send(session_id="sess-merged")
    official = _Official(send)
    filler = [
        {"id": f"m-{index}", "role": "assistant", "content": []} for index in range(260)
    ]
    official.paged_factory = lambda: [
        {"id": "u1", "role": "user", "metadata": {"client_message_id": send.cmid}},
        {
            "id": "reply-9",
            "role": "assistant",
            "content": [{"type": "text", "text": "今日晴"}],
        },
        *filler,
    ]
    runner = OccurrenceRunner(
        official=official, send=send, pending=pending,
        billing=_Billing({"status": "closed", "settled_credits": "1"}),
        model_choice=_ModelChoice("m-default"),
        poll_interval=0.001, reconcile_interval=0.0, clock=lambda: NOW,
    )
    outcome = await runner.run(
        _occurrence(output_mode="merged"),
        _definition(merged_session_id="sess-merged"),
        started_at=iso_utc(NOW),
    )
    assert outcome.status == "done"
    assert outcome.summary == "今日晴"
    assert official.history_calls >= 2  # 分页取全才找到本轮用户消息


class _SwitchConflict(RuntimeError):
    status_code = 409


async def test_merged_mode_switches_session_model_before_send() -> None:
    pending = _Pending()
    pending.records["reply-2"] = _pending_record(reply_id="reply-2")
    send = _Send(session_id="sess-merged")
    official = _Official(send)
    official.dynamic = True
    official.session_model = "old-model"
    models = _Models({
        "config": {
            "type": "uwork_gateway_model",
            "credential_id": "cred-platform",
            "model": "new-model",
            "model_class": "",
            "parameters": {},
        },
        "credential_data": {"type": "uwork_gateway_model"},
    })
    runner = OccurrenceRunner(
        official=official, send=send, pending=pending,
        billing=_Billing({"status": "closed", "settled_credits": "1"}),
        model_choice=_ModelChoice("m-new"), models=models,
        poll_interval=0.001, clock=lambda: NOW,
    )
    outcome = await runner.run(
        _occurrence(output_mode="merged"),
        _definition(merged_session_id="sess-merged"),
        started_at=iso_utc(NOW),
    )
    assert outcome.status == "done"
    assert official.patch_calls == [(
        "agent-1", "sess-merged",
        {
            "type": "uwork_gateway_model",
            "credential_id": "cred-new",
            "model": "new-model",
            "model_class": "",
            "parameters": {},
        },
    )]
    assert len(send.commands) == 1


async def test_merged_mode_same_model_skips_patch() -> None:
    pending = _Pending()
    pending.records["reply-2"] = _pending_record(reply_id="reply-2")
    send = _Send(session_id="sess-merged")
    official = _Official(send)
    official.dynamic = True
    official.session_model = "new-model"
    models = _Models({
        "config": {"model": "new-model"}, "credential_data": {"type": "t"},
    })
    runner = OccurrenceRunner(
        official=official, send=send, pending=pending,
        billing=_Billing({"status": "closed", "settled_credits": "1"}),
        model_choice=_ModelChoice("m-new"), models=models,
        poll_interval=0.001, clock=lambda: NOW,
    )
    outcome = await runner.run(
        _occurrence(output_mode="merged"),
        _definition(merged_session_id="sess-merged"),
        started_at=iso_utc(NOW),
    )
    assert outcome.status == "done"
    assert official.patch_calls == []
    assert official.credential_calls == 0


async def test_merged_mode_model_switch_conflict_fails_without_sending() -> None:
    send = _Send(session_id="sess-merged")
    official = _Official(send)
    official.session_model = "old-model"
    official.patch_error = _SwitchConflict("running")
    models = _Models({
        "config": {"model": "new-model"}, "credential_data": {"type": "t"},
    })
    runner = OccurrenceRunner(
        official=official, send=send, pending=_Pending(),
        billing=_Billing(None), model_choice=_ModelChoice("m-new"), models=models,
        poll_interval=0.001, clock=lambda: NOW,
    )
    outcome = await runner.run(
        _occurrence(output_mode="merged"),
        _definition(merged_session_id="sess-merged"),
        started_at=iso_utc(NOW),
    )
    assert outcome.status == "failed"
    assert outcome.failure_reason == "MODEL_SWITCH_CONFLICT"
    assert send.commands == []
