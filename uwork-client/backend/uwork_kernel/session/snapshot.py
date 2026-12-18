"""会话快照与官方历史读（聊天窗口重设计 Task 5 Phase B；设计 §4/§7）。

- snapshot 与 history 共用 ``SessionEditLocks.for_session``；存在
  dispatching/unknown 的 edit_resend 时 snapshot 返回 ``editing=true`` 与
  ``active_edit``、不返回部分历史，history 显式冲突。
- snapshot 并行拉官方 history/status，叠加本地 pending（云端轮读调用本阶段
  不做，billable 未结轮给 ``current_round=syncing`` 形状）、session 附件与
  引用（空 ``source_message_id`` 按 metadata.client_message_id＋显式
  block_id 补填）、``model_id``（官方 session 的 chat_model_config.model）。
- 快照消息保持官方原始结构，渲染层安全投影由 main 承担，本层不投影。
- 清单读取在 history/status/停驻收尾完成后、同产品 edit 锁内用已定位的
  ``agent_id`` 调 ``list_sessions`` 读取当前会话视图（按 ``session.id`` 取
  ``state.tasks_context``）；晚于该次 history checkpoint，显式失败或
  ``LookupError``，不回落初始定位视图。
- history 用 before/limit 游标；官方失败显式错误，不回落空数组。
"""

from __future__ import annotations

import asyncio
from dataclasses import asdict
from pathlib import Path
from typing import Any

from uwork_kernel.attachment.store import AttachmentStore
from uwork_kernel.model.custom_store import BYOK_MODEL_PREFIX, CustomModelStore
from uwork_kernel.session.locks import SessionEditLocks
from uwork_kernel.session.status import repair_stale_parked
from uwork_kernel.session.store import ChatStore, DispatchRecord
from uwork_kernel.session.title import SessionTitleStore
from uwork_kernel.transport.client import OfficialClientError, history_message
from uwork_kernel.turn.contract import PARKED_STATUSES
from uwork_kernel.turn.monitor import monitor_view
from uwork_kernel.turn.store import PendingReplyRecord, PendingReplyStore

DEFAULT_HISTORY_LIMIT = 200


class SnapshotEditInProgress(RuntimeError):
    """存在 dispatching/unknown 编辑重发；按设计不返回部分历史。"""


class HistoryUnavailable(RuntimeError):
    """官方历史读取失败；显式错误，不回落空数组。"""


class ChatSnapshotService:
    """单账号会话读服务；读侧串行化与编辑共用会话锁。"""

    def __init__(
        self,
        *,
        account_id: str,
        db_path: Path,
        official: Any,
        locks: SessionEditLocks,
        edits: Any = None,
        preheat: Any = None,
    ) -> None:
        self._account = account_id
        self._db_path = db_path
        self._store = ChatStore(db_path)
        self._attachments = AttachmentStore(db_path)
        self._pending = PendingReplyStore(db_path)
        self._official = official
        self._locks = locks
        # edits＝ChatEditService（Task 15）：快照屏障先显式 reconcile 活动编辑，
        # 成功返回稳定快照，失败/unknown 返回 editing＋active_edit（设计 §9.3）。
        self._edits = edits
        # 标题投影缓存（§8.17.5）：只读官方 name/naming.auto 与本地投影，不生成标题。
        self._title_store = SessionTitleStore(db_path)
        # 会话进入即连接器生命周期预热入口（不等待，不阻塞快照）。
        self._preheat = preheat

    async def snapshot(self, session_id: str) -> dict[str, Any]:
        view = await self._official.locate_session(session_id)
        if view is None:
            raise LookupError(session_id)
        agent_id = str(view["agent_id"])
        if self._preheat is not None:
            try:
                self._preheat(session_id, agent_id)
            except Exception:
                pass  # 预热失败由轮内降级告知，不阻断快照
        title, title_source = self._title_store.projected_title(
            self._account,
            session_id,
            official_name=_title_of(view),
            naming_auto=_naming_auto_of(view),
        )
        async with self._locks.for_session(session_id):
            active = self._store.active_edit(self._account, session_id)
            if active is not None:
                active = await self._settle_active(session_id, active)
                if active is not None:
                    return _editing_view(session_id, agent_id, active, title, title_source)
            history, official_status = await asyncio.gather(
                self._official.history(agent_id, session_id),
                self._official.status(agent_id, session_id),
            )
            messages = list(history.get("messages", []))
            status = str(official_status.get("status") or "")
            if status in PARKED_STATUSES:
                # 真实停驻由本地未收尾轮判定；陈旧停驻经官方收尾后按 idle 投影
                status = await repair_stale_parked(
                    self._official, self._pending, self._store, self._account,
                    agent_id, session_id, raw_status=status,
                )
            # 清单必须晚于本次 history 的官方 checkpoint：单 agent 重读当前会话视图，
            # 不以初始定位的旧 state 搭配新 event_cursor；失败/缺会话显式抛出。
            fresh_view = _session_view_of(
                await self._official.list_sessions(agent_id), session_id
            )
            if fresh_view is None:
                raise LookupError(session_id)
            event_cursor = history.get("event_cursor")
            current_round = self._current_round(session_id)
            latest_round = self._latest_round(session_id)
            return {
                "session_id": session_id,
                "agent_id": agent_id,
                "messages": messages,
                "rounds": self._rounds(session_id, messages),
                "event_cursor": event_cursor,
                # 进行中轮起点游标＝同一快照的最新事件游标（官方 checkpoint 只在
                # 消息持久化时推进，轮内仍停在上一持久化边界，§8.17.2）。
                "round_start_cursor": event_cursor if current_round is not None else None,
                "status": status or None,
                "current_round": current_round,
                # 最近一轮（含终态）：终态耗时/停止原因的唯一快照来源；不改 current_round 语义。
                "latest_round": latest_round,
                "reply_id": _last_assistant_id(messages),
                "attachments": self._session_attachments(session_id),
                "attachment_refs": self._collect_refs(session_id, messages),
                "model_id": self._model_id_of(view),
                "title": title,
                "title_source": title_source,
                "permission_mode": _permission_mode_of(view),
                "checklist": _checklist_of(fresh_view),
                "active_edit": None,
                "editing": False,
            }

    async def history(
        self, session_id: str, *, before: str | None = None, limit: int = DEFAULT_HISTORY_LIMIT
    ) -> dict[str, Any]:
        view = await self._official.locate_session(session_id)
        if view is None:
            raise LookupError(session_id)
        async with self._locks.for_session(session_id):
            active = self._store.active_edit(self._account, session_id)
            if active is not None:
                active = await self._settle_active(session_id, active)
                if active is not None:
                    raise SnapshotEditInProgress("会话存在进行中的编辑重发，历史暂不可读")
            try:
                page = await self._official.history(
                    str(view["agent_id"]), session_id, before=before, limit=limit
                )
            except OfficialClientError as exc:
                raise HistoryUnavailable(f"官方历史读取失败：{exc}") from exc
        return {
            "messages": list(page.get("messages", [])),
            "rounds": self._rounds(session_id, list(page.get("messages", []))),
            "event_cursor": page.get("event_cursor"),
            "has_more": bool(page.get("has_more")),
        }

    # —— 本地聚合面 ——

    def _rounds(self, session_id: str, messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
        ids = [str(m["id"]) for m in messages if m.get("role") == "assistant"]
        return [monitor_view(row) for row in self._pending.list_session(session_id, ids)]

    def _model_id_of(self, view: dict[str, Any]) -> str | None:
        """恢复产品模型身份：官方会话只存上游名，BYOK 凭据可反查本地 byok ID。"""
        session = view.get("session", view)
        config = session.get("config", {}) if isinstance(session.get("config", {}), dict) else {}
        chat_config = config.get("chat_model_config", {})
        if not isinstance(chat_config, dict):
            return None
        model = chat_config.get("model")
        credential_id = chat_config.get("credential_id")
        if isinstance(credential_id, str) and credential_id:
            row = CustomModelStore(self._db_path).by_credential_id(credential_id)
            if row is not None and row.upstream_model == model:
                return BYOK_MODEL_PREFIX + row.id
        return str(model) if model else None

    async def _settle_active(
        self, session_id: str, active: DispatchRecord
    ) -> DispatchRecord | None:
        """快照屏障：先显式 reconcile 活动编辑，返回仍活动的行或 None（已收口）。"""
        if self._edits is None:
            return active
        try:
            record = await self._edits.reconcile_locked(active.client_message_id)
        except Exception:  # 官方不可达/冲突：按设计保持 editing，不返回部分历史
            return self._store.active_edit(self._account, session_id) or active
        if record.status != "accepted":
            return self._store.active_edit(self._account, session_id) or active
        return self._store.active_edit(self._account, session_id)

    def _current_round(self, session_id: str) -> dict[str, Any] | None:
        """当前非终态轮投影；billable 未结轮云端调用本阶段不做，给 syncing 形状。"""
        record = next(
            (item for item in self._pending.list_nonterminal() if item.session_id == session_id),
            None,
        )
        if record is None:
            return None
        if _needs_cloud_round(record):
            return {**monitor_view(record), "state": "syncing"}
        return self._round_projection(record)

    def _latest_round(self, session_id: str) -> dict[str, Any] | None:
        """该会话最近一轮（含终态）的完整投影；无轮为 None。"""
        record = self._pending.latest_for_session(session_id)
        return self._round_projection(record) if record is not None else None

    @staticmethod
    def _round_projection(record: PendingReplyRecord) -> dict[str, Any]:
        """轮投影：计时/停止原因统一来自 monitor_view，不另设字段副本。"""
        return {
            **monitor_view(record),
            "state": record.run_state,
            "billable": record.billable,
            "batch_state": record.batch_state,
            "admission_status": record.admission_status,
            "rejection_code": record.rejection_code,
        }

    def _session_attachments(self, session_id: str) -> list[dict[str, Any]]:
        return [
            _attachment_view(record)
            for record in self._attachments.list_by_owner(self._account, "session", session_id)
        ]

    def _collect_refs(
        self, session_id: str, messages: list[dict[str, Any]]
    ) -> list[dict[str, Any]]:
        refs: list[dict[str, Any]] = []
        for record in self._attachments.list_by_owner(self._account, "session", session_id):
            for source_message_id, block_id, client_message_id in self._attachments.list_refs(
                record.attachment_id
            ):
                if source_message_id == "" and client_message_id is not None:
                    source_message_id = self._backfill_ref(
                        record.attachment_id, block_id, client_message_id, messages
                    )
                refs.append(
                    {
                        "attachment_id": record.attachment_id,
                        "source_message_id": source_message_id,
                        "source_block_id": block_id,
                        "client_message_id": client_message_id,
                    }
                )
        return refs

    def _backfill_ref(
        self,
        attachment_id: str,
        block_id: str,
        client_message_id: str,
        messages: list[dict[str, Any]],
    ) -> str:
        """空 source_message_id 引用按官方 metadata＋显式 block_id 补填（设计 §8.1）。"""
        message = history_message({"messages": messages}, client_message_id)
        if message is None or not _has_block(message, block_id):
            return ""
        source_message_id = str(message["id"])
        self._attachments.fill_ref_message_id(
            attachment_id, source_block_id=block_id, source_message_id=source_message_id
        )
        return source_message_id


def _needs_cloud_round(record: PendingReplyRecord) -> bool:
    billable = record.billable and record.run_state != "admission_rejected"
    return billable and record.batch_state != "no"


def _editing_view(
    session_id: str, agent_id: str, active: DispatchRecord,
    title: str = "", title_source: str | None = None,
) -> dict[str, Any]:
    return {
        "session_id": session_id,
        "agent_id": agent_id,
        "editing": True,
        "title": title,
        "title_source": title_source,
        "active_edit": {
            "client_message_id": active.client_message_id,
            "target_message_id": active.target_message_id,
            "status": active.status,
        },
    }


def _title_of(view: dict[str, Any]) -> str:
    """官方会话 name（config.name 优先）；缺形空串，UI 兜底「未命名会话」。"""
    session = view.get("session", view)
    config = session.get("config", {})
    if isinstance(config, dict) and isinstance(config.get("name"), str):
        return str(config["name"])
    name = session.get("name")
    return str(name) if isinstance(name, str) else ""


def _naming_auto_of(view: dict[str, Any]) -> bool:
    """官方公开读面 ``config.naming.auto``：True＝官方名仍是占位（§8.17.5）。"""
    session = view.get("session", view)
    config = session.get("config", {})
    naming = config.get("naming") if isinstance(config, dict) else None
    return bool(naming.get("auto")) if isinstance(naming, dict) else False


def _permission_mode_of(view: dict[str, Any]) -> str | None:
    """官方会话权限档：公开读面的 ``state.permission_context.mode``，缺形返回 None。

    不回落 default/accept_edits：未回显就是未知，UI 不得冒充实际档位。
    """
    session = view.get("session", view)
    state = session.get("state")
    context = state.get("permission_context") if isinstance(state, dict) else None
    if isinstance(context, dict):
        mode = context.get("mode")
        return str(mode) if mode else None
    return None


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
    """官方执行清单安全投影（§8.18）：只留 id/subject/state/blocks/blocked_by。

    直接消费 ``session.state.tasks_context.tasks``，不建第二权威、不调用云端。
    """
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


def _last_assistant_id(messages: list[dict[str, Any]]) -> str | None:
    for message in reversed(messages):
        if message.get("role") == "assistant":
            return str(message.get("id"))
    return None


def _has_block(message: dict[str, Any], block_id: str) -> bool:
    return any(block.get("id") == block_id for block in message.get("content", []))


def _attachment_view(record: Any) -> dict[str, Any]:
    return asdict(record)
