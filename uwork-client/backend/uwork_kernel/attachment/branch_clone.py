"""分支任务历史附件复制（US-CLI-215；§8.14.1）。

只为继承消息块引用的 upload 附件在新会话生成独立登记行（新 attachment_id，本机
原文件不复制），把拷贝消息中的 ``attref_<old>`` 块 ID 与附件结构行文本中的
``attachment_id=<old>`` 改写为新 ID，并按复制消息写入新引用行；不复制临时授权；
未被继承消息引用的附件不复制。失败清理由调用方按新会话 owner 清理。
"""

from __future__ import annotations

import secrets
import sqlite3
from pathlib import Path
from typing import Any

from agentscope.message import Msg

from uwork_kernel.platform.db import tx_db

_ATTACHMENT_BLOCK_PREFIX = "attref_"
_ATTACHMENT_FIELDS = (
    "registration_origin",
    "entry_kind",
    "real_path",
    "device_id",
    "file_identity",
    "name",
    "size",
    "mime",
    "added_at",
    "availability",
    "preview_kind",
    "status",
    "removed_at",
)


def _content_block_id(block: Any) -> str:
    value = getattr(block, "id", "")
    return value if isinstance(value, str) else ""


def _referenced_attachment_ids(conn: sqlite3.Connection, account_id: str,
                               source_session_id: str, messages: list[Msg]) -> list[str]:
    """继承消息块引用的、属于来源会话的上传附件 ID（去重保序）。"""
    found: list[str] = []
    seen: set[str] = set()
    for message in messages:
        for block in message.content:
            block_id = _content_block_id(block)
            if not block_id.startswith(_ATTACHMENT_BLOCK_PREFIX):
                continue
            old_id = block_id[len(_ATTACHMENT_BLOCK_PREFIX):]
            if old_id == "" or old_id in seen:
                continue
            row = conn.execute(
                "SELECT 1 FROM business_chat_attachment"
                " WHERE account_id=? AND attachment_id=? AND owner_type='session'"
                " AND owner_id=? AND registration_origin='upload'",
                (account_id, old_id, source_session_id),
            ).fetchone()
            if row is not None:
                seen.add(old_id)
                found.append(old_id)
    return found


def _clone_row(conn: sqlite3.Connection, account_id: str, target_session_id: str,
               old_id: str) -> str | None:
    fields = ", ".join(_ATTACHMENT_FIELDS)
    row = conn.execute(
        f"SELECT {fields} FROM business_chat_attachment"
        " WHERE account_id=? AND attachment_id=? AND owner_type='session'"
        " AND registration_origin='upload'",
        (account_id, old_id),
    ).fetchone()
    if row is None:
        return None
    new_id = secrets.token_hex(12)
    marks = ", ".join("?" for _ in _ATTACHMENT_FIELDS)
    conn.execute(
        "INSERT INTO business_chat_attachment"
        " (account_id, owner_type, owner_id, attachment_id, " + fields + ")"
        " VALUES (?, 'session', ?, ?, " + marks + ")",
        (account_id, target_session_id, new_id, *row),
    )
    return new_id


def _rewrite_message(
    message: Msg, mapping: dict[str, str]
) -> tuple[Msg, bool, list[tuple[str, str]]]:
    """改写单条消息的附件块引用；返回（新消息, 是否改动, [(new_attachment_id, new_block_id)]）。"""
    copied = message.model_copy(deep=True)
    refs: list[tuple[str, str]] = []
    changed = False
    blocks: list[Any] = []
    for block in copied.content:
        block_id = _content_block_id(block)
        old_id = (
            block_id[len(_ATTACHMENT_BLOCK_PREFIX):]
            if block_id.startswith(_ATTACHMENT_BLOCK_PREFIX)
            else ""
        )
        new_id = mapping.get(old_id) if old_id != "" else None
        if new_id is None:
            blocks.append(block)
            continue
        new_block_id = f"{_ATTACHMENT_BLOCK_PREFIX}{new_id}"
        updates: dict[str, Any] = {"id": new_block_id}
        if getattr(block, "type", "") == "text":
            updates["text"] = str(getattr(block, "text", "")).replace(
                f"attachment_id={old_id}", f"attachment_id={new_id}"
            )
        blocks.append(block.model_copy(update=updates))
        refs.append((new_id, new_block_id))
        changed = True
    if changed:
        copied.content = blocks
    return copied, changed, refs


def clone_attachments_and_rewrite(
    db_path: Path,
    account_id: str,
    source_session_id: str,
    target_session_id: str,
    messages: list[Msg],
) -> list[Msg]:
    """复制继承消息引用的附件登记与引用，并返回改写附件 ID 后的消息列表。"""
    with tx_db(db_path) as conn:
        old_ids = _referenced_attachment_ids(
            conn, account_id, source_session_id, messages
        )
        mapping: dict[str, str] = {}
        for old_id in old_ids:
            new_id = _clone_row(conn, account_id, target_session_id, old_id)
            if new_id is not None:
                mapping[old_id] = new_id
        rewritten: list[Msg] = []
        pending_refs: list[tuple[str, str, str, str | None]] = []
        for message in messages:
            copied, changed, refs = _rewrite_message(message, mapping)
            rewritten.append(copied)
            if not changed:
                continue
            metadata = copied.metadata if isinstance(copied.metadata, dict) else {}
            cmid_value = metadata.get("client_message_id")
            cmid = cmid_value if isinstance(cmid_value, str) and cmid_value != "" else None
            for new_id, new_block_id in refs:
                pending_refs.append((new_id, str(copied.id), new_block_id, cmid))
        for new_id, message_id, block_id, cmid in pending_refs:
            conn.execute(
                "INSERT OR IGNORE INTO business_chat_attachment_ref"
                " (attachment_id, source_message_id, source_block_id, client_message_id)"
                " VALUES (?, ?, ?, ?)",
                (new_id, message_id, block_id, cmid),
            )
    return rewritten


__all__ = ["clone_attachments_and_rewrite"]
