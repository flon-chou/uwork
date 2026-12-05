"""供应商错误透传（§8.16.2）：字段白名单、零凭据/正文、事件入流并落轮 monitor。"""

from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path

import pytest
from agentscope.app.message_bus import InMemoryMessageBus, MessageBusKeys

from uwork_kernel.db import ensure_chat_schema
from uwork_kernel.pending_reply_store import PendingReplyStore
from uwork_kernel.provider_errors import (
    extract_provider_error,
    register_provider_error_sink,
    report_provider_error,
    unregister_provider_error_sink,
)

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
    ensure_chat_schema(db)
    store = PendingReplyStore(db)
    store.upsert_started(
        reply_id="r-1", session_id=SESSION, space_id="sp-1", model_id="m-1",
        billable=False, batch_state="no", admission_status="accepted",
    )
    bus = InMemoryMessageBus()
    register_provider_error_sink("r-1", bus=bus, pending=store, session_id=SESSION)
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