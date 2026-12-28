"""编辑截断引擎与恢复原语（聊天窗口重设计 Task 15；设计 §9）。

``chat_edit.ChatEditService`` 的编排依赖面：官方存储分页读全历史、按
``(created_at, message_id)`` cutoff 降序删除、公开 ``update_session_state``
重建 ``AgentState``、公开 ``MessageBus.log_trim``/registry 清派生数据、
``/chat/`` metadata 三键发送与 accepted 回填。全部为无状态模块函数，依赖
经入参注入；「每删校验＋租约核对」失败返回未完成标记，由编排层置 unknown。
"""

from __future__ import annotations

from typing import Any

import httpx
from agentscope.app.message_bus import MessageBus, MessageBusKeys
from agentscope.app.storage import StorageBase
from agentscope.message import Msg
from agentscope.state import AgentState

from uwork_kernel.attachment.store import (
    AttachmentStore,
    attachment_meta_of,
    fill_refs_by_block_ids,
)
from uwork_kernel.platform.db import tx_db
from uwork_kernel.session.contract import ChatSendPayload
from uwork_kernel.session.locks import OfficialRunLease
from uwork_kernel.session.store import ChatStore, DispatchRecord
from uwork_kernel.transport.client import OfficialClientError, user_message

EDIT_PAGE_LIMIT = 200

SortKey = tuple[str, str]


def sort_key(message: Msg) -> SortKey:
    """cutoff 排序键：官方 created_at＋message_id 全序（同秒按消息 ID）。"""
    return str(message.created_at or ""), str(message.id)


async def read_all_messages(
    storage: StorageBase, account_id: str, session_id: str
) -> list[Msg]:
    """分页读全历史并前插还原官方全序（latest 页在前）。"""
    messages: list[Msg] = []
    before: str | None = None
    while True:
        batch, has_more = await storage.list_messages(
            account_id, session_id, limit=EDIT_PAGE_LIMIT, before=before
        )
        if not batch:
            break
        messages = list(batch) + messages
        if not has_more:
            break
        before = str(batch[0].id)
    return messages


async def delete_from_cutoff(
    storage: StorageBase,
    account_id: str,
    session_id: str,
    cutoff: SortKey,
    lease: OfficialRunLease | None,
    messages: list[Msg],
) -> tuple[bool, list[Msg]]:
    """按 cutoff 降序删除其后及目标本身；返回 (是否全部成功, 保留消息)。

    不用列表下标定边界；每删前核对官方租约截止，删除返回 False 即停。
    """
    victims = sorted(
        (m for m in messages if sort_key(m) >= cutoff), key=sort_key, reverse=True
    )
    for message in victims:
        if lease is not None and lease.expired():
            return False, []
        deleted = await storage.delete_message(account_id, session_id, str(message.id))
        if not deleted:
            return False, []
    return True, [m for m in messages if sort_key(m) < cutoff]


async def reset_agent_state(
    storage: StorageBase,
    account_id: str,
    agent_id: str,
    session_id: str,
    remaining: list[Msg],
) -> None:
    """构造全新 ``AgentState``（session_id 保持，其余全默认空）公开写回。"""
    state = AgentState(session_id=session_id, context=list(remaining))
    await storage.update_session_state(account_id, agent_id, session_id, state)


async def clear_bus(bus: MessageBus | None, session_id: str) -> None:
    """公开接口清 replay log／active reply／inflight／checkpoint（对齐官方 purge）。"""
    if bus is None:
        return
    await bus.log_trim(MessageBusKeys.session_events(session_id), before_id=None)
    await bus.registry_del(MessageBusKeys.chat_active_reply_registry(), session_id)
    await bus.registry_del(MessageBusKeys.chat_input_inflight_registry(), session_id)
    await bus.registry_drop(MessageBusKeys.session_event_checkpoint(session_id))


def prune_refs(
    attachments: AttachmentStore, account_id: str, session_id: str, remaining_ids: set[str]
) -> set[str]:
    """被截断消息只删引用行（不动附件元数据与磁盘）；空消息 ID 引用保留。

    返回被清掉引用的附件 ID 集合，供 evidence 清理精确限定删除范围。
    """
    stale: list[str] = []
    affected: set[str] = set()
    for attachment in attachments.list_by_owner(account_id, "session", session_id):
        for source_message_id, _block, _cmid in attachments.list_refs(attachment.attachment_id):
            if source_message_id and source_message_id not in remaining_ids:
                stale.append(source_message_id)
                affected.add(attachment.attachment_id)
    attachments.delete_refs_for_messages(stale)
    return affected


def prune_truncated(
    db_path: Any,
    attachments: AttachmentStore,
    pending: Any,
    account_id: str,
    session_id: str,
    remaining_ids: set[str],
    messages: list[Msg],
) -> None:
    """截断清理单入口：附件引用＋被截断轮监控/资源关联（§8.16-7）。"""
    pruned_ids = prune_refs(attachments, account_id, session_id, remaining_ids)
    prune_truncated_evidence(
        db_path, attachments, pending, account_id, session_id, remaining_ids, messages,
        pruned_ids,
    )


def prune_truncated_evidence(
    db_path: Any,
    attachments: AttachmentStore,
    pending: Any,
    account_id: str,
    session_id: str,
    remaining_ids: set[str],
    messages: list[Msg],
    pruned_ids: set[str],
) -> None:
    """截断重发：清被截断轮监控快照与仅属该轮的 tool 资源登记/授权（§8.16-7）。

    只清关联与登记行，不删用户磁盘文件；其他轮监控与共享附件不受影响；
    仅删除本次被截断消息引用过的 tool 登记（工作区预览等无引用本地引用不受影响）。
    """
    from uwork_kernel.attachment.grant import GrantStore

    victims = [
        str(m.id) for m in messages
        if str(m.role) == "assistant" and str(m.id) not in remaining_ids
    ]
    for reply_id in victims:
        if pending.get(reply_id) is not None:
            pending.clear_monitor(reply_id)
    grants = GrantStore(db_path)
    for record in attachments.list_by_owner(account_id, "session", session_id):
        if record.registration_origin != "tool" or record.attachment_id not in pruned_ids:
            continue
        # 仅被截断消息引用过、且已无其他引用残留的 tool 登记才清理。
        if attachments.list_refs(record.attachment_id):
            continue
        grants.revoke_for_attachment(record.attachment_id)
        with tx_db(db_path) as conn:
            conn.execute(
                "DELETE FROM business_chat_attachment WHERE attachment_id=?",
                (record.attachment_id,),
            )


async def send_new(
    storage: StorageBase,
    official: Any,
    attachments: AttachmentStore,
    store: ChatStore,
    account_id: str,
    record: DispatchRecord,
    agent_id: str,
    command: Any,
    *,
    capability_references: list[dict[str, Any]] | None = None,
    prepared: Any = None,
) -> DispatchRecord:
    """官方 ``/chat/`` 重发：metadata 只带 client_message_id/operation/target。

    附件引用先落空消息 ID、accepted 后回填；任一步失败不伪装 accepted。
    """
    session_id = command.session_id
    metas = [
        attachment_meta_of(attachments, account_id, aid)
        for aid in command.payload.attachment_ids
    ]
    text = prepared.text if prepared is not None else command.payload.text
    content_parts = (
        prepared.content_parts if prepared is not None and prepared.content_parts is not None
        else ([p.model_dump() for p in command.payload.content_parts]
              if command.payload.content_parts is not None else None)
    )
    message, block_ids = user_message(
        command.client_message_id, text, metas,
        content_parts=content_parts,
        capability_references=capability_references,
        extra_metadata=prepared.extra_metadata if prepared is not None else None,
    )
    message["metadata"] = {
        **message["metadata"],
        "client_message_id": command.client_message_id,
        "operation": "edit_resend",
        "target_message_id": command.target_message_id,
    }
    for attachment_id in command.payload.attachment_ids:
        attachments.add_ref(
            account_id,
            attachment_id,
            source_message_id="",
            source_block_id=block_ids[attachment_id],
            client_message_id=record.client_message_id,
        )
    try:
        accepted = await official.send_chat(agent_id, session_id, message)
    except (httpx.TimeoutException, OfficialClientError):
        return record
    queue_item_id = accepted.get("queue_item_id")
    if not queue_item_id:
        return record
    accepted_record = store.mark_accepted(
        record.client_message_id, queue_item_id=str(queue_item_id)
    )
    attachments.mark_attached(account_id, command.payload.attachment_ids)
    try:
        messages = await read_all_messages(storage, account_id, session_id)
    except (httpx.TimeoutException, OfficialClientError):
        return accepted_record
    fill_refs(attachments, accepted_record, messages)
    return accepted_record


def accept(
    store: ChatStore,
    attachments: AttachmentStore,
    account_id: str,
    record: DispatchRecord,
    queue_item_id: str | None,
    messages: list[Msg] | None,
) -> DispatchRecord:
    """官方已接收（queue/history 证据）时置 accepted 并回填引用，不重发。"""
    accepted = store.mark_accepted(record.client_message_id, queue_item_id=queue_item_id)
    payload = ChatSendPayload.model_validate_json(record.payload_json)
    attachments.mark_attached(account_id, payload.attachment_ids)
    if messages:
        fill_refs(attachments, accepted, messages)
    return accepted


def fill_refs(
    attachments: AttachmentStore, record: DispatchRecord, messages: list[Msg]
) -> None:
    """accepted 后按 metadata.client_message_id＋块 ID 回填消息 ID（五轮契约）。"""
    message = message_by_cmid(messages, record.client_message_id)
    if message is None:
        return
    blocks = {
        str(getattr(block, "id", "")): str(getattr(block, "id", ""))
        for block in message.content
    }
    payload = ChatSendPayload.model_validate_json(record.payload_json)
    fill_refs_by_block_ids(attachments, payload.attachment_ids, blocks, str(message.id))


def message_by_cmid(messages: list[Msg], client_message_id: str) -> Msg | None:
    """按官方 metadata 幂等键定位新编辑消息。"""
    return next(
        (
            m
            for m in messages
            if str((m.metadata or {}).get("client_message_id")) == client_message_id
        ),
        None,
    )


def cutoff_of(record: DispatchRecord, messages: list[Msg]) -> SortKey:
    """恢复定位：目标仍在用实时全序键，否则用持久化 target_created_at。

    目标与新消息均不存在且无法按 target_created_at 定位时抛 ``CutoffUnknown``，
    由编排层映射 ``CHAT_EDIT_CONFLICT``（设计 §9.3）。
    """
    live = next(
        (m for m in messages if str(m.id) == (record.target_message_id or "")), None
    )
    if live is not None:
        return sort_key(live)
    if record.target_created_at is not None and record.target_message_id is not None:
        return record.target_created_at, record.target_message_id
    raise CutoffUnknown(record.target_message_id)


class CutoffUnknown(RuntimeError):
    """目标已不存在且无持久化 target_created_at，恢复无法定位截断边界。"""
