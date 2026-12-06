"""附件存储的发送/编辑期查询 helper（自 attachment_store 拆出，GUARDRAIL-16）。

本模块是叶子依赖：运行时只读 store 的公开契约（``get``/``fill_ref_message_id``），
STALE 错误类按调用期导入以避开与 attachment_store 的模块级循环；
attachment_store 保留同名再导出，调用方（chat_send/chat_edit_recover）不变。
"""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING

from uwork_kernel.platform.db import connect_db
from uwork_kernel.transport.messages import AttachmentRefMeta

if TYPE_CHECKING:
    from uwork_kernel.attachment.store import AttachmentStore


def attachment_meta_of(
    store: AttachmentStore, account_id: str, attachment_id: str
) -> AttachmentRefMeta:
    """发送/编辑重发期附件结构行元数据（裸 id 投影用；缺失即 STALE，路径不出）。

    2026-12-01 五轮反馈：chat_send 与 chat_edit_recover 共用同一提取，不再各持副本。
    """
    from uwork_kernel.attachment.store import AttachmentStoreError

    record = store.get(account_id, attachment_id)
    if record is None:
        raise AttachmentStoreError("ATTACHMENT_STALE", "附件不存在或不属于当前 owner")
    return AttachmentRefMeta(
        attachment_id=record.attachment_id,
        name=record.name,
        mime=record.mime,
        size=record.size,
    )


def fill_refs_by_block_ids(
    store: AttachmentStore,
    payload_attachment_ids: list[str],
    blocks_by_id: dict[str, str],
    source_message_id: str,
) -> None:
    """accepted 后按显式块 ID 回填引用消息 ID（send 与 edit_resend 共用，五轮契约）。

    块 ID 保留 ``attref_<id>``：按块 ID 关联，不受投影文本变化影响；无对应块
    （官方尚未落库）时留待 snapshot 补填。
    """
    for attachment_id in payload_attachment_ids:
        block_id = blocks_by_id.get(f"attref_{attachment_id}")
        if block_id:
            store.fill_ref_message_id(
                attachment_id,
                source_block_id=block_id,
                source_message_id=source_message_id,
            )

def grant_row(
    db_path: Path, grant_id: str
) -> tuple[str, str, str | None, str] | None:
    """单次授权行投影（消费/解析前读取；SQLite ``IS ?`` 语义保持）。"""
    with connect_db(db_path) as conn:
        row = conn.execute(
            "SELECT attachment_id, operation, target_url_hash, status"
            " FROM business_attachment_grant WHERE grant_id=?",
            (grant_id,),
        ).fetchone()
    if row is None:
        return None
    url_hash = row[2] if row[2] is None else str(row[2])
    return (str(row[0]), str(row[1]), url_hash, str(row[3]))


def consumed_grant_exists(
    db_path: Path, attachment_id: str, operation: str, preview_session_id: str | None
) -> bool:
    """已消费授权存在性（preview/system_open/edit 解析共用）。"""
    query = (
        "SELECT 1 FROM business_attachment_grant WHERE attachment_id=?"
        " AND operation=? AND status='consumed' AND preview_session_id IS ? LIMIT 1"
    )
    with connect_db(db_path) as conn:
        row = conn.execute(
            query, (attachment_id, operation, preview_session_id)
        ).fetchone()
    return row is not None
