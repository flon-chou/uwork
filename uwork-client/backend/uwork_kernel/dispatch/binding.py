"""草稿会话空间绑定回填（设计 §8.6；空间预检已在官方会话创建前完成）。"""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

from uwork_kernel.capability.references import (
    ReferenceDirectory,
    ReferenceError,
    validate_parts,
)
from uwork_kernel.platform.db import connect_db
from uwork_kernel.session.contract import ChatSendPayload
from uwork_kernel.session.store import ChatStore, DispatchRecord


async def validate_references(
    directory: ReferenceDirectory | None, payload: ChatSendPayload, *,
    space_id: str | None = None,
) -> list[dict[str, Any]]:
    validate_parts(payload.text, payload.content_parts)
    if not any(part.type == "capability" for part in payload.content_parts or []):
        return []
    if directory is None:
        raise ReferenceError("CAPABILITY_ASSEMBLY_FAILED", "能力目录尚未就绪")
    return await directory.validate(payload.content_parts, space_id=space_id)


def bound_space_id(db_path: Path, session_id: str) -> str | None:
    """会话绑定的空间 ID（business_space_session 唯一真源；无绑定/库缺表返回 None）。"""
    if not session_id or not db_path.is_file():
        return None
    try:
        with connect_db(db_path) as conn:
            row = conn.execute(
                "SELECT space_id FROM business_space_session WHERE session_id=?",
                (session_id,),
            ).fetchone()
    except sqlite3.Error:
        return None
    return None if row is None else str(row[0])


def space_context(
    db_path: Path, record: DispatchRecord, payload: ChatSendPayload
) -> str | None:
    """发送空间上下文（§3.12.3）：会话取绑定空间；新建会话取载荷 space_id。"""
    bound = bound_space_id(db_path, record.session_id or "")
    return bound if bound is not None else payload.space_id


async def instance_mismatch(
    official: Any, agent_id: str, session_id: str, workspace_id: str | None
) -> str | None:
    """官方会话须落在传入的工作区实例上；返回不一致说明（None＝一致，§8.3）。

    绑定键写错会让执行根静默解耦到官方默认工作区，故建会话后必须核验。
    """
    if session_id == "":
        return "官方会话创建失败"
    for view in await official.list_sessions(agent_id):
        session = view.get("session", view)
        if str(session.get("id")) != session_id:
            continue
        bound = session.get("config", {}).get("workspace_id")
        if bound != workspace_id:
            return f"官方会话工作区实例不一致：期望 {workspace_id}，实际 {bound}"
        return None
    return f"官方会话不存在：{session_id}"


def complete_binding(
    store: ChatStore,
    spaces: Any,
    record: DispatchRecord,
    prepared: Any,
    *,
    owner_key: str,
) -> bool:
    """落 business_space_session 并迁移 owner；失败保留 prepared 供同 cmid 重试。"""
    if record.owner_type != "draft":
        return True
    try:
        if prepared is None:
            payload = ChatSendPayload.model_validate_json(record.payload_json)
            prepared = spaces.prepare_session_binding(
                payload.space_id, owner_key=owner_key, workspace_id=owner_key
            )
        spaces.bind_prepared(record.session_id or "", prepared)
    except Exception:
        store.persist_session(
            record.client_message_id,
            record.session_id or "",
            agent_id=record.agent_id,
            bind_status=0,
        )
        return False
    store.persist_session(
        record.client_message_id,
        record.session_id or "",
        agent_id=record.agent_id,
        bind_status=1,
    )
    store.migrate_owner(record.client_message_id)
    return True