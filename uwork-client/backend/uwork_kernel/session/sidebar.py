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

from collections import Counter
from pathlib import Path
from typing import Any

from uwork_kernel.platform.db import connect_db
from uwork_kernel.session.status import effective_status
from uwork_kernel.session.title import SessionTitleStore
from uwork_kernel.space.crud import space_view
from uwork_kernel.turn.contract import PARKED_STATUSES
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
    ) -> None:
        self._account = account_id
        self._db_path = db_path
        self._official = official
        self._spaces = spaces
        self._title_store = SessionTitleStore(db_path)
        self._pending = PendingReplyStore(db_path)

    async def aggregate(self) -> dict[str, Any]:
        reasons, active_sessions = self._block_reasons()
        failed_dispatches = self._failed_dispatches()
        lists_by_agent: list[dict[str, Any]] = []
        for agent_id in await self._official.list_agents():
            items = []
            for item in await self._official.list_sessions(agent_id):
                session_id = _session_id_of(item)
                title, source = self._title_store.projected_title(
                    self._account,
                    session_id,
                    official_name=_title_of(item),
                    naming_auto=_naming_auto_of(item),
                )
                # 产品标题投影与官方 name 分离：官方字段保持公开读面原样。
                item["title"] = title
                item["title_source"] = source
                item["delete_block_reason"] = reasons.get(session_id)
                raw_status = str(item.get("status") or "")
                if raw_status in PARKED_STATUSES:
                    item["status"] = effective_status(
                        raw_status,
                        has_unresolved_round=session_id in active_sessions,
                    )
                elif (
                    raw_status in ("", "idle")
                    and session_id not in active_sessions
                    and self._session_failed(session_id, failed_dispatches)
                ):
                    item["status"] = "failed"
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

    # —— 失败态判定（§8.17.7；五态完整投影属阶段 5） ——

    def _failed_dispatches(self) -> dict[str, str]:
        with connect_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT owner_id, MAX(updated_at) FROM business_chat_dispatch"
                " WHERE account_id=? AND owner_type='session' AND status='failed'"
                " GROUP BY owner_id",
                (self._account,),
            ).fetchall()
        return {str(row[0]): str(row[1]) for row in rows}

    def _session_failed(
        self, session_id: str, failed_dispatches: dict[str, str]
    ) -> bool:
        latest = self._pending.latest_for_session(session_id)
        failed_round = latest is not None and (
            latest.run_state == "admission_rejected"
            or (latest.run_state == "terminal"
                and latest.close_finished_reason == "error")
        )
        if failed_round:
            return True
        failed_at = failed_dispatches.get(session_id)
        if failed_at is None:
            return False
        return latest is None or latest.terminal_at is None or failed_at > latest.terminal_at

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


def _title_of(item: dict[str, Any]) -> str:
    session = item.get("session", item)
    config = session.get("config", {})
    if isinstance(config, dict) and isinstance(config.get("name"), str):
        return str(config["name"])
    name = session.get("name")
    return str(name) if isinstance(name, str) else ""


def _naming_auto_of(item: dict[str, Any]) -> bool:
    session = item.get("session", item)
    config = session.get("config", {})
    naming = config.get("naming") if isinstance(config, dict) else None
    return bool(naming.get("auto")) if isinstance(naming, dict) else False
