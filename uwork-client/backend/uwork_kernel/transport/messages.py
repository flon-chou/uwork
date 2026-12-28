"""官方消息构造（附件投影契约与用户消息块；2026-12-01 五轮反馈拆分，ADR-004）。

``official_client`` 经 re-export 保持既有 import 面稳定；本模块只做纯构造，不做 I/O。
"""

from __future__ import annotations

import hashlib
from typing import Any, NamedTuple

from agentscope.message import Msg, TextBlock


class AttachmentRefMeta(NamedTuple):
    """发送期附件结构行元数据（投影契约见设计 §8.1：裸 id 文本行）。"""

    attachment_id: str
    name: str
    mime: str
    size: int


def attachment_ref_text(meta: AttachmentRefMeta) -> str:
    """附件投影单口径文本行（2026-12-01 五轮反馈裁定；裸 id，无前缀）。"""
    return (
        f"[附件] {meta.name}（attachment_id={meta.attachment_id}，"
        f"{meta.mime}，{meta.size} 字节）"
    )


def user_message(
    client_message_id: str,
    text: str,
    attachments: list[AttachmentRefMeta],
    *,
    content_parts: list[dict[str, Any]] | None = None,
    capability_references: list[dict[str, Any]] | None = None,
    extra_metadata: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], dict[str, str]]:
    """用户消息构造：附件结构文本行＋显式 attachment_id→block_id 映射。

    模型侧文本＝裸 id 结构行（`[附件] {name}（attachment_id=…，…）`）；
    块 ID 保留 `attref_<attachment_id>`（UI 真源＝ref 表按块 ID 关联，
    不受文本变化影响）；`source_block_id` 由调用方用返回映射显式写入，
    不再按文本键反查。非附件文本块仍用 `block_<digest>_<index>` 形状。
    """
    digest = hashlib.sha256(client_message_id.encode()).hexdigest()[:32]
    metadata: dict[str, Any] = {
        "client_message_id": client_message_id, **(extra_metadata or {})
    }
    if content_parts is not None:
        refs = {item["capability_id"]: item for item in capability_references or []}
        metadata.update(
            content_parts=content_parts, capability_references=capability_references or []
        )
        text = "".join(
            part["text"] if part["type"] == "text" else
            f"[引用{refs[part['capability_id']]['display_name']}，能力ID={part['capability_id']}]"
            for part in content_parts
        )
    lines = [text, *(attachment_ref_text(meta) for meta in attachments)]
    blocks: list[Any] = []
    mapping: dict[str, str] = {}
    for index, line in enumerate(lines):
        if index == 0:
            block_id = f"block_{digest}_0"
        else:
            meta = attachments[index - 1]
            block_id = f"attref_{meta.attachment_id}"
            mapping[meta.attachment_id] = block_id
        blocks.append(TextBlock(text=line, id=block_id))
    message = Msg(
        name="user",
        role="user",
        id=f"msg_{digest}",
        content=blocks,
        metadata=metadata,
    )
    return dict(message.model_dump(mode="json")), mapping
