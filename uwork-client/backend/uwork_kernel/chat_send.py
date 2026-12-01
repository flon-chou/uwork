"""单次幂等 send、dispatch 查询与 unknown 显式对账（设计 §8.1/§8.2）。"""

from __future__ import annotations

import asyncio
import hashlib
import stat
import uuid
from pathlib import Path
from typing import Any, Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field

from uwork_kernel.attachment_store import AttachmentRecord, AttachmentStore, AttachmentStoreError
from uwork_kernel.chat_store import (
    ChatDispatchConflict,
    ChatStore,
    DispatchRecord,
    canonical_payload_json,
)
from uwork_kernel.db import tx_db
from uwork_kernel.official_client import (
    OfficialClientError,
    history_message,
    queue_evidence,
    reply_after,
    user_message,
)
from uwork_kernel.path_policy import file_identity, hard_denied
from uwork_kernel.permission_mode import DEFAULT_SEND_PERMISSION_MODE, validate_ui_mode


class SendPayloadInvalid(RuntimeError):
    pass


SendPayloadConflict = ChatDispatchConflict


class ChatSendPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str
    model_id: str = Field(min_length=1)
    space_id: str | None = None
    attachment_ids: list[str] = Field(default_factory=list, max_length=50)
    # 权限档（2026-12-01 整改轮）：仅新会话生效（ensure_session 后落官方会话档）；
    # 缺省 accept_edits；既有会话经 permission-mode 路由显式切换。值域同 UI 三档。
    permission_mode: str | None = None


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
    ) -> None:
        self._account_id = account_id
        self._db_path = db_path
        self._store = ChatStore(db_path)
        self._attachments = AttachmentStore(db_path)
        self._official = official
        self._spaces = spaces
        self._models = model_config
        self._locks: dict[str, asyncio.Lock] = {}

    async def send(self, command: SendCommand) -> DispatchRecord:
        self._validate(command)
        # exclude_none：permission_mode 缺省不进 canonical 摘要（升级前旧 dispatch 行
        # 的 payload_json 无该键；含 None 序列化会让同 cmid 幂等重试误判 409）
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
                if record.status in ("accepted", "unknown", "dispatching"):
                    return record
            if record.owner_type == "draft":
                self._validate_attachments(record.owner_id, command.payload.attachment_ids)
            return await self._dispatch(record, command.payload)

    def get(self, client_message_id: str) -> DispatchRecord:
        record = self._store.get(client_message_id)
        if record is None:
            raise LookupError(client_message_id)
        self._require_account(record)
        return record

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
                if not await self._complete_binding(record):
                    return self._unknown(record)
                record = self.get(client_message_id)
            if record.agent_id is None or record.session_id is None:
                return self._unknown(record)
            session_id = record.session_id
            try:
                queue = await self._official.queue(record.agent_id, session_id)
                official_status = await self._official.status(record.agent_id, session_id)
                history = await self._history(record.agent_id, session_id)
            except Exception:
                return self._unknown(record)
            evidence = queue_evidence(queue, client_message_id)
            message = history_message(history, client_message_id)
            if evidence is None and message is None:
                if official_status.get("status") == "idle" and history.get("complete"):
                    return self._restore_prepared(client_message_id)
                return self._unknown(record)
            queue_id = evidence or record.queue_item_id
            reply_id = (
                reply_after(history, message) if message is not None else record.reply_id
            )
            if evidence is not None:
                queue_message = next(
                    item["input"] for item in queue if str(item.get("id")) == evidence
                )
                history = {"messages": [queue_message]}
            accepted = self._store.mark_accepted(
                client_message_id, queue_item_id=queue_id, reply_id=reply_id
            )
            accepted_payload = ChatSendPayload.model_validate_json(accepted.payload_json)
            self._attachments.mark_attached(self._account_id, accepted_payload.attachment_ids)
            self._fill_refs(accepted, history)
            return self._error(accepted, None)

    async def _dispatch(self, record: DispatchRecord, payload: ChatSendPayload) -> DispatchRecord:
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
            session_id = await self._official.ensure_session(agent_id, config, workspace_id)
            if not session_id:
                raise SendPayloadInvalid("官方会话创建失败")
            record = self._store.persist_session(
                record.client_message_id, session_id, agent_id=agent_id
            )
            await self._apply_permission_mode(agent_id, session_id, payload.permission_mode)
        if record.owner_type == "draft":
            # 绑定收敛（Task 5 P2-3 移交）：新建会话与既有会话两条路径同走
            # _complete_binding（bind→persist→migrate_owner），避免逐行同构。
            if not await self._complete_binding(record):
                return self._error(record, "CHAT_BIND_FAILED")
            record = self.get(record.client_message_id)
        self._validate_attachments(
            record.owner_id, payload.attachment_ids, owner_type=record.owner_type
        )
        message = user_message(record.client_message_id, payload.text, payload.attachment_ids)
        blocks = {
            block["text"]: block["id"] for block in message["content"] if block["type"] == "text"
        }
        for attachment_id in payload.attachment_ids:
            self._attachments.add_ref(
                self._account_id,
                attachment_id,
                source_message_id="",
                source_block_id=blocks[f"attref_{attachment_id}"],
                client_message_id=record.client_message_id,
            )
        self._store.mark_dispatching(record.client_message_id)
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
        self._attachments.mark_attached(self._account_id, payload.attachment_ids)
        try:
            history = await self._history(record.agent_id or "", record.session_id or "")
        except Exception:
            return record
        self._fill_refs(record, history)
        return self._error(record, None)

    async def _apply_permission_mode(
        self, agent_id: str, session_id: str, mode: str | None
    ) -> None:
        """新会话落权限档（2026-12-01 整改轮）：官方创建接口不收该字段，创建后补 PATCH。

        best-effort：落档失败不阻断发送（官方缺省 default=每次询问，落在安全侧），
        实际档位以快照回显为准。值域校验复用 permission_mode 单点。
        """
        resolved = mode if mode is not None else DEFAULT_SEND_PERMISSION_MODE
        if not validate_ui_mode(resolved):
            return
        try:
            await self._official.update_session_permission(agent_id, session_id, resolved)
        except Exception:
            return

    async def _complete_binding(self, record: DispatchRecord) -> bool:
        if record.owner_type != "draft":
            return True
        payload = ChatSendPayload.model_validate_json(record.payload_json)
        try:
            self._spaces.bind_session(record.session_id or "", payload.space_id)
        except Exception:
            self._store.persist_session(
                record.client_message_id,
                record.session_id or "",
                agent_id=record.agent_id,
                bind_status=0,
            )
            return False
        self._store.persist_session(
            record.client_message_id,
            record.session_id or "",
            agent_id=record.agent_id,
            bind_status=1,
        )
        self._store.migrate_owner(record.client_message_id)
        return True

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
    ) -> None:
        for attachment_id in attachment_ids:
            record = self._attachments.get(self._account_id, attachment_id)
            if record is None or record.owner_type != owner_type or record.owner_id != owner_id:
                raise AttachmentStoreError("ATTACHMENT_STALE", "附件不存在或不属于当前 owner")
            if record.status == "denied":
                raise AttachmentStoreError("ATTACHMENT_DENIED", "附件路径策略已拒绝")
            if record.status == "removed":
                raise AttachmentStoreError("ATTACHMENT_STALE", "附件已移除")
            if hard_denied(record.real_path):
                # 发送前权限重验：策略硬拒变化置 denied（Task 7，§13.2/§13.6）
                self._attachments.validate(
                    self._account_id,
                    record.attachment_id,
                    status="denied",
                    availability="available",
                )
                raise AttachmentStoreError("ATTACHMENT_DENIED", "附件路径策略已拒绝")
            self._revalidate(record)

    def _revalidate(self, record: AttachmentRecord) -> None:
        path = Path(record.real_path)
        try:
            resolved = path.resolve(strict=True)
            info = resolved.stat()
            identity = file_identity(str(resolved), record.device_id, info)
            valid = stat.S_ISREG(info.st_mode) and identity == record.file_identity
        except OSError:
            valid = False
        self._attachments.validate(
            self._account_id,
            record.attachment_id,
            status="ready" if valid else "stale",
            availability="available" if valid else "missing",
        )
        if not valid:
            raise AttachmentStoreError("ATTACHMENT_STALE", "附件文件身份已变化或不可读")

    async def _history(self, agent_id: str, session_id: str) -> dict[str, Any]:
        messages: list[dict[str, Any]] = []
        before = None
        while True:
            page = await self._official.history(agent_id, session_id, before=before, limit=200)
            batch = list(page.get("messages", []))
            messages = batch + messages
            if not page.get("has_more") or not batch:
                return {
                    "messages": messages,
                    "event_cursor": page.get("event_cursor"),
                    "complete": True,
                }
            before = str(batch[0]["id"])

    def _fill_refs(self, record: DispatchRecord, history: dict[str, Any]) -> None:
        message = history_message(history, record.client_message_id)
        if message is None:
            return
        blocks = {block.get("text"): block.get("id") for block in message.get("content", [])}
        payload = ChatSendPayload.model_validate_json(record.payload_json)
        for attachment_id in payload.attachment_ids:
            block_id = blocks.get(f"attref_{attachment_id}")
            if block_id:
                self._attachments.fill_ref_message_id(
                    attachment_id,
                    source_block_id=str(block_id),
                    source_message_id=str(message["id"]),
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
