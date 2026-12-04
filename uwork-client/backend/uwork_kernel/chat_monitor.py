"""轮监控的事务投影与官方总线通知，不持有第二份执行状态。"""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

from agentscope.app.message_bus import MessageBus, MessageBusKeys
from agentscope.event import CustomEvent
from agentscope.message import TextBlock

from uwork_kernel.pending_reply_store import PendingReplyRecord, PendingReplyStore
from uwork_kernel.round_contract import event_type


def monitor_view(record: PendingReplyRecord) -> dict[str, Any]:
    return {
        "session_id": record.session_id,
        "reply_id": record.reply_id,
        "local_version": record.local_version,
        "run_state": record.run_state,
        "finished_reason": record.close_finished_reason,
        "monitor": json.loads(record.monitor_json) if record.monitor_json else None,
    }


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
    event = CustomEvent(name="chat_monitor_updated", value=monitor_view(record))
    payload = event.model_dump(mode="json")
    key = MessageBusKeys.session_events(record.session_id)
    entry_id = await bus.log_append(key, payload, max_len=MessageBusKeys.SESSION_REPLAY_MAX_LEN)
    await bus.publish(key, {**payload, "_entry_id": entry_id})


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
    matched = False
    for capability in monitor["capabilities"]:
        if name not in capability.get("tools", []):
            continue
        matched = True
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
    if not matched:
        # D9：默认/内置工具执行也落 calls（能力使用归因仍只算能力工具）。
        builtin = monitor.setdefault("calls", [])
        old_b: dict[str, Any] = next(
            (call for call in builtin if call["tool_call_id"] == call_id), {}
        )
        if old_b.get("state") in ("succeeded", "failed", "denied", "interrupted"):
            return
        upsert(
            builtin,
            "tool_call_id",
            {
                "tool_call_id": call_id,
                "name": name,
                "state": state,
                "executed": executed or old_b.get("executed", False),
            },
        )


def tasks_after(
    monitor: dict[str, Any], before: dict[str, Any], tasks: list[Any], call_id: str, reply_id: str
) -> None:
    for task in tasks:
        value = {
            "task_id": task.id,
            "name": task.subject,
            "state": task.state,
            "dependencies": list(task.blocked_by),
        }
        if before.get(task.id) == value:
            continue
        old = next((item for item in monitor["tasks"] if item["task_id"] == task.id), None)
        value.update(
            reused=old["reused"] if old else task.id in before,
            evidence={"reply_id": reply_id, "tool_call_id": call_id},
        )
        upsert(monitor["tasks"], "task_id", value)


def task_values(tasks: list[Any]) -> dict[str, Any]:
    return {
        task.id: {
            "task_id": task.id,
            "name": task.subject,
            "state": task.state,
            "dependencies": list(task.blocked_by),
        }
        for task in tasks
    }


async def observe_round_event(
    pending: PendingReplyStore, bus: MessageBus, reply_id: str,
    calls: dict[str, str], event: Any, agent: Any, external: set[str],
) -> None:
    """官方事件→本轮调用/总结安全投影（请求≠执行；终态总结取最终回复块）。"""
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
    elif kind == "REPLY_END":
        message = agent.state.get_reply_message(agent.name)
        ids = (
            [block.id for block in message.content if isinstance(block, TextBlock)]
            if message
            else []
        )
        summary = (
            {"message_id": message.id, "block_ids": ids, "kind": "model_final"}
            if message and ids
            else None
        )
        await record_monitor(
            pending,
            bus,
            reply_id,
            lambda monitor: monitor.update(summary=summary),
        )
