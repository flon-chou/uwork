"""侧栏原始聚合（聊天窗口重设计 Task 5 Phase B；设计 §4 ``GET /v1/chat/sessions``）。

返回 main ``composeSidebar`` 消费的原始聚合形状
``lists_by_agent/spaces/bindings/archived_session_ids``：
- 官方面只调 ``/agent/`` 与各 agent ``/sessions/?agent_id=``（无 N+1 云端查询，
  其余数据全部本地批量聚合）；
- 每个 session 项附本地 ``delete_block_reason=in_flight/editing/settling/null``
  （非终态 pending→in_flight；dispatching/unknown edit_resend→editing；outbox
  未 ack 行→settling）；空间项附 ``session_count``。两者都是本地投影，删除资格
  最终由删除端点裁决（§8.15）。官方停驻态在无本地未收尾轮时按 idle 投影，
  避免失败轮残留 ASKING 在侧栏显示为「等待确认」。
"""

from __future__ import annotations

import asyncio
from collections import Counter
from collections.abc import Callable
from pathlib import Path
from typing import Any

from uwork_kernel.platform.db import connect_db
from uwork_kernel.session.live_status import (
    SessionFacts,
    load_facts,
    sidebar_status,
    status_fields,
)
from uwork_kernel.session.team import is_non_leader_session
from uwork_kernel.session.title import (
    SessionTitleStore,
    naming_auto_of,
    official_name_of,
)
from uwork_kernel.space.crud import space_view
from uwork_kernel.turn.store import PendingReplyStore


class ChatSidebarService:
    """单账号侧栏聚合；官方会话列表按 agent 批量拉取。"""

    def __init__(
        self,
        *,
        account_id: str,
        db_path: Path,
        official: Any,
        spaces: Any,
        revision_of: Callable[[str], int] | None = None,
    ) -> None:
        self._account = account_id
        self._db_path = db_path
        self._official = official
        self._spaces = spaces
        self._title_store = SessionTitleStore(db_path)
        self._revision_of = revision_of or (lambda _session_id: 1)

    async def aggregate(self) -> dict[str, Any]:
        reasons, _ = self._block_reasons()
        facts = load_facts(self._db_path, self._account)
        lists_by_agent: list[dict[str, Any]] = []
        for agent_id in await self._official.list_agents():
            items = []
            for item in await self._official.list_sessions(agent_id):
                if is_non_leader_session(item):
                    continue
                session_id = _session_id_of(item)
                title, source = self._title_store.projected_title(
                    self._account,
                    session_id,
                    official_name=official_name_of(item),
                    naming_auto=naming_auto_of(item),
                )
                # 产品标题投影与官方 name 分离：官方字段保持公开读面原样。
                item["title"] = title
                item["title_source"] = source
                item["delete_block_reason"] = reasons.get(session_id)
                fields = status_fields(
                    facts.get(session_id, SessionFacts()), str(item.get("status") or "")
                )
                item.update(fields)
                item["status"] = sidebar_status(fields["phase"], fields["waiting"])
                item["status_revision"] = self._revision_of(session_id)
                items.append(item)
            lists_by_agent.append({"agent_id": str(agent_id), "items": items})
        bindings = self._spaces.list_bindings()
        counts = Counter(binding["space_id"] for binding in bindings)
        spaces = []
        for row in self._spaces.list_spaces():
            view = dict(space_view(row))
            view["session_count"] = counts.get(str(view["id"]), 0)
            spaces.append(view)
        return {
            "lists_by_agent": lists_by_agent,
            "spaces": spaces,
            "bindings": bindings,
            "archived_session_ids": [
                str(row["session_id"]) for row in self._spaces.list_archived_sessions()
            ],
        }

    # —— 本地删除阻塞投影（批量一次查询，无 N+1） ——

    def _block_reasons(self) -> tuple[dict[str, str], set[str]]:
        reasons: dict[str, str] = {}
        active_sessions: set[str] = set()
        for record in PendingReplyStore(self._db_path).list_nonterminal():
            reasons.setdefault(record.session_id, "in_flight")
            active_sessions.add(record.session_id)
        with connect_db(self._db_path) as conn:
            dispatching = conn.execute(
                "SELECT DISTINCT owner_id, operation FROM business_chat_dispatch"
                " WHERE account_id=? AND owner_type='session'"
                " AND status IN ('dispatching','unknown')",
                (self._account,),
            ).fetchall()
            settling = conn.execute(
                "SELECT DISTINCT p.session_id FROM business_settle_outbox o"
                " JOIN business_pending_reply p ON p.reply_id=o.reply_id"
                " WHERE o.status<>'acked'"
            ).fetchall()
        for owner_id, operation in dispatching:
            active_sessions.add(str(owner_id))
            reason = "editing" if operation == "edit_resend" else "in_flight"
            reasons.setdefault(str(owner_id), reason)
        for row in settling:
            reasons.setdefault(str(row[0]), "settling")
        return reasons, active_sessions


def _session_id_of(item: dict[str, Any]) -> str:
    session = item.get("session", item)
    return str(session.get("id", ""))


MAX_LOOKUP_SESSION_IDS = 100


class SessionLookupService:
    """按本页 session_ids 批量查询本机存在会话的标题（§5.14.4；不上云、不读文件）。

    一次本机 SQL 校验空间归属并取得 agent 归属，仅对本页涉及的 agent 批量读取官方
    会话视图取真实标题（只回存在项；不拉全量侧栏、不对云上传任何标题正文）。
    """

    def __init__(self, *, account_id: str, db_path: Path, official: Any) -> None:
        self._account = account_id
        self._db_path = db_path
        self._official = official

    async def lookup(self, session_ids: list[str]) -> list[dict[str, object]]:
        requested = list(dict.fromkeys(session_ids))
        placeholders = ",".join("?" for _ in requested)
        with connect_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT s.session_id, s.title_source,"
                " (SELECT d.agent_id FROM business_chat_dispatch d"
                "  WHERE d.account_id = ? AND d.session_id = s.session_id"
                "  AND d.agent_id IS NOT NULL AND d.agent_id <> ''"
                "  ORDER BY d.created_at DESC, d.client_message_id DESC LIMIT 1) AS agent_id"
                " FROM business_space_session s"
                " JOIN business_space p ON p.id = s.space_id"
                f" WHERE s.session_id IN ({placeholders})"
                " AND ((p.owner_type = 'account' AND p.owner_id = ?)"
                " OR (p.owner_type = 'organization' AND EXISTS ("
                "  SELECT 1 FROM business_space_member m"
                "  WHERE m.space_id = p.id AND m.account_id = ?)))",
                (self._account, *requested, self._account, self._account),
            ).fetchall()
        existing = {
            str(row[0]): (str(row[2] or "")) for row in rows if str(row[0]) != ""
        }
        agents = sorted({agent for agent in existing.values() if agent != ""})
        views: dict[str, dict[str, Any]] = {}
        if agents:
            results = await asyncio.gather(
                *(self._official.list_sessions(agent) for agent in agents),
                return_exceptions=True,
            )
            for result in results:
                if isinstance(result, BaseException):
                    raise result
                assert isinstance(result, list)
                for item in result:
                    session = item.get("session", item)
                    session_id = str(session.get("id", ""))
                    if session_id != "":
                        views[session_id] = item
        title_store = SessionTitleStore(self._db_path)
        output: list[dict[str, object]] = []
        for session_id in requested:
            agent_id = existing.get(session_id, "")
            item = views.get(session_id)
            if agent_id == "" or item is None:
                continue
            title, _ = title_store.projected_title(
                self._account,
                session_id,
                official_name=official_name_of(item),
                naming_auto=naming_auto_of(item),
            )
            output.append({"session_id": session_id, "agent_id": agent_id, "title": title})
        return output
