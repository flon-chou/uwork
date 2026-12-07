"""草稿会话空间绑定回填（设计 §8.6；空间预检已在官方会话创建前完成）。"""

from __future__ import annotations

from typing import Any

from uwork_kernel.session.contract import ChatSendPayload
from uwork_kernel.session.store import ChatStore, DispatchRecord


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
                payload.space_id, owner_key=owner_key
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