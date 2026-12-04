"""附件元数据存储（聊天窗口重设计 Task 2；软件设计 §2.7.2）。

``business_chat_attachment``／``business_chat_attachment_ref`` 契约（设计 §13.2/§13.6）：
- 元数据按 owner（draft/session）登记；引用式落点不复制文件。
- 登记去重以 ``file_identity`` 为准：同 owner 同身份复用既有行；同账号的草稿行
  被新 owner 选中时改属复用（草稿轮换不产生第二个 attachment_id）。
- 文件身份变化（size/mtime_ns 变）＝新的 file_identity：新行新 ID，旧行保 stale
  语义不被覆盖。
- 同 owner 活跃引用上限 50：selected/validating/ready/attached/checking/stale
  计数（denied/removed 不计），按 distinct file_identity 口径；相同
  file_identity 不重复计数。
- 消息引用写入 ``business_chat_attachment_ref``；删除消息只删对应引用行，
  不误删仍被其他消息引用的附件元数据；``cleanup_owner`` 只删引用/授权行，
  不删源文件；带消息引用行的登记行不随 owner 清理删除（已发送附件不消失）。
"""

from __future__ import annotations

import secrets
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Final

from uwork_kernel.attachment_types import AttachmentRecord, record_from_row
from uwork_kernel.db import tx_db
from uwork_kernel.official_messages import AttachmentRefMeta

_ATTACHMENT_COLUMNS = (
    "account_id, owner_type, owner_id, attachment_id, real_path, device_id,"
    " file_identity, name, size, mime, added_at, availability, preview_kind,"
    " status, removed_at"
)

# 活跃状态集合（§13.2 上限口径；denied/removed 不计）。
ACTIVE_STATUSES: Final[frozenset[str]] = frozenset(
    {"selected", "validating", "ready", "attached", "checking", "stale"}
)

# 每 owner 活跃引用上限（设计 §13.2，产品常量）。
ACTIVE_LIMIT: Final = 50

attachment_active_statuses_sql = ",".join(f"'{status}'" for status in ACTIVE_STATUSES)


class AttachmentStoreError(RuntimeError):
    """附件存储产品错误（code 取已登记错误码，如 ATTACHMENT_LIMIT）。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


class AttachmentStore:
    """附件元数据＋消息引用读写全契约（单账号运行时）。"""

    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path

    def register(
        self,
        account_id: str,
        owner_type: str,
        owner_id: str,
        *,
        real_path: str,
        device_id: str,
        file_identity: str,
        name: str,
        size: int,
        mime: str,
        preview_kind: str | None = None,
        availability: str | None = None,
        status: str = "selected",
    ) -> tuple[AttachmentRecord, bool]:
        """登记附件；同 owner 内相同 file_identity 的活跃行去重返回既有行。

        跨草稿轮换：同账号下同一 file_identity 的草稿行改属当前 owner 后复用，
        attachment_id 保持稳定（同一文件不因草稿 owner 轮换产生第二个 ID）。
        会话持有的行不改属——已投递会话的附件不被新 owner 抢走。

        超出活跃上限抛 ``ATTACHMENT_LIMIT``（按 distinct file_identity 计数）。
        """
        with tx_db(self._db_path) as conn:
            duplicate = conn.execute(
                "SELECT " + _ATTACHMENT_COLUMNS + " FROM business_chat_attachment"
                " WHERE account_id=? AND owner_type=? AND owner_id=? AND file_identity=?"
                " AND status IN (" + attachment_active_statuses_sql + ") LIMIT 1",
                (account_id, owner_type, owner_id, file_identity),
            ).fetchone()
            if duplicate is not None:
                return record_from_row(duplicate), False
            reusable = conn.execute(
                "SELECT " + _ATTACHMENT_COLUMNS + " FROM business_chat_attachment"
                " WHERE account_id=? AND owner_type='draft' AND file_identity=?"
                " AND status IN (" + attachment_active_statuses_sql + ") LIMIT 1",
                (account_id, file_identity),
            ).fetchone()
            if reusable is not None:
                # 草稿行改属：行随持有者迁移，ID 不变
                self._check_limit(conn, account_id, owner_type, owner_id, file_identity)
                attachment_id = str(reusable[3])
                conn.execute(
                    "UPDATE business_chat_attachment SET owner_type=?, owner_id=?"
                    " WHERE attachment_id=?",
                    (owner_type, owner_id, attachment_id),
                )
                row = conn.execute(
                    "SELECT " + _ATTACHMENT_COLUMNS + " FROM business_chat_attachment"
                    " WHERE attachment_id=?",
                    (attachment_id,),
                ).fetchone()
                assert row is not None
                return record_from_row(row), False
            self._check_limit(conn, account_id, owner_type, owner_id, file_identity)
            attachment_id = secrets.token_hex(12)
            conn.execute(
                "INSERT INTO business_chat_attachment (" + _ATTACHMENT_COLUMNS + ")"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
                (
                    account_id,
                    owner_type,
                    owner_id,
                    attachment_id,
                    real_path,
                    device_id,
                    file_identity,
                    name,
                    size,
                    mime,
                    _utc_now(),
                    availability,
                    preview_kind,
                    status,
                ),
            )
            row = conn.execute(
                "SELECT " + _ATTACHMENT_COLUMNS + " FROM business_chat_attachment"
                " WHERE attachment_id=?",
                (attachment_id,),
            ).fetchone()
            assert row is not None
            return record_from_row(row), True

    def get(self, account_id: str, attachment_id: str) -> AttachmentRecord | None:
        with tx_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT " + _ATTACHMENT_COLUMNS + " FROM business_chat_attachment"
                " WHERE account_id=? AND attachment_id=?",
                (account_id, attachment_id),
            ).fetchone()
        return record_from_row(row) if row is not None else None

    def list_by_owner(
        self, account_id: str, owner_type: str, owner_id: str
    ) -> list[AttachmentRecord]:
        with tx_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT " + _ATTACHMENT_COLUMNS + " FROM business_chat_attachment"
                " WHERE account_id=? AND owner_type=? AND owner_id=?"
                " ORDER BY added_at, attachment_id",
                (account_id, owner_type, owner_id),
            ).fetchall()
        return [record_from_row(row) for row in rows]

    def validate(
        self,
        account_id: str,
        attachment_id: str,
        *,
        status: str,
        availability: str | None,
    ) -> AttachmentRecord:
        """记录一次重验结论（ready/denied/stale/…，状态机见设计 §13.2）。"""
        with tx_db(self._db_path) as conn:
            cursor = conn.execute(
                "UPDATE business_chat_attachment SET status=?, availability=?"
                " WHERE account_id=? AND attachment_id=?",
                (status, availability, account_id, attachment_id),
            )
            if cursor.rowcount == 0:
                raise AttachmentStoreError(
                    "ATTACHMENT_STALE", "附件不存在或不可见"
                )
            row = conn.execute(
                "SELECT " + _ATTACHMENT_COLUMNS + " FROM business_chat_attachment"
                " WHERE attachment_id=?",
                (attachment_id,),
            ).fetchone()
            assert row is not None
            return record_from_row(row)

    def mark_status(self, account_id: str, attachment_id: str, status: str) -> AttachmentRecord:
        """写入一次状态机迁移（§13.2 checking/ready 等；availability 记 available）。"""
        return self.validate(account_id, attachment_id, status=status, availability="available")

    def refresh_file(
        self, account_id: str, attachment_id: str, *, file_identity: str, size: int
    ) -> AttachmentRecord:
        """编辑写回后刷新身份列（附件行保持同一 ID，身份/大小随内容更新，§13.8）。"""
        with tx_db(self._db_path) as conn:
            cursor = conn.execute(
                "UPDATE business_chat_attachment SET file_identity=?, size=?,"
                " availability='available' WHERE account_id=? AND attachment_id=?",
                (file_identity, size, account_id, attachment_id),
            )
            if cursor.rowcount == 0:
                raise AttachmentStoreError("ATTACHMENT_STALE", "附件不存在或不可见")
            row = conn.execute(
                "SELECT " + _ATTACHMENT_COLUMNS + " FROM business_chat_attachment"
                " WHERE attachment_id=?",
                (attachment_id,),
            ).fetchone()
            assert row is not None
            return record_from_row(row)

    def mark_attached(self, account_id: str, attachment_ids: list[str]) -> None:
        """send accepted 后把随消息发送的附件置 attached（§13.2 ready→attached）。

        removed/denied 与已不存在的行不回写（移除/拒绝不因发送受理而复活）。
        """
        for attachment_id in attachment_ids:
            record = self.get(account_id, attachment_id)
            if record is None or record.status in ("removed", "denied"):
                continue
            self.validate(
                account_id, attachment_id, status="attached", availability="available"
            )

    def remove(self, account_id: str, attachment_id: str) -> None:
        """移除：denied/removed 不计活跃；行保留供审计与去重判断。"""
        with tx_db(self._db_path) as conn:
            conn.execute(
                "UPDATE business_chat_attachment SET status='removed', removed_at=?"
                " WHERE account_id=? AND attachment_id=? AND status<>'removed'",
                (_utc_now(), account_id, attachment_id),
            )

    def count_active(self, account_id: str, owner_type: str, owner_id: str) -> int:
        """活跃引用计数（distinct file_identity；denied/removed 不计）。"""
        with tx_db(self._db_path) as conn:
            (count,) = conn.execute(
                "SELECT COUNT(DISTINCT file_identity) FROM business_chat_attachment"
                " WHERE account_id=? AND owner_type=? AND owner_id=? AND status IN ("
                + attachment_active_statuses_sql + ")",
                (account_id, owner_type, owner_id),
            ).fetchone()
        return int(count)

    @staticmethod
    def _check_limit(
        conn: sqlite3.Connection,
        account_id: str,
        owner_type: str,
        owner_id: str,
        file_identity: str,
    ) -> None:
        """活跃上限判定：按 distinct file_identity 计，同文件别名路径不新增计数。"""
        (active, known_identity) = conn.execute(
            "SELECT COUNT(DISTINCT file_identity),"
            " MAX(CASE WHEN file_identity=? THEN 1 ELSE 0 END)"
            " FROM business_chat_attachment"
            " WHERE account_id=? AND owner_type=? AND owner_id=? AND status IN ("
            + attachment_active_statuses_sql + ")",
            (file_identity, account_id, owner_type, owner_id),
        ).fetchone()
        if int(active) >= ACTIVE_LIMIT and not int(known_identity):
            raise AttachmentStoreError(
                "ATTACHMENT_LIMIT", "同 owner 活跃附件引用已达上限 50"
            )

    def cleanup_owner(
        self, account_id: str, owner_type: str, owner_id: str, *, keep_referenced: bool = False
    ) -> list[str]:
        """owner 清理：删附件行（引用/授权经 FK 级联）；只删行不删源文件。

        ``keep_referenced=True``：带消息引用行（``business_chat_attachment_ref``）的
        登记行保留——已随消息发送的附件不因 owner 清理而消失（模型侧仍可读取、
        界面附件块仍有依据）。返回被删的 attachment_id 列表。
        """
        with tx_db(self._db_path) as conn:
            query = (
                "SELECT attachment_id FROM business_chat_attachment"
                " WHERE account_id=? AND owner_type=? AND owner_id=?"
            )
            params: tuple[object, ...] = (account_id, owner_type, owner_id)
            if keep_referenced:
                query += (
                    " AND attachment_id NOT IN"
                    " (SELECT attachment_id FROM business_chat_attachment_ref)"
                )
            rows = conn.execute(query, params).fetchall()
            attachment_ids = [str(row[0]) for row in rows]
            if not attachment_ids:
                return []
            placeholders = ",".join("?" for _ in attachment_ids)
            conn.execute(
                "DELETE FROM business_chat_attachment WHERE attachment_id IN ("
                + placeholders + ")",
                tuple(attachment_ids),
            )
            return attachment_ids

    # —— 消息引用 ——

    def add_ref(
        self,
        account_id: str,
        attachment_id: str,
        *,
        source_message_id: str,
        source_block_id: str,
        client_message_id: str | None = None,
    ) -> None:
        """写入消息块↔附件引用（官方 accepted 前可先落 block_id、留空消息 ID）。"""
        with tx_db(self._db_path) as conn:
            owner = conn.execute(
                "SELECT owner_type, owner_id FROM business_chat_attachment"
                " WHERE account_id=? AND attachment_id=?",
                (account_id, attachment_id),
            ).fetchone()
            if owner is None:
                raise AttachmentStoreError("ATTACHMENT_STALE", "附件不存在或不可见")
            conn.execute(
                "INSERT OR IGNORE INTO business_chat_attachment_ref ("
                " attachment_id, source_message_id, source_block_id,"
                " client_message_id) VALUES (?, ?, ?, ?)",
                (attachment_id, source_message_id, source_block_id, client_message_id),
            )

    def fill_ref_message_id(
        self, attachment_id: str, *, source_block_id: str, source_message_id: str
    ) -> None:
        """官方 accepted 后按 block_id 回填 source_message_id（snapshot 兜底共用）。"""
        with tx_db(self._db_path) as conn:
            conn.execute(
                "UPDATE business_chat_attachment_ref SET source_message_id=?"
                " WHERE attachment_id=? AND source_block_id=?"
                " AND source_message_id=''",
                (source_message_id, attachment_id, source_block_id),
            )

    def list_refs(self, attachment_id: str) -> list[tuple[str, str, str | None]]:
        """引用视图：(source_message_id, source_block_id, client_message_id)。"""
        with tx_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT source_message_id, source_block_id, client_message_id"
                " FROM business_chat_attachment_ref WHERE attachment_id=?"
                " ORDER BY source_message_id, source_block_id",
                (attachment_id,),
            ).fetchall()
        return [
            (str(row[0]), str(row[1]), row[2] if row[2] is None else str(row[2]))
            for row in rows
        ]

    def delete_refs_for_messages(self, source_message_ids: list[str]) -> None:
        """删除消息只删对应引用行；不触碰附件元数据与其他消息的共享引用。"""
        if not source_message_ids:
            return
        placeholders = ",".join("?" for _ in source_message_ids)
        with tx_db(self._db_path) as conn:
            conn.execute(
                "DELETE FROM business_chat_attachment_ref"
                f" WHERE source_message_id IN ({placeholders})",
                tuple(source_message_ids),
            )


def attachment_meta_of(
    store: AttachmentStore, account_id: str, attachment_id: str
) -> AttachmentRefMeta:
    """发送/编辑重发期附件结构行元数据（裸 id 投影用；缺失即 STALE，路径不出）。

    2026-12-01 五轮反馈：chat_send 与 chat_edit_recover 共用同一提取，不再各持副本。
    """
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
