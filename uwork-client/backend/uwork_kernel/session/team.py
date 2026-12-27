"""团队详情读（设计 §8.14 ``GET /v1/chat/{session_id}/team``；§8.18）。

只读官方会话视图的 ``team`` 字段（Leader 与成员及其 ``session_id``）、成员
官方 status，以及 idle 成员最近助手回复的官方 finished_reason 终态事实；
不新增官方路由、不建缓存。成员角色由渲染层从 ``AgentCreate`` 行取，这里不伪造。
"""

from __future__ import annotations

from typing import Any

from uwork_kernel.transport.client import OfficialClientError

_REPLY_FINISHED_REASONS = frozenset(
    {"completed", "interrupted", "exceed_max_iters", "error"}
)
_LAST_REPLY_PAGE_LIMIT = 20


def _last_reply_finished_reason(messages: list[Any]) -> str | None:
    """最新一条助手回复的官方 finished_reason；无终态（未 REPLY_END）返回 None。"""
    for item in reversed(messages):
        if not isinstance(item, dict) or str(item.get("role") or "") != "assistant":
            continue
        reason = str(item.get("finished_reason") or "")
        return reason if reason in _REPLY_FINISHED_REASONS else None
    return None


def _session_id_of(item: dict[str, Any]) -> str:
    session = item.get("session", item)
    return str(session.get("id") or "")


def is_non_leader_session(item: dict[str, Any]) -> bool:
    """官方团队机制内非 Leader 会话不进用户会话列表与状态推送（§8.18）。

    会话视图的 team.team.session_id 是 Leader 会话 id；借用成员的会话跑在
    source='user' 的 agent 上，仍会出现在官方会话列表里，须按此过滤。
    侧栏聚合与状态推送共用本判定，保持种子与推送同源（§11.17.9）。
    """
    team = item.get("team")
    if not isinstance(team, dict):
        return False
    record_value = team.get("team")
    record: dict[str, Any] = record_value if isinstance(record_value, dict) else {}
    leader_session_id = str(record.get("session_id") or "")
    if leader_session_id == "":
        return False
    session = item.get("session", item)
    return leader_session_id != str(session.get("id") or "")


def _agent_name_of(agent: dict[str, Any]) -> str:
    data_value = agent.get("data")
    data: dict[str, Any] = data_value if isinstance(data_value, dict) else {}
    return str(data.get("name") or "")


def _member_roles_of(record: dict[str, Any]) -> dict[str, str]:
    """官方 TeamRecord.data.members 的成员 role（created/invited）按会话索引。"""
    data_value = record.get("data")
    data: dict[str, Any] = data_value if isinstance(data_value, dict) else {}
    members_value = data.get("members")
    members: list[Any] = members_value if isinstance(members_value, list) else []
    roles: dict[str, str] = {}
    for item in members:
        if not isinstance(item, dict):
            continue
        session_id = str(item.get("session_id") or "")
        role = str(item.get("role") or "")
        if session_id != "" and role in ("created", "invited"):
            roles[session_id] = role
    return roles


class TeamDetailService:
    """当前会话的官方团队详情投影（只读）。"""

    def __init__(self, *, official: Any) -> None:
        self._official = official

    async def team_detail(self, session_id: str) -> dict[str, Any]:
        located = await self._official.locate_session(session_id)
        if located is None:
            raise LookupError(session_id)
        agent_id = str(located.get("agent_id") or "")
        view = next(
            (
                item
                for item in await self._official.list_sessions(agent_id)
                if _session_id_of(item) == session_id
            ),
            None,
        )
        if view is None:
            raise LookupError(session_id)
        team_value = view.get("team")
        if not isinstance(team_value, dict):
            return {"team": None}
        team: dict[str, Any] = team_value
        record_value = team.get("team")
        record: dict[str, Any] = record_value if isinstance(record_value, dict) else {}
        leader_value = team.get("leader_agent")
        leader: dict[str, Any] = leader_value if isinstance(leader_value, dict) else {}
        members_value = team.get("members")
        members: list[Any] = members_value if isinstance(members_value, list) else []
        member_roles = _member_roles_of(record)
        member_views: list[dict[str, Any]] = []
        for member in members:
            if not isinstance(member, dict):
                continue
            member_record: dict[str, Any] = member
            agent_value = member_record.get("agent")
            agent: dict[str, Any] = agent_value if isinstance(agent_value, dict) else {}
            member_agent_id = str(agent.get("id") or "")
            member_session_id = str(member_record.get("session_id") or "")
            if member_agent_id == "" or member_session_id == "":
                continue
            try:
                status_body = await self._official.status(member_agent_id, member_session_id)
            except OfficialClientError as exc:
                # 官方先删成员再解绑 Leader，已删成员 status 404 属正常竞态：丢弃该成员；
                # 其他失败（5xx/401 等）不是删除证据，仍按整体读取失败处理。
                if exc.status_code != 404:
                    raise
                continue
            status = str(status_body.get("status") or "")
            last_reason: str | None = None
            if status == "idle":
                # idle 不是终态：读官方持久化消息里最新助手回复的 finished_reason
                try:
                    history_body = await self._official.history(
                        member_agent_id,
                        member_session_id,
                        limit=_LAST_REPLY_PAGE_LIMIT,
                    )
                except OfficialClientError as exc:
                    if exc.status_code != 404:
                        raise
                    continue
                raw_messages = (
                    history_body.get("messages")
                    if isinstance(history_body, dict)
                    else None
                )
                messages: list[Any] = (
                    raw_messages if isinstance(raw_messages, list) else []
                )
                last_reason = _last_reply_finished_reason(messages)
            member_views.append({
                "agent_id": member_agent_id,
                "session_id": member_session_id,
                "name": _agent_name_of(agent),
                "status": status,
                "last_reply_finished_reason": last_reason,
                "role": member_roles.get(member_session_id, ""),
            })
        return {
            "team": {
                "id": str(record.get("id") or ""),
                "leader": {
                    "agent_id": str(leader.get("id") or ""),
                    "session_id": str(record.get("session_id") or session_id),
                    "name": _agent_name_of(leader),
                },
                "members": member_views,
            },
        }
