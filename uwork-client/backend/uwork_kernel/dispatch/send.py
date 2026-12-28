"""单次幂等 send、dispatch 查询与 unknown 显式对账（设计 §8.1/§8.2）。"""

from __future__ import annotations

import asyncio
import hashlib
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any, Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field

from uwork_kernel.attachment.send import usable_attachment_ids
from uwork_kernel.attachment.store import (
    AttachmentStore,
    attachment_meta_of,
    fill_refs_by_block_ids,
)
from uwork_kernel.capability.commands import prepare_user_message
from uwork_kernel.capability.hooks_product import apply_send_hooks
from uwork_kernel.capability.references import ReferenceDirectory, plugin_gate
from uwork_kernel.dispatch.binding import (
    complete_binding,
    instance_mismatch,
    space_context,
    validate_references,
)
from uwork_kernel.dispatch.history import read_history
from uwork_kernel.dispatch.reconcile import DispatchReconciler
from uwork_kernel.hitl.mode import apply_new_session_mode
from uwork_kernel.platform.assembly_timing import mark_assembly
from uwork_kernel.platform.db import tx_db
from uwork_kernel.session.contract import ChatSendPayload
from uwork_kernel.session.dispatch_payload import canonical_payload_json
from uwork_kernel.session.status import repair_stale_parked_before_send
from uwork_kernel.session.store import (
    ChatDispatchConflict,
    ChatStore,
    DispatchRecord,
)
from uwork_kernel.transport.client import (
    OfficialClientError,
    history_message,
    queue_evidence,
    user_message,
)
from uwork_kernel.turn.store import PendingReplyStore


class SendPayloadInvalid(RuntimeError):
    pass


SendPayloadConflict = ChatDispatchConflict


class SendCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_message_id: str
    owner_type: Literal["draft", "session"]
    owner_id: str = Field(min_length=1)
    payload: ChatSendPayload


def draft_workspace_id(account_id: str, draft_id: str) -> str:
    return "uwdraft_" + hashlib.sha256(f"{account_id}:{draft_id}".encode()).hexdigest()[:32]


class ChatSendService:
    """单账号发送编排；unknown 永不在此自动重发官方 /chat/。"""

    def __init__(
        self,
        *,
        account_id: str,
        db_path: Path,
        official: Any,
        spaces: Any,
        model_config: Any,
        references: ReferenceDirectory | None = None,
        preheat: Callable[[str, str], None] | None = None, hooks: Any | None = None,
    ) -> None:
        self._account_id, self._hooks = account_id, hooks
        self._db_path = db_path
        self._store = ChatStore(db_path)
        self._attachments = AttachmentStore(db_path)
        self._pending = PendingReplyStore(db_path)
        self._official, self._spaces = official, spaces
        self._models, self._references = model_config, references
        self._preheat = preheat  # (session_id, agent_id)；轮次内只读预热结果，不等待
        self._reconciler = DispatchReconciler(
            account_id=account_id, db_path=self._db_path, official=official)
        self._locks: dict[str, asyncio.Lock] = {}

    async def send(self, command: SendCommand) -> DispatchRecord:
        self._validate(command)
        payload_json = canonical_payload_json(command.payload.model_dump_json(exclude_none=True))
        existing = self._store.get(command.client_message_id)
        if existing is not None:
            self._require_account(existing)
        session = None
        if existing is None and command.owner_type == "session":
            session = await self._owned_session(command.owner_id)
        async with self._locks.setdefault(command.client_message_id, asyncio.Lock()):
            try:
                record, created = self._store.put_prepared(
                    account_id=self._account_id,
                    client_message_id=command.client_message_id,
                    owner_type=command.owner_type,
                    owner_id=command.owner_id,
                    payload_json=payload_json,
                )
            except ChatDispatchConflict as exc:
                raise SendPayloadConflict(str(exc)) from exc
            if created and session is not None:
                record = self._store.persist_session(
                    record.client_message_id, command.owner_id, agent_id=str(session["agent_id"])
                )
            if not created:
                self._require_account(record)
                if record.status in ("accepted", "unknown", "dispatching", "failed"):
                    return record
            await validate_references(
                self._references, command.payload,
                space_id=space_context(self._db_path, record, command.payload))
            if record.owner_type == "draft":
                self._validate_attachments(record.owner_id, command.payload.attachment_ids)
            elif record.session_id is not None and record.agent_id is not None:
                self._schedule_preheat(record.session_id, record.agent_id)
            return await self._dispatch(record, command.payload)

    def get(self, client_message_id: str) -> DispatchRecord:
        record = self._store.get(client_message_id)
        if record is None:
            raise LookupError(client_message_id)
        self._require_account(record)
        return record

    async def read(self, client_message_id: str) -> DispatchRecord:
        return await self._reconciler.reconcile(client_message_id)  # 失活受理对账（§8.17.7）

    def pending(self, owner_type: str, owner_id: str) -> list[DispatchRecord]:
        if owner_type not in ("draft", "session"):
            raise SendPayloadInvalid("owner_type 仅支持 draft/session")
        return self._store.list_by_owner(self._account_id, owner_type, owner_id)

    async def reconcile(self, client_message_id: str) -> DispatchRecord:
        record = self.get(client_message_id)
        if record.status == "accepted" and record.queue_item_id is not None:
            return record
        async with self._locks.setdefault(client_message_id, asyncio.Lock()):
            record = self.get(client_message_id)
            if record.status == "accepted" and record.queue_item_id is not None:
                return record
            if record.status == "prepared":
                return record
            if record.operation != "send":
                raise SendPayloadInvalid("本服务仅对账 send")
            if record.session_id is None:
                workspace_id = draft_workspace_id(self._account_id, record.owner_id)
                try:
                    session = await self._official.find_session(workspace_id)
                except Exception:
                    return self._unknown(record)
                if session is None:
                    return self._unknown(record)
                record = self._store.persist_session(
                    client_message_id,
                    str(session["id"]),
                    agent_id=str(session["agent_id"]),
                )
                if not complete_binding(
                    self._store, self._spaces, record, None, owner_key=workspace_id
                ):
                    return self._unknown(record)
                record = self.get(client_message_id)
                self._schedule_preheat(record.session_id or "", record.agent_id or "")
            elif record.owner_type == "draft":
                workspace_id = draft_workspace_id(self._account_id, record.owner_id)
                if not complete_binding(
                    self._store, self._spaces, record, None, owner_key=workspace_id
                ):
                    return self._unknown(record)
                record = self.get(client_message_id)
                self._schedule_preheat(record.session_id or "", record.agent_id or "")
            if record.agent_id is None or record.session_id is None:
                return self._unknown(record)
            session_id = record.session_id
            try:
                queue = await self._official.queue(record.agent_id, session_id)
                history = await read_history(self._official, record.agent_id or "", session_id)
            except Exception:
                return self._unknown(record)
            evidence = queue_evidence(queue, client_message_id)
            message = history_message(history, client_message_id)
            if evidence is None and message is None:
                status = await repair_stale_parked_before_send(
                    self._official, self._pending, self._store, self._account_id,
                    record.agent_id, session_id, client_message_id)
                if status == "idle" and history.get("complete"):
                    return self._restore_prepared(client_message_id)
                return self._unknown(record)
            queue_id = evidence or record.queue_item_id
            if evidence is not None:
                queue_message = next(
                    item["input"] for item in queue if str(item.get("id")) == evidence
                )
                history = {"messages": [queue_message]}
            accepted = self._store.mark_accepted(
                client_message_id, queue_item_id=queue_id
            )
            accepted_payload = ChatSendPayload.model_validate_json(accepted.payload_json)
            self._attachments.mark_attached(self._account_id, accepted_payload.attachment_ids)
            self._fill_refs(accepted, history)
            return self._error(accepted, None)

    async def _dispatch(self, record: DispatchRecord, payload: ChatSendPayload) -> DispatchRecord:
        new_session = record.session_id is None
        workspace_id = None
        if record.owner_type == "draft":
            workspace_id = draft_workspace_id(self._account_id, record.owner_id)
        if record.session_id is None:
            if record.owner_type == "session":
                raise SendPayloadInvalid("session owner 缺少 agent_id")
            resolved = self._models.resolve(payload.model_id)
            config = resolved.get("config", resolved)
            agent_id = await self._official.ensure_agent("专家工作台")
            credential_id = await self._official.ensure_credential(
                resolved.get("credential_data", config)
            )
            config = {**config, "credential_id": credential_id}
            prepared = self._spaces.prepare_session_binding(
                payload.space_id, owner_key=workspace_id or record.owner_id,
                workspace_id=workspace_id or record.owner_id,
            )
            try:
                session_id = await self._official.ensure_session(agent_id, config, workspace_id)
                reason = await instance_mismatch(self._official, agent_id, session_id, workspace_id)
                if reason is not None:
                    raise SendPayloadInvalid(reason)
            except Exception:
                self._spaces.discard_prepared(prepared)
                raise
            record = self._store.persist_session(
                record.client_message_id, session_id, agent_id=agent_id
            )
            if not complete_binding(
                self._store, self._spaces, record, prepared,
                owner_key=workspace_id or record.owner_id,
            ):
                return self._error(record, "CHAT_RESULT_UNKNOWN")
            record = self.get(record.client_message_id)
            await apply_new_session_mode(
                self._official, agent_id, session_id, payload.permission_mode
            )
        else:
            prepared = None
        if record.owner_type == "draft":
            if not complete_binding(
                self._store, self._spaces, record, prepared,
                owner_key=workspace_id or record.owner_id,
            ):
                return self._error(record, "CHAT_RESULT_UNKNOWN")
            record = self.get(record.client_message_id)
            await apply_new_session_mode(
                self._official, record.agent_id or "", record.session_id or "",
                payload.permission_mode)
            self._schedule_preheat(record.session_id or "", record.agent_id or "")
        attached_ids = self._validate_attachments(
            record.owner_id, payload.attachment_ids, owner_type=record.owner_type
        )
        metas = [
            attachment_meta_of(self._attachments, self._account_id, attachment_id)
            for attachment_id in attached_ids
        ]
        space_id = space_context(self._db_path, record, payload)
        snapshots = await validate_references(
            self._references, payload, space_id=space_id)
        prepared = prepare_user_message(
            getattr(self._references, "assembly", None), payload.text,
            payload.content_parts,
            allowed_plugins=await plugin_gate(self._references, space_id=space_id))
        message, block_ids = user_message(
            record.client_message_id, prepared.text, metas,
            content_parts=prepared.content_parts,
            capability_references=snapshots,
            extra_metadata=prepared.extra_metadata,
        )
        await apply_send_hooks(self._hooks, message, record, prepared.text, new_session)
        for attachment_id in attached_ids:
            self._attachments.add_ref(
                self._account_id,
                attachment_id,
                source_message_id="",
                source_block_id=block_ids[attachment_id],
                client_message_id=record.client_message_id,
            )
        if record.agent_id and record.session_id:
            await repair_stale_parked_before_send(
                self._official, self._pending, self._store, self._account_id,
                record.agent_id, record.session_id, record.client_message_id)
        self._store.mark_dispatching(record.client_message_id)
        mark_assembly("sent", record.session_id)
        try:
            accepted = await self._official.send_chat(
                record.agent_id or "", record.session_id or "", message
            )
        except (httpx.TimeoutException, OfficialClientError):
            return self._unknown(record)
        queue_item_id = accepted.get("queue_item_id")
        if not queue_item_id:
            return self._unknown(record)
        record = self._store.mark_accepted(
            record.client_message_id, queue_item_id=str(queue_item_id)
        )
        self._attachments.mark_attached(self._account_id, attached_ids)
        try:
            history = await read_history(
                self._official, record.agent_id or "", record.session_id or ""
            )
        except Exception:
            return record
        self._fill_refs(record, history)
        return self._error(record, None)

    def _schedule_preheat(self, session_id: str, agent_id: str) -> None:
        if self._preheat is None or session_id == "" or agent_id == "":
            return
        try:
            self._preheat(session_id, agent_id)
        except Exception:
            pass  # 预热失败只影响本轮连接器注入，不得阻断发送

    def _validate(self, command: SendCommand) -> None:
        try:
            uuid.UUID(command.client_message_id)
        except ValueError as exc:
            raise SendPayloadInvalid("client_message_id 必须为 UUID") from exc

    async def _owned_session(self, session_id: str) -> dict[str, Any]:
        for agent_id in await self._official.list_agents():
            for view in await self._official.list_sessions(agent_id):
                session = view.get("session", view)
                if str(session.get("id")) == session_id:
                    return dict(session)
        raise SendPayloadInvalid("session 不属于当前账号")

    def _require_account(self, record: DispatchRecord) -> None:
        if record.account_id != self._account_id:
            raise LookupError(record.client_message_id)

    def _validate_attachments(
        self, owner_id: str, attachment_ids: list[str], *, owner_type: str = "draft"
    ) -> list[str]:
        """校验附件并返回可注入模型的附件 ID 列表（发送期附件门，见 attachment_send）。"""
        return usable_attachment_ids(
            self._attachments, self._account_id, (owner_type, owner_id), attachment_ids
        )

    def _fill_refs(self, record: DispatchRecord, history: dict[str, Any]) -> None:
        message = history_message(history, record.client_message_id)
        if message is None:
            return
        blocks = {
            str(block.get("id")): str(block.get("id"))
            for block in message.get("content", [])
        }
        payload = ChatSendPayload.model_validate_json(record.payload_json)
        fill_refs_by_block_ids(
            self._attachments, payload.attachment_ids, blocks, str(message["id"])
        )

    def _unknown(self, record: DispatchRecord) -> DispatchRecord:
        if record.status == "accepted":
            return record
        return self._error(
            self._store.mark_unknown(record.client_message_id), "CHAT_RESULT_UNKNOWN"
        )

    def _restore_prepared(self, client_message_id: str) -> DispatchRecord:
        with tx_db(self._db_path) as conn:
            conn.execute(
                "UPDATE business_chat_dispatch SET status='prepared', error_code=NULL,"
                " updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')"
                " WHERE client_message_id=? AND status IN"
                " ('dispatching','unknown')",
                (client_message_id,),
            )
        return self.get(client_message_id)

    def _error(self, record: DispatchRecord, code: str | None) -> DispatchRecord:
        with tx_db(self._db_path) as conn:
            conn.execute(
                "UPDATE business_chat_dispatch SET error_code=? WHERE client_message_id=?",
                (code, record.client_message_id),
            )
        return self.get(record.client_message_id)
