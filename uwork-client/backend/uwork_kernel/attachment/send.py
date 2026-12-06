"""发送期附件门（校验、fail-closed 丢弃、身份重验）。

发送（chat_send）期附件校验：归属/状态/策略不符按产品错误码硬拒（执行边界）；
登记行缺失＝fail-closed——不注入模型上下文、不抛全局错，只留日志（模型不得拿到
读不到的附件 ID）。
"""

from __future__ import annotations

import logging
import stat
from pathlib import Path

from uwork_kernel.attachment.store import AttachmentStore, AttachmentStoreError
from uwork_kernel.attachment.types import AttachmentRecord
from uwork_kernel.platform.path_policy import file_identity, hard_denied

_LOGGER = logging.getLogger("uwork_kernel.attachment.send")


def usable_attachment_ids(
    store: AttachmentStore,
    account_id: str,
    owner: tuple[str, str],
    attachment_ids: list[str],
) -> list[str]:
    """校验附件并返回可注入模型的附件 ID 列表（登记行缺失＝fail-closed 丢弃）。"""
    owner_type, owner_id = owner
    usable: list[str] = []
    for attachment_id in attachment_ids:
        record = store.get(account_id, attachment_id)
        if record is None:
            _LOGGER.debug(
                "附件登记行缺失，跳过注入：account=%s attachment_id=%s", account_id, attachment_id
            )
            continue
        if record.owner_type != owner_type or record.owner_id != owner_id:
            raise AttachmentStoreError("ATTACHMENT_STALE", "附件不存在或不属于当前 owner")
        if record.status == "denied":
            raise AttachmentStoreError("ATTACHMENT_DENIED", "附件路径策略已拒绝")
        if record.status == "removed":
            raise AttachmentStoreError("ATTACHMENT_STALE", "附件已移除")
        if hard_denied(record.real_path):
            # 发送前权限重验：策略硬拒变化置 denied（Task 7，§13.2/§13.6）
            store.validate(
                account_id, record.attachment_id, status="denied", availability="available"
            )
            raise AttachmentStoreError("ATTACHMENT_DENIED", "附件路径策略已拒绝")
        revalidate(store, account_id, record)
        usable.append(attachment_id)
    return usable


def revalidate(store: AttachmentStore, account_id: str, record: AttachmentRecord) -> None:
    """发送前身份重验：文件身份已变化或不可读＝stale 拒绝。"""
    path = Path(record.real_path)
    try:
        resolved = path.resolve(strict=True)
        info = resolved.stat()
        identity = file_identity(str(resolved), record.device_id, info)
        valid = stat.S_ISREG(info.st_mode) and identity == record.file_identity
    except OSError:
        valid = False
    store.validate(
        account_id,
        record.attachment_id,
        status="ready" if valid else "stale",
        availability="available" if valid else "missing",
    )
    if not valid:
        raise AttachmentStoreError("ATTACHMENT_STALE", "附件文件身份已变化或不可读")
