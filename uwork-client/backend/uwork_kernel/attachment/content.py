"""附件编辑内容通道（2026-12-04 附件整改 §13.8；自 attachment_service 拆出）。

read/write_content 编排：编辑授权入场券（已消费 edit grant＋nonce 绑定）、
hard deny/身份重验、``base_identity`` 防外部改动、同目录 tmp＋``os.replace``
原子写回并刷新文件身份。依赖注入 ``AttachmentService`` 单源（策略/存储/审计
共用同一实例），本模块不持第二份实现；路由与测试直接调用本模块。
"""

from __future__ import annotations

import os
import secrets
from pathlib import Path
from typing import Any

from uwork_kernel.attachment.grant import nonce_hash_of
from uwork_kernel.attachment.service import AttachmentService, AttachmentServiceError
from uwork_kernel.attachment.types import AttachmentRecord
from uwork_kernel.platform import path_policy
from uwork_kernel.platform.db import connect_db


async def read_content(
    service: AttachmentService, attachment_id: str, grant_id: str, *, nonce: str
) -> dict[str, Any]:
    """编辑读链：返回磁盘当前全文与当前 file_identity（仅 text/*，§13.8）。

    外部改动检测止于保存时点：打开编辑不做身份比对，读到的身份即用户基线。
    """
    record = service._require(attachment_id)
    _require_consumed_edit_grant(service, attachment_id, grant_id, nonce)
    _require_editable(service, record)
    current_identity = service._current_identity(record)
    if current_identity is None:
        service._mark_stale(record)
        raise AttachmentServiceError("ATTACHMENT_STALE", "文件身份已变化或不可读")
    target = Path(record.real_path)
    try:
        content = target.read_text(encoding="utf-8")
        size = target.stat().st_size
    except (OSError, UnicodeDecodeError) as exc:
        raise AttachmentServiceError(
            "ATTACHMENT_PREVIEW_UNSUPPORTED", "附件不是可读的 UTF-8 文本"
        ) from exc
    return {
        "content": content,
        "mime": record.mime,
        "size": size,
        "file_identity": current_identity,
    }


async def write_content(
    service: AttachmentService,
    attachment_id: str,
    grant_id: str,
    content: str,
    *,
    base_identity: str,
    nonce: str,
) -> dict[str, Any]:
    """编辑写回（§13.8）：base_identity 与当前文件身份不符＝冲突不覆盖；
    通过后同目录 tmp＋``os.replace`` 原子替换并刷新身份/大小。"""
    record = service._require(attachment_id)
    _require_consumed_edit_grant(service, attachment_id, grant_id, nonce)
    if service._policy.hard_denied(record.real_path):
        raise AttachmentServiceError("ATTACHMENT_DENIED", "附件路径策略已拒绝")
    if not record.mime.startswith("text/"):
        raise AttachmentServiceError(
            "ATTACHMENT_PREVIEW_UNSUPPORTED", "仅 text/* 附件支持编辑"
        )
    current_identity = service._current_identity(record)
    if current_identity is None:
        service._mark_stale(record)
        raise AttachmentServiceError("ATTACHMENT_STALE", "文件身份已变化或不可读")
    if base_identity != current_identity:
        raise AttachmentServiceError(
            "ATTACHMENT_EDIT_CONFLICT", "文件已被外部改动，拒绝覆盖"
        )
    payload = content.encode("utf-8")
    target = Path(record.real_path)
    temp = target.with_name(f".{target.name}.edit-{secrets.token_hex(6)}.tmp")
    try:
        temp.write_bytes(payload)
        os.replace(temp, target)
    except OSError as exc:
        temp.unlink(missing_ok=True)
        raise AttachmentServiceError(
            "ATTACHMENT_STALE", f"写回失败：{record.name}"
        ) from exc
    canonical = path_policy.canonical_file(record.real_path)
    identity = path_policy.file_identity(
        canonical.real_path, record.device_id, canonical.stat
    )
    service._attachments.refresh_file(
        service._account_id, attachment_id,
        file_identity=identity, size=canonical.size,
    )
    return {"size": canonical.size, "file_identity": identity}


def _require_consumed_edit_grant(
    service: AttachmentService, attachment_id: str, grant_id: str, nonce: str
) -> None:
    """编辑通道入场券：edit 操作且已消费、nonce 绑定、附件一致（§13.8）。"""
    with connect_db(service._db_path) as conn:
        row = conn.execute(
            "SELECT attachment_id, operation, status, nonce_hash"
            " FROM business_attachment_grant WHERE grant_id=? AND account_id=?",
            (grant_id, service._account_id),
        ).fetchone()
    if row is None or str(row[0]) != attachment_id or str(row[1]) != "edit":
        raise AttachmentServiceError("ATTACHMENT_STALE", "编辑授权不存在或与附件不符")
    if str(row[2]) != "consumed" or nonce_hash_of(nonce) != str(row[3]):
        raise AttachmentServiceError(
            "ATTACHMENT_GRANT_REPLAY", "编辑授权未消费或 nonce 不符"
        )


def _require_editable(service: AttachmentService, record: AttachmentRecord) -> None:
    """编辑读链硬门：hard deny→DENIED；非 text/*→UNSUPPORTED。

    身份差异不在此拦（外部改动检测止于保存时点的 base_identity 比对，§13.8）。
    """
    if service._policy.hard_denied(record.real_path):
        raise AttachmentServiceError("ATTACHMENT_DENIED", "附件路径策略已拒绝")
    if not record.mime.startswith("text/"):
        raise AttachmentServiceError(
            "ATTACHMENT_PREVIEW_UNSUPPORTED", "仅 text/* 附件支持编辑读取"
        )
