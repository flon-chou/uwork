"""附件域数据类型（登记行投影与登记结果）。

登记行的唯一真源＝``business_chat_attachment``；本模块只放域对象与行↔对象映射，
不持有状态、不做 I/O（存储契约见 attachment_store）。单列成模块：存储层、服务层、
装配层共用同一份类型，避免各持一份字段映射。
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class AttachmentRecord:
    """``business_chat_attachment`` 行投影（字段与 DDL 一一对应）。"""

    account_id: str
    owner_type: str
    owner_id: str
    attachment_id: str
    real_path: str
    device_id: str
    file_identity: str
    name: str
    size: int
    mime: str
    added_at: str
    availability: str | None
    preview_kind: str | None
    status: str
    removed_at: str | None
    registration_origin: str = "upload"
    entry_kind: str = "file"


@dataclass(frozen=True, slots=True)
class RegisterOutcome:
    """登记结果：目录返回 directory_detected（引导绑定空间，§13.1）。"""

    attachment: AttachmentRecord | None
    directory_detected: bool
    real_path: str
    deduplicated: bool

    @property
    def attachment_id(self) -> str:
        return self.attachment.attachment_id if self.attachment is not None else ""

    @property
    def status(self) -> str:
        return self.attachment.status if self.attachment is not None else "directory_detected"


def record_from_row(row: tuple[object, ...]) -> AttachmentRecord:
    """行元组 → 登记行投影（列序与 DDL 一致）。"""
    return AttachmentRecord(
        account_id=str(row[0]),
        owner_type=str(row[1]),
        owner_id=str(row[2]),
        attachment_id=str(row[3]),
        real_path=str(row[4]),
        device_id=str(row[5]),
        file_identity=str(row[6]),
        name=str(row[7]),
        size=int(str(row[8])),
        mime=str(row[9]),
        added_at=str(row[10]),
        availability=row[11] if row[11] is None else str(row[11]),
        preview_kind=row[12] if row[12] is None else str(row[12]),
        status=str(row[13]),
        removed_at=row[14] if row[14] is None else str(row[14]),
        registration_origin=str(row[15]),
        entry_kind=str(row[16]),
    )
