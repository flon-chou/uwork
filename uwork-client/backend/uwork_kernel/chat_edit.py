"""编辑截断重发与崩溃恢复（聊天窗口重设计 Task 15；设计 §9、软件设计 §8.14）。

锁内串行编排＋持久恢复：同会话与 snapshot/history 共用 ``SessionEditLocks``；
官方 run lock（TTL＝官方 ``SESSION_RUN_TTL_SECS``）保护官方存储截断序列，
每次删除前核对本地租约截止，超时停止并置 unknown，交显式 reconcile 继续。
dispatch 写 ``operation=edit_resend`` 并绑定 target/anchor/target_created_at
完整 digest；截断、AgentState 重置与派生数据清理由 ``chat_edit_recover``
原语承担（公开 API，不用列表下标定删除边界）；官方 ``/chat/`` metadata 只带
client_message_id/operation/target_message_id；任一步失败不伪装 accepted。

服务层不校验 client_message_id UUID（UUID 校验在路由边界，服务与
chat_send.reconcile 同口径接受既有 dispatch 的显式对账）。
"""

from __future__ import annotations

import stat
from pathlib import Path
from typing import Any

import httpx
from agentscope.app.message_bus import MessageBus
from agentscope.app.storage import StorageBase
from agentscope.message import Msg
from pydantic import BaseModel, ConfigDict, Field

from uwork_kernel.attachment_store import AttachmentStore, AttachmentStoreError
from uwork_kernel.capability_references import ReferenceDirectory
from uwork_kernel.chat_edit_recover import (
    CutoffUnknown,
    SortKey,
    accept,
    clear_bus,
    cutoff_of,
    delete_from_cutoff,
    message_by_cmid,
    prune_truncated,
    read_all_messages,
    reset_agent_state,
    send_new,
    sort_key,
)
from uwork_kernel.chat_locks import OfficialRunLease, OfficialSessionLocks, SessionEditLocks
from uwork_kernel.chat_send import ChatSendPayload, validate_references
from uwork_kernel.chat_store import ChatStore, DispatchRecord, canonical_payload_json
from uwork_kernel.official_client import OfficialClientError, queue_evidence
from uwork_kernel.path_policy import file_identity, hard_denied
from uwork_kernel.pending_reply_store import PendingReplyStore


class ChatEditRejected(RuntimeError):
    """编辑前置校验失败；``code`` 为已登记错误码（§8.14）。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class EditResendCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_message_id: str = Field(min_length=1)
    session_id: str = Field(min_length=1)
    target_message_id: str = Field(min_length=1)
    payload: ChatSendPayload


class ChatEditService:
    """单账号编辑截断重发编排；unknown 永不在此自动重发官方 /chat/。"""

    def __init__(
        self,
        account_id: str,
        db_path: Path,
        storage: StorageBase,
        official: Any,
        locks: SessionEditLocks | None = None,
        run_locks: OfficialSessionLocks | None = None,
        bus: MessageBus | None = None,
        references: ReferenceDirectory | None = None,
    ) -> None:
        self._account = account_id
        self._storage = storage
        self._official = official
        self._db_path = db_path
        self._store = ChatStore(db_path)
        self._attachments = AttachmentStore(db_path)
        self._pending = PendingReplyStore(db_path)
        self._locks = locks or SessionEditLocks()
        self._run_locks = run_locks
        self._bus = bus
        self._references = references

    # —— 编辑入口（计划 Task 15 Step 3~4 锁内序）——

    async def edit_and_resend(self, command: EditResendCommand) -> DispatchRecord:
        async with self._locks.for_session(command.session_id):
            return await self._edit_locked(command)

    async def _edit_locked(self, command: EditResendCommand) -> DispatchRecord:
        session_id = command.session_id
        view = await self._official.locate_session(session_id)
        if view is None:
            raise LookupError(session_id)
        agent_id = str(view["agent_id"])
        existing = self._store.get(command.client_message_id)
        if existing is not None:
            self._require_account(existing)
            if not self._same_edit(existing, command):
                raise ChatEditRejected(
                    "CHAT_DISPATCH_CONFLICT", "client_message_id 已绑定不同编辑摘要，拒绝复用幂等键"
                )
            return existing  # 同 digest 幂等返回既有状态（含 accepted/unknown）
        await validate_references(self._references, command.payload)
        self._reject_blocked(session_id)
        await self._require_idle_and_unqueued(agent_id, session_id)
        await self._reject_externally_hosted(agent_id, session_id)
        self._validate_attachments(session_id, command.payload.attachment_ids)
        lease = await self._acquire_run_lock(session_id)
        if lease is not None and not lease.acquired:
            # 锁未取得：不删任何历史；落 unknown intent 交显式 reconcile 续作。
            record = self._persist_intent(command, agent_id)
            return self._mark_unknown(record)
        try:
            messages = await read_all_messages(self._storage, self._account, session_id)
            target = self._locate_target(messages, command.target_message_id)
            anchor = self._anchor_before(messages, target)
            record = self._persist_intent(
                command,
                agent_id,
                target_created_at=str(target.created_at or ""),
                anchor_message_id=None if anchor is None else str(anchor.id),
            )
            return await self._truncate_and_send(
                record, agent_id, command, sort_key(target), lease, messages
            )
        finally:
            if lease is not None:
                await lease.release()

    async def _truncate_and_send(
        self,
        record: DispatchRecord,
        agent_id: str,
        command: EditResendCommand,
        cutoff: SortKey,
        lease: OfficialRunLease | None,
        messages: list[Msg],
    ) -> DispatchRecord:
        complete, remaining = await delete_from_cutoff(
            self._storage, self._account, command.session_id, cutoff, lease, messages
        )
        if not complete:
            return self._mark_unknown(record)
        await reset_agent_state(
            self._storage, self._account, agent_id, command.session_id, remaining
        )
        await clear_bus(self._bus, command.session_id)
        prune_truncated(
            self._db_path, self._attachments, self._pending, self._account,
            command.session_id, {str(m.id) for m in remaining}, messages,
        )
        return await self._send(record, agent_id, command)

    async def _send(
        self, record: DispatchRecord, agent_id: str, command: EditResendCommand
    ) -> DispatchRecord:
        """发送包装：send_new 失败返回原行（dispatching），此处统一落 unknown。"""
        result = await send_new(
            self._storage,
            self._official,
            self._attachments,
            self._store,
            self._account,
            record,
            agent_id,
            command,
            capability_references=await validate_references(self._references, command.payload),
        )
        if result.status == "accepted":
            return result
        return self._mark_unknown(record)

    # —— 显式对账（计划 Task 15 Step 5）——

    async def reconcile(self, client_message_id: str) -> DispatchRecord:
        record = self._store.get(client_message_id)
        if record is None or record.operation != "edit_resend":
            raise LookupError(client_message_id)
        self._require_account(record)
        if record.status in ("accepted", "prepared"):
            return record
        # edit_resend 的 owner 即会话；崩溃行缺 session_id 时按 owner 回填。
        async with self._locks.for_session(str(record.session_id or record.owner_id)):
            return await self._reconcile_locked(record)

    async def reconcile_locked(self, client_message_id: str) -> DispatchRecord:
        """快照屏障专用：调用方已持同一把会话编辑锁，不得重复获取（锁不可重入）。"""
        record = self._store.get(client_message_id)
        if record is None or record.operation != "edit_resend":
            raise LookupError(client_message_id)
        self._require_account(record)
        if record.status in ("accepted", "prepared"):
            return record
        return await self._reconcile_locked(record)

    async def _reconcile_locked(self, record: DispatchRecord) -> DispatchRecord:
        session_id = record.session_id or (
            record.owner_id if record.owner_type == "session" else None
        )
        if session_id is None:
            return record
        agent_id = record.agent_id
        if agent_id is None:
            view = await self._official.locate_session(session_id)
            if view is None:
                return record
            agent_id = str(view["agent_id"])
            record = self._store.persist_session(
                record.client_message_id, str(session_id), agent_id=agent_id
            )
        elif record.session_id is None:
            record = self._store.persist_session(record.client_message_id, str(session_id))
        try:
            queue = await self._official.queue(agent_id, session_id)
        except (httpx.TimeoutException, OfficialClientError):
            return self._mark_unknown(record)
        # 先查官方 queue 再查历史：已接收即置 accepted，不再次调用 /chat/。
        queue_id = queue_evidence(queue, record.client_message_id)
        if queue_id is not None:
            return accept(self._store, self._attachments, self._account, record, queue_id, None)
        messages = await read_all_messages(self._storage, self._account, session_id)
        if message_by_cmid(messages, record.client_message_id) is not None:
            return accept(
                self._store,
                self._attachments,
                self._account,
                record,
                record.queue_item_id,
                messages,
            )
        try:
            cutoff = cutoff_of(record, messages)
        except CutoffUnknown as exc:
            raise ChatEditRejected(
                "CHAT_EDIT_CONFLICT", "目标消息不存在且无法按 target_created_at 定位"
            ) from exc
        lease = await self._acquire_run_lock(session_id)
        if lease is not None and not lease.acquired:
            return self._mark_unknown(record)
        try:
            complete, remaining = await delete_from_cutoff(
                self._storage, self._account, session_id, cutoff, lease, messages
            )
            if not complete:
                return self._mark_unknown(record)
            await reset_agent_state(self._storage, self._account, agent_id, session_id, remaining)
            await clear_bus(self._bus, session_id)
            prune_truncated(
                self._db_path, self._attachments, self._pending, self._account,
                session_id, {str(m.id) for m in remaining}, messages,
            )
            return await self._send(record, agent_id, self._command_of(record))
        finally:
            if lease is not None:
                await lease.release()

    # —— 前置校验（任一失败都在写 dispatch 前拒绝）——

    def _reject_blocked(self, session_id: str) -> None:
        if self._store.list_by_owner(self._account, "session", session_id):
            raise ChatEditRejected(
                "CHAT_EDIT_CONFLICT", "会话存在在途 dispatch，禁止并发编辑"
            )
        if any(p.session_id == session_id for p in self._pending.list_nonterminal()):
            raise ChatEditRejected("CHAT_EDIT_CONFLICT", "会话存在未收尾执行轮，禁止编辑")

    async def _require_idle_and_unqueued(self, agent_id: str, session_id: str) -> None:
        status = await self._official.status(agent_id, session_id)
        if str(status.get("status")) != "idle":
            raise ChatEditRejected("CHAT_EDIT_CONFLICT", "会话非 idle，禁止编辑")
        if await self._official.queue(agent_id, session_id):
            raise ChatEditRejected("CHAT_EDIT_CONFLICT", "官方待发送队列非空，禁止编辑")

    async def _reject_externally_hosted(self, agent_id: str, session_id: str) -> None:
        session = await self._storage.get_session(self._account, agent_id, session_id)
        origin_type = str(getattr(getattr(session, "origin", None), "type", "user"))
        if origin_type in ("team", "sop", "channel"):
            raise ChatEditRejected("CHAT_EDIT_CONFLICT", f"{origin_type} 托管会话不允许编辑")

    def _validate_attachments(self, session_id: str, attachment_ids: list[str]) -> None:
        """编辑发送前与 chat_send 同契约重验（owner/状态/路径硬拒/文件身份）。"""
        for attachment_id in attachment_ids:
            record = self._attachments.get(self._account, attachment_id)
            if record is None or record.owner_type != "session" or record.owner_id != session_id:
                raise AttachmentStoreError("ATTACHMENT_STALE", "附件不存在或不属于当前会话")
            if record.status == "denied":
                raise AttachmentStoreError("ATTACHMENT_DENIED", "附件路径策略已拒绝")
            if record.status == "removed":
                raise AttachmentStoreError("ATTACHMENT_STALE", "附件已移除")
            if hard_denied(record.real_path):
                self._attachments.validate(
                    self._account, attachment_id, status="denied", availability="available"
                )
                raise AttachmentStoreError("ATTACHMENT_DENIED", "附件路径策略已拒绝")
            self._revalidate_file(record)

    def _revalidate_file(self, record: Any) -> None:
        try:
            resolved = Path(record.real_path).resolve(strict=True)
            info = resolved.stat()
            valid = stat.S_ISREG(info.st_mode) and file_identity(
                str(resolved), record.device_id, info
            ) == record.file_identity
        except OSError:
            valid = False
        if valid:
            return
        self._attachments.validate(
            self._account, record.attachment_id, status="stale", availability="missing"
        )
        raise AttachmentStoreError("ATTACHMENT_STALE", "附件文件身份已变化或不可读")

    # —— 设施 ——

    def _persist_intent(
        self,
        command: EditResendCommand,
        agent_id: str,
        *,
        target_created_at: str | None = None,
        anchor_message_id: str | None = None,
    ) -> DispatchRecord:
        record, _ = self._store.put_prepared(
            account_id=self._account,
            client_message_id=command.client_message_id,
            owner_type="session",
            owner_id=command.session_id,
            payload_json=canonical_payload_json(command.payload.model_dump_json()),
            operation="edit_resend",
            target_message_id=command.target_message_id,
            target_created_at=target_created_at,
            anchor_message_id=anchor_message_id,
        )
        record = self._store.persist_session(
            record.client_message_id, command.session_id, agent_id=agent_id
        )
        return self._store.mark_dispatching(record.client_message_id)

    def _same_edit(self, existing: DispatchRecord, command: EditResendCommand) -> bool:
        """完整 edit digest 比对：operation/owner/target/payload 全一致才算同摘要。"""
        return (
            existing.operation == "edit_resend"
            and existing.owner_type == "session"
            and existing.owner_id == command.session_id
            and existing.target_message_id == command.target_message_id
            and canonical_payload_json(existing.payload_json)
            == canonical_payload_json(command.payload.model_dump_json())
        )

    def _require_account(self, record: DispatchRecord) -> None:
        if record.account_id != self._account:
            raise LookupError(record.client_message_id)

    def _mark_unknown(self, record: DispatchRecord) -> DispatchRecord:
        if record.status in ("unknown", "accepted"):
            return record
        return self._store.mark_unknown(record.client_message_id, error_code="CHAT_RESULT_UNKNOWN")

    async def _acquire_run_lock(self, session_id: str) -> OfficialRunLease | None:
        if self._run_locks is None:
            return None
        return await self._run_locks.acquire(session_id)

    @staticmethod
    def _locate_target(messages: list[Msg], target_message_id: str) -> Msg:
        target = next((m for m in messages if str(m.id) == target_message_id), None)
        if target is None:
            raise ChatEditRejected("CHAT_EDIT_CONFLICT", "编辑目标消息不存在")
        if str(target.role) != "user":
            raise ChatEditRejected("CHAT_EDIT_CONFLICT", "只能编辑用户消息")
        return target

    @staticmethod
    def _anchor_before(messages: list[Msg], target: Msg) -> Msg | None:
        anchor: Msg | None = None
        for message in sorted(messages, key=sort_key):
            if sort_key(message) >= sort_key(target):
                break
            anchor = message
        return anchor

    def _command_of(self, record: DispatchRecord) -> EditResendCommand:
        return EditResendCommand(
            client_message_id=record.client_message_id,
            session_id=str(record.session_id),
            target_message_id=str(record.target_message_id or ""),
            payload=ChatSendPayload.model_validate_json(record.payload_json),
        )
