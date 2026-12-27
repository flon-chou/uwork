"""供应商错误透传（§8.16.2）：字段白名单、零凭据/正文、事件入流并落轮 monitor。"""

from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path

import pytest
from agentscope.app.message_bus import InMemoryMessageBus, MessageBusKeys

from tests.support.schema import create_platform_schema
from uwork_kernel.turn.provider_error import (
    ProviderErrorCapture,
    extract_provider_error,
    provider_error_publisher,
    register_provider_error_sink,
    report_provider_error,
    unregister_provider_error_sink,
)
from uwork_kernel.turn.store import PendingReplyStore

SESSION = "s-1"


class _Response:
    status_code = 400

    def json(self) -> dict[str, object]:
        return {
            "error": {
                "code": "2056",
                "message": "Token Plan 用量上限，请升级套餐或更换模型",
                "api_key": "sk-must-not-leak",
            },
            "request_id": "req-1",
        }


class _ProviderError(Exception):
    def __init__(self) -> None:
        super().__init__("provider rejected")
        self.status_code = 400
        self.response = _Response()


def test_extract_keeps_business_code_and_public_detail_only() -> None:
    payload = extract_provider_error(_ProviderError())
    assert payload == {
        "error_type": "invalid_request",
        "provider_code": "2056",
        "detail": "Token Plan 用量上限，请升级套餐或更换模型",
        "suggestion": "check_request",
    }
    assert "sk-must-not-leak" not in json.dumps(payload, ensure_ascii=False)


def test_extract_returns_none_without_provider_evidence() -> None:
    assert extract_provider_error(RuntimeError("boom")) is None


def test_extract_walks_wrapped_cause_chain() -> None:
    wrapper = RuntimeError("wrapped")
    wrapper.__cause__ = _ProviderError()
    payload = extract_provider_error(wrapper)
    assert payload is not None and payload["provider_code"] == "2056"


async def test_report_publishes_event_and_persists_monitor(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    store = PendingReplyStore(db)
    store.upsert_started(
        reply_id="r-1", session_id=SESSION, space_id="sp-1", model_id="m-1",
        billable=False, batch_state="no", admission_status="accepted",
    )
    bus = InMemoryMessageBus()
    register_provider_error_sink(
        "r-1", publish=provider_error_publisher(store, bus, SESSION, "r-1")
    )
    try:
        report_provider_error("r-1", _ProviderError())
        await asyncio.sleep(0)
        await asyncio.sleep(0)
    finally:
        unregister_provider_error_sink("r-1")

    with sqlite3.connect(db) as conn:
        (monitor_json,) = conn.execute(
            "SELECT monitor_json FROM business_pending_reply WHERE reply_id='r-1'"
        ).fetchone()
    monitor = json.loads(monitor_json)
    assert monitor["provider_error"]["provider_code"] == "2056"
    assert "sk-must-not-leak" not in monitor_json

    entries = await bus.log_read(MessageBusKeys.session_events(SESSION))
    names = [payload.get("name") for _, payload in entries]
    assert "model_provider_error" in names
    assert "sk-must-not-leak" not in json.dumps(entries, ensure_ascii=False)


@pytest.mark.parametrize("reply_id", ["", "missing"])
def test_report_without_sink_is_silent(reply_id: str) -> None:
    report_provider_error(reply_id, _ProviderError())  # 不抛

async def test_rejected_precheck_does_not_leak_provider_sink(tmp_path: Path) -> None:
    """预检拒绝/未知不进入流式阶段：sink 不得残留（防进程内泄漏）。"""
    import httpx
    from agentscope.app.message_bus import InMemoryMessageBus

    from tests.support.schema import create_platform_schema
    from uwork_kernel.turn import provider_error
    from uwork_kernel.turn.admission import BillingRoundMiddleware, BillingStopError
    from uwork_kernel.turn.contract import RoundContextResolver
    from uwork_kernel.turn.round import RoundCloseCoordinator
    from uwork_kernel.turn.store import PendingReplyStore

    db = tmp_path / "platform.db"
    create_platform_schema(db)
    store = PendingReplyStore(db)

    class _Rejecting:
        def armed(self) -> bool:
            return True

        async def precheck(self, *args: object, **kwargs: object) -> httpx.Response:
            return httpx.Response(200, json={"status": "rejected", "code": "NO_CREDIT"})

        async def get_round(self, reply_id: str) -> dict:
            return {"reply_id": reply_id, "status": "open"}

    class _Model:
        reply_hint = "unattributed"
        preference_key = ""

    class _Agent:
        model = _Model()

    class _Event:
        type = "REPLY_START"
        reply_id = "reply-reject"
        session_id = SESSION

    coordinator = RoundCloseCoordinator(store, db_path=db, cloud=_Rejecting())

    async def _workspace_id_of(
        _user_id: str, _agent_id: str, _session_id: str
    ) -> str | None:
        return "uwdraft_x"

    middleware = BillingRoundMiddleware(
        _Rejecting(), store, coordinator,
        RoundContextResolver(lambda _wid: ("sp-1", "active")),
        SESSION, db, InMemoryMessageBus(),
        "user-x", "agent-x", _workspace_id_of,
    )

    async def reasoning_handler(**_kwargs: object):
        if False:  # pragma: no cover - 空推理流，预检拒绝先于模型调用
            yield _Event()

    async def next_handler(**_kwargs: object):
        yield _Event()
        async for event in middleware.on_reasoning(
            _Agent(), {"tool_choice": None}, reasoning_handler
        ):
            yield event

    before = dict(provider_error._SINKS)
    with pytest.raises(BillingStopError):
        async for _ in middleware.on_reply(_Agent(), {}, next_handler):
            pass
    assert provider_error._SINKS == before  # 拒绝路径零残留


class _StubBase:
    """假官方基类：仅暴露 _call_api 多态点，验证混入截获三条路径。"""

    def __init__(self, mode: str) -> None:
        self.mode = mode
        self.reply_hint = "r-cap"

    async def _call_api(self, *args: object, **kwargs: object) -> object:
        if self.mode == "raise":
            raise _ProviderError()
        if self.mode == "stream_raise":
            async def gen():
                yield "chunk"
                raise _ProviderError()
            return gen()
        if self.mode == "stream_ok":
            async def gen():
                yield "a"
                yield "b"
            return gen()
        return "plain"


class _Captured(ProviderErrorCapture, _StubBase):
    pass


async def _capture_case(tmp_path: Path, mode: str) -> None:
    from uwork_kernel.turn.provider_error import ProviderErrorCapture  # noqa: F401

    db = tmp_path / "platform.db"
    create_platform_schema(db)
    store = PendingReplyStore(db)
    store.upsert_started(
        reply_id="r-cap", session_id=SESSION, space_id="sp-1", model_id="m-1",
        billable=False, batch_state="no", admission_status="accepted",
    )
    bus = InMemoryMessageBus()
    register_provider_error_sink(
        "r-cap", publish=provider_error_publisher(store, bus, SESSION, "r-cap")
    )
    model = _Captured(mode)
    try:
        result = await model._call_api()
        if mode == "stream_raise":
            with pytest.raises(_ProviderError):
                async for _ in result:
                    pass
        elif mode == "stream_ok":
            assert [x async for x in result] == ["a", "b"]
        else:
            assert result == "plain"
    except _ProviderError:
        assert mode == "raise"
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    unregister_provider_error_sink("r-cap")
    with sqlite3.connect(db) as conn:
        (monitor_json,) = conn.execute(
            "SELECT monitor_json FROM business_pending_reply WHERE reply_id='r-cap'"
        ).fetchone()
    if mode in ("raise", "stream_raise"):
        assert json.loads(monitor_json)["provider_error"]["provider_code"] == "2056"
    else:
        assert monitor_json is None or "provider_error" not in (monitor_json or "")


async def test_capture_non_stream_raise(tmp_path: Path) -> None:
    await _capture_case(tmp_path, "raise")


async def test_capture_stream_mid_raise(tmp_path: Path) -> None:
    await _capture_case(tmp_path, "stream_raise")


async def test_capture_stream_ok_stays_asyncgen(tmp_path: Path) -> None:
    await _capture_case(tmp_path, "stream_ok")


class _GatewayError(Exception):
    def __init__(self, status: int, body: dict[str, object]) -> None:
        super().__init__("gateway rejected")
        self.status_code = status

        class _Resp:
            status_code = status

            def json(self) -> dict[str, object]:
                return body

        self.response = _Resp()


def test_replay_rejection_is_not_classified_as_invalid_request() -> None:
    payload = extract_provider_error(
        _GatewayError(
            409, {"code": "BILLING_CALL_REPLAYED", "detail": "该请求已受理，拒绝重放：krq1"}
        )
    )
    assert payload is not None
    assert payload["error_type"] == "unknown"
    assert payload["provider_code"] == "BILLING_CALL_REPLAYED"
    assert payload["suggestion"] == "retry_later"


def test_gateway_channel_unavailable_is_upstream_and_blocks_wake() -> None:
    payload = extract_provider_error(
        _GatewayError(503, {"code": "GATEWAY_CHANNEL_UNAVAILABLE", "detail": "无可用渠道"})
    )
    assert payload is not None
    assert payload["error_type"] == "upstream"
    from uwork_kernel.turn.provider_error import blocks_background_wake

    assert blocks_background_wake(payload) is True


async def test_terminal_provider_error_blocks_session_wake_gate(tmp_path: Path) -> None:
    from uwork_kernel.platform.wake_bus import WakeGate

    db = tmp_path / "platform.db"
    create_platform_schema(db)
    store = PendingReplyStore(db)
    store.upsert_started(
        reply_id="r-gate", session_id=SESSION, space_id="sp-1", model_id="m-1",
        billable=True, batch_state="yes", admission_status="accepted",
    )
    bus = InMemoryMessageBus()
    gate = WakeGate()
    register_provider_error_sink(
        "r-gate",
        publish=provider_error_publisher(store, bus, SESSION, "r-gate", wake_gate=gate),
    )
    try:
        report_provider_error(
            "r-gate",
            _GatewayError(503, {"code": "GATEWAY_CHANNEL_UNAVAILABLE", "detail": "无可用渠道"}),
        )
        await asyncio.sleep(0)
        await asyncio.sleep(0)
    finally:
        unregister_provider_error_sink("r-gate")
    assert gate.is_blocked(SESSION)
