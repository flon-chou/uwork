"""派发载荷规范化与摘要（设计 §7.1）。

business_chat_dispatch 的幂等摘要依赖载荷的稳定形式：同一 client_message_id
＋同摘要才视为幂等重入，异摘要拒绝（CHAT_DISPATCH_CONFLICT）。摘要口径与存储
读写分离，落在本模块。
"""

from __future__ import annotations

import hashlib
import json


def canonical_payload_json(payload_json: str) -> str:
    """载荷规范化（排序键＋紧凑分隔符）：digest 不随字段序/空白漂移。"""
    return json.dumps(
        json.loads(payload_json),
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )


def payload_attachment_ids(payload_json: str) -> list[str]:
    """载荷声明的附件 ID 列表（畸形载荷按空列表处理，不阻断 owner 迁移）。"""
    try:
        payload = json.loads(payload_json)
    except json.JSONDecodeError:
        return []
    if not isinstance(payload, dict):
        return []
    ids = payload.get("attachment_ids")
    if not isinstance(ids, list):
        return []
    return [item for item in ids if isinstance(item, str) and item != ""]


def dispatch_digest(
    operation: str,
    owner_type: str,
    owner_id: str,
    payload_json: str,
    *,
    target_message_id: str | None = None,
    target_created_at: str | None = None,
    anchor_message_id: str | None = None,
) -> str:
    """按共享契约计算 dispatch 摘要（send/edit_resend 同一公式）。

    send 绑定 owner+operation+payload；edit_resend 额外绑定
    target/target_created_at/anchor（未用字段以空串参与哈希，语义等价）。
    """
    material = "\x1f".join(
        (
            operation,
            owner_type,
            owner_id,
            target_message_id or "",
            target_created_at or "",
            anchor_message_id or "",
            canonical_payload_json(payload_json),
        )
    )
    return hashlib.sha256(material.encode("utf-8")).hexdigest()
