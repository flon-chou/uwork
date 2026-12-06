"""编辑重发前的附件重验（与发送期同契约：归属/状态/路径硬拒/文件身份）。"""

from __future__ import annotations

import stat
from pathlib import Path
from typing import Any

from uwork_kernel.attachment.store import AttachmentStore, AttachmentStoreError
from uwork_kernel.platform.path_policy import file_identity, hard_denied


def validate_attachments(
    attachments: AttachmentStore, account_id: str, session_id: str, attachment_ids: list[str]
) -> None:
    """逐个重验；任一不通过即拒并把库内状态收敛到对应终态。"""
    for attachment_id in attachment_ids:
        record = attachments.get(account_id, attachment_id)
        if record is None or record.owner_type != "session" or record.owner_id != session_id:
            raise AttachmentStoreError("ATTACHMENT_STALE", "附件不存在或不属于当前会话")
        if record.status == "denied":
            raise AttachmentStoreError("ATTACHMENT_DENIED", "附件路径策略已拒绝")
        if record.status == "removed":
            raise AttachmentStoreError("ATTACHMENT_STALE", "附件已移除")
        if hard_denied(record.real_path):
            attachments.validate(
                account_id, attachment_id, status="denied", availability="available"
            )
            raise AttachmentStoreError("ATTACHMENT_DENIED", "附件路径策略已拒绝")
        revalidate_file(attachments, account_id, record)


def revalidate_file(attachments: AttachmentStore, account_id: str, record: Any) -> None:
    """文件身份变化或不可读即置 stale/missing 并拒。"""
    try:
        resolved = Path(record.real_path).resolve(strict=True)
        info = resolved.stat()
        valid = stat.S_ISREG(info.st_mode) and file_identity(
            str(resolved), record.device_id, info
        ) == record.file_identity
    except OSError:
        valid = False
    if valid:
        return
    attachments.validate(
        account_id, record.attachment_id, status="stale", availability="missing"
    )
    raise AttachmentStoreError("ATTACHMENT_STALE", "附件文件身份已变化或不可读")
