"""普通权限确认决策模型风险辅助（§8.4 修订、§8.19.1；ADR-045）。"""

from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from agentscope.classifier import (
    BinaryAnswer,
    ClassifierModelBase,
    ClassifierQuestion,
    ClassifierResponse,
)
from agentscope.credential import TypeSafeCredential
from agentscope.message import ToolCallState
from agentscope.permission import PermissionBehavior, PermissionDecision
from pydantic import SecretStr

from tests.support.schema import create_platform_schema
from uwork_kernel.model.config import ModelConfigUnavailable
from uwork_kernel.space.decision_permission import (
    PERMISSION_ASSIST_RISK_THRESHOLD,
    PERMISSION_ASSIST_STATE_CHARS,
    SCENE_PERMISSION_RISK_ASSIST,
    DecisionPermissionAssistMiddleware,
    PermissionDecisionAudit,
    assess_tool_risk,
    build_decision_permission_middleware_factory,
    build_risk_state,
)


class FakeDecisionModel(ClassifierModelBase):
    def __init__(
        self,
        probabilities: dict[str, float] | None = None,
        *,
        error: Exception | None = None,
        delay: float = 0.0,
    ) -> None:
        super().__init__(TypeSafeCredential(api_key=SecretStr("sk-fake")), "fake-decision")
        self.probabilities = probabilities or {}
        self.error = error
        self.delay = delay
        self.calls: list[tuple[Any, dict[str, ClassifierQuestion]]] = []

    async def __call__(
        self,
        state: str | dict[str, Any],
        questions: dict[str, ClassifierQuestion],
        **kwargs: Any,
    ) -> ClassifierResponse:
        del kwargs
        self.calls.append((state, dict(questions)))
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.error is not None:
            raise self.error
        content = {}
        for name in questions:
            content[name] = BinaryAnswer(probability=self.probabilities.get(name, 0.1))
        return ClassifierResponse(model="fake-decision", content=content, usage=None)


def _audit(tmp_path: Path) -> tuple[Path, PermissionDecisionAudit]:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    return db, PermissionDecisionAudit(db)


def _events(db: Path) -> list[dict[str, Any]]:
    with sqlite3.connect(db) as conn:
        rows = conn.execute(
            "SELECT event_type, payload_json FROM business_audit_outbox ORDER BY chain_index"
        ).fetchall()
    return [{"event_type": event, **json.loads(payload)} for event, payload in rows]


def _ask(base_kwargs: dict[str, Any] | None = None) -> PermissionDecision:
    values: dict[str, Any] = {
        "behavior": PermissionBehavior.ASK,
        "message": "需要确认该操作",
        "decision_reason": "ask_rule",
        "updated_input": {"command": "echo ok"},
        "suggested_rules": [],
        "bypass_immune": False,
    }
    if base_kwargs:
        values.update(base_kwargs)
    return PermissionDecision(**values)


async def _run(
    middleware: DecisionPermissionAssistMiddleware,
    base: PermissionDecision,
    *,
    tool_name: str = "Bash",
    tool_input: dict[str, Any] | None = None,
    tool_call_state: ToolCallState = ToolCallState.PENDING,
) -> tuple[PermissionDecision, list[dict[str, Any]]]:
    calls: list[dict[str, Any]] = []
    tool_call = SimpleNamespace(state=tool_call_state)
    tool = SimpleNamespace(name=tool_name)
    input_kwargs = {
        "tool_call": tool_call,
        "tool": tool,
        "tool_input": tool_input if tool_input is not None else {"command": "rm -rf /tmp/x"},
    }

    async def next_handler(**kwargs: Any) -> PermissionDecision:
        calls.append(kwargs)
        return base

    result = await middleware.on_check_permission(
        SimpleNamespace(), input_kwargs, next_handler
    )
    return result, calls


@pytest.mark.parametrize(
    "base",
    [
        _ask({"behavior": PermissionBehavior.DENY, "message": "策略拒绝"}),
        _ask({"behavior": PermissionBehavior.ALLOW, "message": "只读放行"}),
        _ask({"bypass_immune": True}),
    ],
)
async def test_non_ordinary_decisions_return_base_without_model_call(
    base: PermissionDecision,
) -> None:
    model = FakeDecisionModel({})
    middleware = DecisionPermissionAssistMiddleware(model)
    result, calls = await _run(middleware, base)
    assert result is base
    assert len(calls) == 1
    assert model.calls == []


async def test_already_allowed_tool_call_returns_base_without_model_call() -> None:
    base = _ask()
    model = FakeDecisionModel({})
    middleware = DecisionPermissionAssistMiddleware(model)
    result, calls = await _run(middleware, base, tool_call_state=ToolCallState.ALLOWED)
    assert result is base
    assert len(calls) == 1
    assert model.calls == []


async def test_high_risk_ordinary_ask_escalates_to_bypass_immune_keeping_fields() -> None:
    base = _ask()

    class AllHighModel(FakeDecisionModel):
        async def __call__(
            self, state: Any, qs: dict[str, ClassifierQuestion], **kwargs: Any
        ) -> ClassifierResponse:
            del kwargs
            self.calls.append((state, dict(qs)))
            content = {name: BinaryAnswer(probability=0.9) for name in qs}
            return ClassifierResponse(model="fake-decision", content=content, usage=None)

    model = AllHighModel()
    middleware = DecisionPermissionAssistMiddleware(model)
    result, calls = await _run(middleware, base, tool_input={"command": "rm -rf /data"})
    assert len(calls) == 1
    assert len(model.calls) == 1
    assert result.behavior == PermissionBehavior.ASK
    assert result.bypass_immune is True
    assert result.updated_input == base.updated_input
    assert result.suggested_rules == base.suggested_rules
    assert base.message in result.message
    assert "辅助风险" in result.message
    assert result.decision_reason is not None and result.decision_reason != base.decision_reason
    assert base.decision_reason in result.decision_reason
    assert "辅助风险" in result.decision_reason
    state, qs = model.calls[0]
    assert state["tool"] == "Bash"
    assert "rm -rf /data" in state["input"]
    assert len(qs) == 3
    assert all(q.type == "binary" for q in qs.values())


async def test_low_risk_returns_base_identity() -> None:
    base = _ask()
    model = FakeDecisionModel({})
    middleware = DecisionPermissionAssistMiddleware(model)
    result, calls = await _run(middleware, base)
    assert result is base
    assert len(calls) == 1
    assert len(model.calls) == 1
    assert PERMISSION_ASSIST_RISK_THRESHOLD == 0.6


async def test_on_check_permission_seeds_current_reply_hint() -> None:
    class ReplyAwareModel(FakeDecisionModel):
        def __init__(self) -> None:
            super().__init__({})
            self.reply_hint = "unattributed"
            self.seen_reply_hints: list[str] = []

        async def __call__(
            self, state: Any, qs: dict[str, ClassifierQuestion], **kwargs: Any
        ) -> ClassifierResponse:
            self.seen_reply_hints.append(self.reply_hint)
            return await super().__call__(state, qs, **kwargs)

    model = ReplyAwareModel()
    middleware = DecisionPermissionAssistMiddleware(model)
    tool_call = SimpleNamespace(state=ToolCallState.PENDING)
    tool = SimpleNamespace(name="Bash")
    input_kwargs = {
        "tool_call": tool_call,
        "tool": tool,
        "tool_input": {"command": "rm -rf /tmp/x"},
    }

    async def next_handler(**kwargs: Any) -> PermissionDecision:
        del kwargs
        return _ask()

    result = await middleware.on_check_permission(
        SimpleNamespace(state=SimpleNamespace(reply_id="reply-perm-1")),
        input_kwargs,
        next_handler,
    )
    assert result.behavior == PermissionBehavior.ASK
    assert model.reply_hint == "reply-perm-1"
    assert model.seen_reply_hints == ["reply-perm-1"]


async def test_model_failure_timeout_returns_base_and_writes_zero_body_audit(
    tmp_path: Path,
) -> None:
    db, audit = _audit(tmp_path)
    marker = "SECRET-CMD-MARKER-91be"
    base = _ask()
    model = FakeDecisionModel(error=TimeoutError("slow"))
    middleware = DecisionPermissionAssistMiddleware(
        model, audit=audit, space_id="space-1", session_id="session-1"
    )
    result, _ = await _run(
        middleware, base, tool_input={"command": f"echo {marker}"}
    )
    assert result is base
    events = [
        event for event in _events(db)
        if event["event_type"] == "decision.assist_degraded"
    ]
    assert len(events) == 1
    assert events[0]["scene"] == SCENE_PERMISSION_RISK_ASSIST
    assert events[0]["reason"] == "timeout"
    assert events[0]["error_class"] == "TimeoutError"
    assert events[0]["space_id"] == "space-1"
    assert events[0]["session_id"] == "session-1"
    assert marker not in json.dumps(events[0], ensure_ascii=False)

    # 超时预算：模型挂起超过 2 秒由中间件等待超时吸收并原样返回
    slow = FakeDecisionModel(error=None, delay=5.0)
    slow_middleware = DecisionPermissionAssistMiddleware(
        slow, audit=audit, space_id="space-2", session_id="session-2"
    )
    timeout_result, _ = await _run(slow_middleware, base)
    assert timeout_result is base
    latest = [
        event for event in _events(db)
        if event["event_type"] == "decision.assist_degraded"
    ][-1]
    assert latest["reason"] == "timeout"
    assert latest["error_class"] == "TimeoutError"


async def test_unconfigured_model_returns_base_without_audit(tmp_path: Path) -> None:
    db, audit = _audit(tmp_path)
    base = _ask()
    middleware = DecisionPermissionAssistMiddleware(
        None, audit=audit, space_id="space-1", session_id="session-1"
    )
    result, calls = await _run(middleware, base)
    assert result is base
    assert len(calls) == 1
    assert _events(db) == []


def test_state_truncated_to_constant_and_only_tool_input_summary() -> None:
    marker = "标" * 5000
    state = build_risk_state("Bash", {"command": marker})
    assert state["tool"] == "Bash"
    assert len(state["input"]) <= PERMISSION_ASSIST_STATE_CHARS
    assert state["input"] == ("{\"command\": \"" + marker + "\"}")[:PERMISSION_ASSIST_STATE_CHARS]


async def test_assess_tool_risk_thresholds_and_answer_validation() -> None:
    class OneHighModel(FakeDecisionModel):
        async def __call__(
            self, state: Any, qs: dict[str, ClassifierQuestion], **kwargs: Any
        ) -> ClassifierResponse:
            del kwargs
            self.calls.append((state, dict(qs)))
            keys = list(qs)
            content = {
                keys[0]: BinaryAnswer(probability=0.6),
                keys[1]: BinaryAnswer(probability=0.59),
                keys[2]: BinaryAnswer(probability=0.0),
            }
            return ClassifierResponse(model="fake", content=content, usage=None)

    risk = await assess_tool_risk(OneHighModel(), "Bash", {"command": "ls"})
    assert risk.high is True
    assert "辅助风险" in risk.hint

    class EmptyModel(FakeDecisionModel):
        async def __call__(
            self, state: Any, qs: dict[str, ClassifierQuestion], **kwargs: Any
        ) -> ClassifierResponse:
            del state, qs, kwargs
            return ClassifierResponse(model="fake", content={}, usage=None)

    with pytest.raises(ValueError):
        await assess_tool_risk(EmptyModel(), "Bash", {"command": "ls"})


async def test_permission_factory_audits_unavailable_model_and_returns_middleware(
    tmp_path: Path,
) -> None:
    db, audit = _audit(tmp_path)

    async def provider() -> ClassifierModelBase:
        raise ModelConfigUnavailable(
            "DECISION_MODEL_UNAVAILABLE", "不可达", reason="defaults_unreachable"
        )

    factory = build_decision_permission_middleware_factory(
        provider, audit=audit, space_id_of=lambda workspace_id: f"space-{workspace_id}"
    )
    workspace = SimpleNamespace(workspace_id="ws-1")
    middlewares = await factory("user", "agent", "session-1", workspace)
    assert len(middlewares) == 1
    assert isinstance(middlewares[0], DecisionPermissionAssistMiddleware)
    events = [
        event for event in _events(db)
        if event["event_type"] == "decision.assist_degraded"
    ]
    assert events[-1]["scene"] == "permission_risk_assist"
    assert events[-1]["reason"] == "defaults_unreachable"
    assert events[-1]["space_id"] == "space-ws-1"
    assert events[-1]["session_id"] == "session-1"
    base = _ask()
    result, _ = await _run(middlewares[0], base)
    assert result is base

    async def none_provider() -> ClassifierModelBase | None:
        return None

    before = len(events)
    none_factory = build_decision_permission_middleware_factory(
        none_provider, audit=audit, space_id_of=lambda workspace_id: f"space-{workspace_id}"
    )
    none_middlewares = await none_factory("user", "agent", "session-2", workspace)
    result_none, _ = await _run(none_middlewares[0], base)
    assert result_none is base
    assert len([e for e in _events(db) if e["event_type"] == "decision.assist_degraded"]) == before
