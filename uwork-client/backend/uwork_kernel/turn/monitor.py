"""轮监控的事务投影与官方总线通知，不持有第二份执行状态。"""

from __future__ import annotations

import json
import logging
from collections.abc import Callable
from typing import Any

from agentscope.app.message_bus import MessageBus, MessageBusKeys
from agentscope.event import CustomEvent

from uwork_kernel.platform.safe_log import safe_error_name
from uwork_kernel.turn.contract import event_type
from uwork_kernel.turn.store import PendingReplyRecord, PendingReplyStore

_LOGGER = logging.getLogger(__name__)


def monitor_view(record: PendingReplyRecord) -> dict[str, Any]:
    """轮次读取统一投影：状态、计时与停止原因在所有形状一致可得（§8.17.1）。"""
    return {
        "session_id": record.session_id,
        "reply_id": record.reply_id,
        "local_version": record.local_version,
        "started_at": record.started_at,
        "run_state": record.run_state,
        "finished_reason": record.close_finished_reason,
        "stop_reason": record.stop_reason,
        "worked_ms": record.worked_ms,
        "segment_started_at": record.segment_started_at,
        "terminal_at": record.terminal_at,
        "monitor": json.loads(record.monitor_json) if record.monitor_json else None,
    }


async def _publish_monitor_view(bus: MessageBus, record: PendingReplyRecord) -> None:
    event = CustomEvent(name="chat_monitor_updated", value=monitor_view(record))
    payload = event.model_dump(mode="json")
    key = MessageBusKeys.session_events(record.session_id)
    entry_id = await bus.log_append(key, payload, max_len=MessageBusKeys.SESSION_REPLAY_MAX_LEN)
    await bus.publish(key, {**payload, "_entry_id": entry_id})


async def record_monitor(
    store: PendingReplyStore,
    bus: MessageBus,
    reply_id: str,
    change: Callable[[dict[str, Any]], None],
) -> None:
    """先提交业务快照，再追加官方回放日志及通知；断流后可按轮补读。"""
    before = store.get(reply_id)
    record = store.update_monitor(reply_id, change)
    if before is not None and before.local_version == record.local_version:
        return
    await _publish_monitor_view(bus, record)


async def publish_monitor(
    pending: PendingReplyStore,
    bus: MessageBus,
    reply_id: str,
) -> None:
    """主动广播当前轮投影（终态落库等非 monitor 写路径的 live 补齐）。"""
    record = pending.get(reply_id)
    if record is None:
        return
    await _publish_monitor_view(bus, record)


async def publish_terminal_snapshot(
    pending: PendingReplyStore,
    bus: Any,
    reply_id: str,
) -> None:
    """终态轮投影补广播（尽力而为）：仅对已落终态/拒绝态的轮；失败只记 WARN。"""
    if bus is None:
        return
    try:
        record = pending.get(reply_id)
        if record is None or record.run_state not in ("terminal", "admission_rejected"):
            return
        await publish_monitor(pending, bus, reply_id)
    except Exception as exc:
        _LOGGER.warning(
            "终态轮投影广播失败 reply_id=%s error=%s",
            reply_id,
            safe_error_name(exc),
        )


def _mapped_tool_name(name: str, raw_input: str) -> str:
    """Skill 查看器调用按输入映射到能力运行名；其余工具保留真实名。"""
    if name != "Skill":
        return name
    try:
        skill = json.loads(raw_input).get("skill")
    except (ValueError, AttributeError):
        return name
    return f"Skill:{skill}" if isinstance(skill, str) and skill else name


def _failed_snapshot(
    base: dict[str, Any], code: str, calls: list[Any], tools: list[Any] | None = None
) -> dict[str, Any]:
    """装配失败快照：保留身份/调用历史；续接保留原工具面以维持证据归属。"""
    return {
        **base, "assembly": "failed", "tools": tools if tools is not None else [],
        "error_code": code, "calls": calls,
    }


def upsert(items: list[dict[str, Any]], key: str, value: dict[str, Any]) -> None:
    """按稳定业务身份覆盖，重连流 ID 不参与去重。"""
    existing = next((item for item in items if item[key] == value[key]), None)
    if existing is None:
        items.append(value)
    else:
        existing.update(value)


def add_call(
    monitor: dict[str, Any], call_id: str, name: str, state: str, *, executed: bool = False
) -> None:
    for capability in monitor["capabilities"]:
        if name not in capability.get("tools", []):
            continue
        calls = capability.setdefault("calls", [])
        old: dict[str, Any] = next(
            (call for call in calls if call["tool_call_id"] == call_id), {}
        )
        # 迟到的请求/等待事件不能覆盖已落定结果。
        if old.get("state") in ("succeeded", "failed", "denied", "interrupted"):
            return
        upsert(
            calls,
            "tool_call_id",
            {
                "tool_call_id": call_id,
                "name": name,
                "state": state,
                "executed": executed or old.get("executed", False),
            },
        )


async def observe_round_event(
    pending: PendingReplyStore, bus: MessageBus, reply_id: str,
    calls: dict[str, str], event: Any, external: set[str],
) -> None:
    """官方事件→本轮调用安全投影（请求≠执行）。"""
    kind = event_type(event)
    if not reply_id:
        return
    if kind == "TOOL_CALL_END":
        # 映射名（Skill 查看器→能力运行名）由中间件在输入完整后写入 calls。
        name = calls.get(event.tool_call_id, "")
        await record_monitor(
            pending, bus, reply_id,
            lambda monitor: add_call(monitor, event.tool_call_id, name, "requested"),
        )
    elif kind == "REQUIRE_USER_CONFIRM":
        for call in event.tool_calls:

            def mark(
                monitor: dict[str, Any], cid: str = call.id,
                cname: str = calls.get(call.id) or call.name,
            ) -> None:
                add_call(monitor, cid, cname, "awaiting_permission")

            await record_monitor(pending, bus, reply_id, mark)
    elif kind == "TOOL_RESULT_END":
        name = calls.get(event.tool_call_id, "")
        state = {
            "success": "succeeded",
            "error": "failed",
            "denied": "denied",
            "interrupted": "interrupted",
        }.get(str(event.state))
        if state:
            await record_monitor(
                pending,
                bus,
                reply_id,
                lambda monitor: add_call(
                    monitor,
                    event.tool_call_id,
                    name,
                    state,
                    executed=event.tool_call_id in external,
                ),
            )
