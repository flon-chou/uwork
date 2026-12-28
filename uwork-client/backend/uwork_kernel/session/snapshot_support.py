"""会话快照辅助纯函数（自 session.snapshot 拆出；GUARDRAIL-16 单文件预算）。"""

from __future__ import annotations

from typing import Any


def _session_view_of(
    views: list[dict[str, Any]], session_id: str
) -> dict[str, Any] | None:
    for view in views:
        if not isinstance(view, dict):
            continue
        session = view.get("session", view)
        if isinstance(session, dict) and str(session.get("id")) == session_id:
            return view
    return None


def _checklist_of(view: dict[str, Any]) -> list[dict[str, Any]]:
    """官方执行清单安全投影（§8.18）：只留 id/subject/state/blocks/blocked_by。"""
    session = view.get("session", view)
    state = session.get("state") if isinstance(session, dict) else None
    context = state.get("tasks_context") if isinstance(state, dict) else None
    tasks = context.get("tasks") if isinstance(context, dict) else None
    if not isinstance(tasks, list):
        return []
    safe: list[dict[str, Any]] = []
    for item in tasks:
        if not isinstance(item, dict):
            continue
        task_id = item.get("id")
        subject = item.get("subject")
        state_value = item.get("state")
        if not isinstance(task_id, str) or not task_id:
            continue
        if not isinstance(subject, str) or not subject:
            continue
        if not isinstance(state_value, str) or not state_value:
            continue
        safe.append(
            {
                "id": task_id,
                "subject": subject,
                "state": state_value,
                "blocks": _string_list_of(item.get("blocks")),
                "blocked_by": _string_list_of(item.get("blocked_by")),
            }
        )
    return safe


def _string_list_of(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, str)]


__all__ = ["_checklist_of", "_session_view_of", "_string_list_of"]
