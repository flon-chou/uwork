"""单次授权存储（聊天窗口重设计 Task 2；软件设计 §2.7.2）。

``business_attachment_grant`` 契约（设计 §13.4，术语表 A.2.4）：
- 附件添加/预览/系统打开/预览联网共用一张表；nonce 由 main 生成高熵随机值，
  内核只落 SHA-256 哈希，账号内唯一（``uq_grant_nonce``）。
- 初版 TTL：attachment_add 60 秒、preview/system_open/preview_network 5 分钟
  （不开放配置面）。
- ``target_hash`` 必含 attachment＋文件身份＋operation＋policy_version（设计 §13.4）；
  preview_network 另含规范化目标 URL 的 SHA-256（URL 规范化由调用方负责，本存储按传入串哈希）。
- ``consume`` 条件更新原子消费（status='issued' 且未过期），并按当前文件身份
  重算 target_hash/target_url_hash：重复 nonce→``ATTACHMENT_GRANT_REPLAY``、
  文件被替换→``ATTACHMENT_STALE``、URL 被替换→
  ``ATTACHMENT_GRANT_TARGET_MISMATCH``。
"""

from __future__ import annotations

import hashlib
import secrets
import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

from uwork_kernel.db import tx_db

# 初版 grant TTL（秒；不开放配置面，设计 §13.4）。
_GRANT_TTL_SECONDS = {
    "attachment_add": 60,
    "preview": 300,
    "system_open": 300,
    "preview_network": 300,
}

_GRANT_COLUMNS = (
    "grant_id, account_id, attachment_id, operation, target_hash, target_url_hash,"
    " policy_version, nonce_hash, status, expires_at, consumed_at, audit_id,"
    " preview_session_id, parent_grant_id"
)


@dataclass(frozen=True, slots=True)
class GrantIssueResult:
    """issue 结果（不含 nonce 明文；失败时 grant_id 为空串）。"""

    grant_id: str
    operation: str
    expires_at: str
    policy_version: int
    error_code: str | None = None


@dataclass(frozen=True, slots=True)
class GrantConsumeResult:
    """consume 结果；失败时 ok=False 并带已登记错误码。"""

    ok: bool
    code: str | None = None
    grant_id: str | None = None
    real_path: str | None = None
    mime: str | None = None
    preview_kind: str | None = None
    preview_session_id: str | None = None


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def nonce_hash_of(nonce: str) -> str:
    """nonce 哈希（审计与存储层共用，保证明文不落任何持久化路径）。"""
    return hashlib.sha256(nonce.encode("utf-8")).hexdigest()


def _target_hash(
    attachment_id: str, file_identity: str, operation: str, policy_version: int
) -> str:
    """target_hash 材料＝attachment_id＋file_identity＋operation＋policy_version。"""
    return hashlib.sha256(
        "\x1f".join(
            (attachment_id, file_identity, operation, str(policy_version))
        ).encode("utf-8")
    ).hexdigest()


def _target_url_hash(target_url: str) -> str:
    return hashlib.sha256(target_url.encode("utf-8")).hexdigest()


class GrantStore:
    """``business_attachment_grant`` 读写全契约（单账号运行时）。"""

    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path

    def issue(
        self,
        *,
        account_id: str,
        attachment_id: str,
        operation: str,
        nonce: str,
        policy_version: int = 1,
        preview_session_id: str | None = None,
        parent_grant_id: str | None = None,
        target_url: str | None = None,
    ) -> GrantIssueResult:
        """签发单次授权；nonce 账号内唯一，重复签发返回 ATTACHMENT_GRANT_REPLAY。"""
        if operation not in _GRANT_TTL_SECONDS:
            raise ValueError(f"未知授权操作：{operation}")
        url_hash = _target_url_hash(target_url) if target_url is not None else None
        if operation == "preview_network" and url_hash is None:
            raise ValueError("preview_network 授权必须绑定目标 URL")
        nonce_hash = nonce_hash_of(nonce)
        grant_id = secrets.token_hex(12)
        expires_at = (
            datetime.now(UTC) + timedelta(seconds=_GRANT_TTL_SECONDS[operation])
        ).isoformat()
        with tx_db(self._db_path) as conn:
            attachment = conn.execute(
                "SELECT file_identity, account_id FROM business_chat_attachment"
                " WHERE attachment_id=?",
                (attachment_id,),
            ).fetchone()
            if attachment is None or str(attachment[1]) != account_id:
                return GrantIssueResult(
                    grant_id="",
                    operation=operation,
                    expires_at="",
                    policy_version=policy_version,
                    error_code="ATTACHMENT_STALE",
                )
            target_hash = _target_hash(
                attachment_id, str(attachment[0]), operation, policy_version
            )
            try:
                conn.execute(
                    "INSERT INTO business_attachment_grant (" + _GRANT_COLUMNS + ")"
                    " VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'issued', ?, NULL, NULL, ?, ?)",
                    (
                        grant_id,
                        account_id,
                        attachment_id,
                        operation,
                        target_hash,
                        url_hash,
                        policy_version,
                        nonce_hash,
                        expires_at,
                        preview_session_id,
                        parent_grant_id,
                    ),
                )
            except sqlite3.IntegrityError:
                # uq_grant_nonce 命中：同账号重复 nonce 一律拒绝。
                return GrantIssueResult(
                    grant_id="",
                    operation=operation,
                    expires_at="",
                    policy_version=policy_version,
                    error_code="ATTACHMENT_GRANT_REPLAY",
                )
        return GrantIssueResult(
            grant_id=grant_id,
            operation=operation,
            expires_at=expires_at,
            policy_version=policy_version,
        )

    def consume(
        self,
        *,
        account_id: str,
        grant_id: str,
        nonce: str,
        target_url: str | None = None,
    ) -> GrantConsumeResult:
        """条件更新原子消费；调用方须处于独立事务内（本方法自管事务）。"""
        with tx_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT g.operation, g.target_hash, g.target_url_hash,"
                " g.policy_version, g.nonce_hash, g.status, g.expires_at,"
                " g.preview_session_id, a.real_path, a.mime, a.preview_kind,"
                " a.file_identity, a.account_id, g.attachment_id"
                " FROM business_attachment_grant g"
                " JOIN business_chat_attachment a ON a.attachment_id=g.attachment_id"
                " WHERE g.grant_id=?",
                (grant_id,),
            ).fetchone()
            if row is None:
                return GrantConsumeResult(ok=False, code="ATTACHMENT_STALE")
            (
                operation,
                target_hash,
                target_url_hash,
                policy_version,
                nonce_hash,
                status,
                expires_at,
                preview_session_id,
                real_path,
                mime,
                preview_kind,
                file_identity,
                owner_account,
                attachment_id,
            ) = row
            if str(owner_account) != account_id:
                return GrantConsumeResult(ok=False, code="ATTACHMENT_STALE")
            if nonce_hash_of(nonce) != str(nonce_hash) or str(status) != "issued":
                # 非 issued（consumed/expired/revoked）或 nonce 不符：统一按重放拒绝。
                self._mark_expired(conn, grant_id, str(status), str(expires_at))
                return GrantConsumeResult(ok=False, code="ATTACHMENT_GRANT_REPLAY")
            if str(expires_at) <= _utc_now():
                conn.execute(
                    "UPDATE business_attachment_grant SET status='expired'"
                    " WHERE grant_id=? AND status='issued'",
                    (grant_id,),
                )
                return GrantConsumeResult(ok=False, code="ATTACHMENT_GRANT_REPLAY")
            if target_url_hash is not None and (
                target_url is None
                or _target_url_hash(target_url) != str(target_url_hash)
            ):
                # URL 被替换（逐跳重验失败）：不消费，授权保留至原 expiry。
                return GrantConsumeResult(
                    ok=False, code="ATTACHMENT_GRANT_TARGET_MISMATCH", grant_id=grant_id
                )
            if _target_hash(
                str(attachment_id),
                str(file_identity),
                str(operation),
                int(policy_version),
            ) != str(target_hash):
                # 附件或文件身份已变（被替换/改动）：不消费。
                return GrantConsumeResult(
                    ok=False, code="ATTACHMENT_STALE", grant_id=grant_id
                )
            cursor = conn.execute(
                "UPDATE business_attachment_grant SET status='consumed',"
                " consumed_at=? WHERE grant_id=? AND status='issued'",
                (_utc_now(), grant_id),
            )
            if cursor.rowcount == 0:
                return GrantConsumeResult(ok=False, code="ATTACHMENT_GRANT_REPLAY")
            return GrantConsumeResult(
                ok=True,
                grant_id=grant_id,
                real_path=str(real_path),
                mime=str(mime),
                preview_kind=(
                    preview_kind if preview_kind is None else str(preview_kind)
                ),
                preview_session_id=(
                    preview_session_id
                    if preview_session_id is None
                    else str(preview_session_id)
                ),
            )

    def revoke(self, grant_id: str) -> None:
        """撤销 issued 授权（预览关闭/清理路径）；已消费行为保持不变。"""
        with tx_db(self._db_path) as conn:
            conn.execute(
                "UPDATE business_attachment_grant SET status='revoked'"
                " WHERE grant_id=? AND status='issued'",
                (grant_id,),
            )

    def revoke_for_attachment(self, attachment_id: str) -> None:
        """按附件撤销全部 issued 授权（owner 清理/策略变化路径）。"""
        with tx_db(self._db_path) as conn:
            conn.execute(
                "UPDATE business_attachment_grant SET status='revoked'"
                " WHERE attachment_id=? AND status='issued'",
                (attachment_id,),
            )

    @staticmethod
    def _mark_expired(
        conn: sqlite3.Connection, grant_id: str, status: str, expires_at: str
    ) -> None:
        """仍为 issued 但已过期的行落 expired 终态（消费路径顺带收口）。"""
        if status == "issued" and expires_at <= _utc_now():
            conn.execute(
                "UPDATE business_attachment_grant SET status='expired'"
                " WHERE grant_id=? AND status='issued'",
                (grant_id,),
            )
