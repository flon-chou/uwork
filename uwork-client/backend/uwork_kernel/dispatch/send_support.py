"""发送服务支撑函数（GUARDRAIL-16 单文件预算拆出；行为与拆分前一致）。"""

from __future__ import annotations

from typing import Any

from uwork_kernel.attachment.send import usable_attachment_ids
from uwork_kernel.attachment.store import AttachmentStore, fill_refs_by_block_ids
from uwork_kernel.platform.db import tx_db
from uwork_kernel.session.contract import ChatSendPayload
from uwork_kernel.session.store import DispatchRecord
from uwork_kernel.transport.client import history_message


def validate_attachments(
    attachments: AttachmentStore,
    account_id: str,
    owner_id: str,
    attachment_ids: list[str],
    *,
    owner_type: str = "draft",
) -> list[str]:
    """校验附件并返回可注入模型的附件 ID 列表（发送期附件门）。"""
    return usable_attachment_ids(
        attachments, account_id, (owner_type, owner_id), attachment_ids
    )


def fill_refs(
    attachments: AttachmentStore, record: DispatchRecord, history: dict[str, Any]
) -> None:
    message = history_message(history, record.client_message_id)
    if message is None:
        return
    blocks = {
        str(block.get("id")): str(block.get("id"))
        for block in message.get("content", [])
    }
    payload = ChatSendPayload.model_validate_json(record.payload_json)
    fill_refs_by_block_ids(attachments, payload.attachment_ids, blocks, str(message["id"]))


def restore_prepared(db_path: Any, client_message_id: str) -> None:
    with tx_db(db_path) as conn:
        conn.execute(
            "UPDATE business_chat_dispatch SET status='prepared', error_code=NULL,"
            " updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')"
            " WHERE client_message_id=? AND status IN ('dispatching','unknown')",
            (client_message_id,),
        )

