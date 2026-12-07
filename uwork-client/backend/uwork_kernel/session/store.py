"""发送/编辑重发幂等 dispatch 存储（聊天窗口重设计 Task 2；软件设计 §2.7.2）。

``business_chat_dispatch`` 契约（设计 §7.1）：
- 同 client_message_id＋同 payload_digest 幂等返回既有行；异摘要拒绝
  （``CHAT_DISPATCH_CONFLICT``）；accepted 历史行不阻止新 client_message_id。
- send digest 绑定 owner＋operation=send＋payload；edit_resend digest 额外绑定
  target/target_created_at/anchor，不得复用发送命令字段。
- 仅 dispatching/unknown 的 edit_resend 属于活动编辑（阻止删除与并发编辑）。
- ``persist_session`` 在官方 session 创建后立即持久化 session/agent；
  ``migrate_owner`` 在同一事务内把 dispatch 与 draft 附件行迁到 session owner。
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from uwork_kernel.platform.db import tx_db

_DISPATCH_COLUMNS = (
    "client_message_id, account_id, owner_type, owner_id, payload_json,"
    " payload_digest, operation, target_message_id, target_created_at,"
    " anchor_message_id, status, session_id, agent_id, bind_status,"
    " queue_item_id, error_code, created_at, updated_at"
)


class ChatDispatchConflict(RuntimeError):
    """同 client_message_id 异 payload_digest：幂等键冲突（已登记产品错误码）。"""

    code = "CHAT_DISPATCH_CONFLICT"


class DispatchStateError(RuntimeError):
    """dispatch 状态机 misuse（内部编程错误，无产品错误码）。"""


@dataclass(frozen=True, slots=True)
class DispatchRecord:
    """``business_chat_dispatch`` 行投影（字段与 DDL 一一对应）。"""

    client_message_id: str
    account_id: str
    owner_type: str
    owner_id: str
    payload_json: str
    payload_digest: str
    operation: str
    target_message_id: str | None
    target_created_at: str | None
    anchor_message_id: str | None
    status: str
    session_id: str | None
    agent_id: str | None
    bind_status: int | None
    queue_item_id: str | None
    error_code: str | None
    created_at: str
    updated_at: str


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


def _record_from_row(row: tuple[object, ...]) -> DispatchRecord:
    return DispatchRecord(
        client_message_id=str(row[0]),
        account_id=str(row[1]),
        owner_type=str(row[2]),
        owner_id=str(row[3]),
        payload_json=str(row[4]),
        payload_digest=str(row[5]),
        operation=str(row[6]),
        target_message_id=row[7] if row[7] is None else str(row[7]),
        target_created_at=row[8] if row[8] is None else str(row[8]),
        anchor_message_id=row[9] if row[9] is None else str(row[9]),
        status=str(row[10]),
        session_id=row[11] if row[11] is None else str(row[11]),
        agent_id=row[12] if row[12] is None else str(row[12]),
        bind_status=row[13] if row[13] is None else int(str(row[13])),
        queue_item_id=row[14] if row[14] is None else str(row[14]),
        error_code=row[15] if row[15] is None else str(row[15]),
        created_at=str(row[16]),
        updated_at=str(row[17]),
    )


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


class ChatStore:
    """``business_chat_dispatch`` 读写全契约（单账号运行时）。"""

    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path

    # —— 幂等写入 ——

    def put_prepared(
        self,
        *,
        account_id: str,
        client_message_id: str,
        owner_type: str,
        owner_id: str,
        payload_json: str,
        operation: str = "send",
        target_message_id: str | None = None,
        target_created_at: str | None = None,
        anchor_message_id: str | None = None,
    ) -> tuple[DispatchRecord, bool]:
        """写入 prepared 行；同 ID 同摘要返回既有行（created=False），异摘要冲突。

        accepted 历史行同样按同摘要幂等返回（不阻止新 client_message_id 发送）。
        """
        digest = dispatch_digest(
            operation,
            owner_type,
            owner_id,
            payload_json,
            target_message_id=target_message_id,
            target_created_at=target_created_at,
            anchor_message_id=anchor_message_id,
        )
        with tx_db(self._db_path) as conn:
            try:
                now = _utc_now()
                conn.execute(
                    f"INSERT INTO business_chat_dispatch ({_DISPATCH_COLUMNS}) VALUES"
                    " (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'prepared', NULL, NULL, NULL,"
                    " NULL, NULL, ?, ?)",
                    (
                        client_message_id,
                        account_id,
                        owner_type,
                        owner_id,
                        payload_json,
                        digest,
                        operation,
                        target_message_id,
                        target_created_at,
                        anchor_message_id,
                        now,
                        now,
                    ),
                )
            except sqlite3.IntegrityError:
                # 并发同 ID：以库内既有行为准重走幂等/冲突判定。
                existing = self._read(conn, client_message_id)
                if existing is None:
                    raise
                return ChatStore._require_same_digest(existing, digest)
        record = self.get(client_message_id)
        assert record is not None
        return record, True

    @staticmethod
    def _require_same_digest(
        record: DispatchRecord, digest: str
    ) -> tuple[DispatchRecord, bool]:
        if record.payload_digest != digest:
            raise ChatDispatchConflict(
                "client_message_id 已绑定不同载荷摘要，拒绝复用幂等键"
            )
        return record, False

    # —— 读取 ——

    def get(self, client_message_id: str) -> DispatchRecord | None:
        with tx_db(self._db_path) as conn:
            return self._read(conn, client_message_id)

    @staticmethod
    def _read(conn: sqlite3.Connection, client_message_id: str) -> DispatchRecord | None:
        row = conn.execute(
            "SELECT "
            + _DISPATCH_COLUMNS
            + " FROM business_chat_dispatch WHERE client_message_id=?",
            (client_message_id,),
        ).fetchone()
        return _record_from_row(row) if row is not None else None

    def list_by_owner(
        self, account_id: str, owner_type: str, owner_id: str
    ) -> list[DispatchRecord]:
        """owner 维度 pending 视图（prepared/dispatching/unknown，不含 accepted 历史）。"""
        with tx_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT "
                + _DISPATCH_COLUMNS
                + " FROM business_chat_dispatch WHERE account_id=? AND"
                " owner_type=? AND owner_id=? AND status IN"
                " ('prepared','dispatching','unknown') ORDER BY created_at",
                (account_id, owner_type, owner_id),
            ).fetchall()
        return [_record_from_row(row) for row in rows]

    def active_edit(self, account_id: str, session_id: str) -> DispatchRecord | None:
        """活动编辑：仅 dispatching/unknown 的 edit_resend（设计 §7.1）。"""
        with tx_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT "
                + _DISPATCH_COLUMNS
                + " FROM business_chat_dispatch WHERE account_id=? AND"
                " owner_type='session' AND owner_id=? AND operation='edit_resend'"
                " AND status IN ('dispatching','unknown') ORDER BY created_at",
                (account_id, session_id),
            ).fetchone()
        return _record_from_row(row) if row is not None else None

    # —— 状态迁移 ——

    def mark_dispatching(self, client_message_id: str) -> DispatchRecord:
        """prepared→dispatching；官方外呼前落位，崩溃后交 reconcile。"""
        return self._transition(client_message_id, "dispatching", ("prepared",))

    def mark_accepted(
        self,
        client_message_id: str,
        *,
        queue_item_id: str | None = None,
    ) -> DispatchRecord:
        """dispatching/unknown→accepted（reconcile 确认同走此路）。"""
        return self._transition(
            client_message_id,
            "accepted",
            ("dispatching", "unknown"),
            extra={"queue_item_id": queue_item_id},
        )

    def mark_unknown(
        self, client_message_id: str, *, error_code: str | None = None
    ) -> DispatchRecord:
        """dispatching→unknown（官方响应丢失）；unknown 只显式 reconcile。"""
        return self._transition(
            client_message_id, "unknown", ("dispatching",), extra={"error_code": error_code})

    def mark_failed(self, client_message_id: str, error_code: str) -> DispatchRecord:
        """孤儿受理读取路径：accepted→failed（§8.17.7 三条件同时满足）。"""
        return self._transition(
            client_message_id, "failed", ("accepted",), extra={"error_code": error_code})

    def persist_session(
        self,
        client_message_id: str,
        session_id: str,
        *,
        agent_id: str | None = None,
        bind_status: int | None = None,
    ) -> DispatchRecord:
        """官方 session 创建后立即持久化 session/agent（崩溃可按行恢复）。"""
        with tx_db(self._db_path) as conn:
            cursor = conn.execute(
                "UPDATE business_chat_dispatch SET session_id=?, agent_id=?,"
                " bind_status=?, updated_at=? WHERE client_message_id=?",
                (session_id, agent_id, bind_status, _utc_now(), client_message_id),
            )
            if cursor.rowcount == 0:
                raise DispatchStateError(f"dispatch 不存在：{client_message_id}")
            return self._read(conn, client_message_id)  # type: ignore[return-value]

    def migrate_owner(self, client_message_id: str) -> DispatchRecord:
        """绑定成功后同事务迁移 dispatch 与 draft 附件 owner 到 session（设计 §8.1）。

        迁移范围＝本 dispatch 载荷里的附件 ID ＋ 该草稿 owner 名下的附件行：
        载荷 ID 为准（注入模型的附件行 ID 必须落在被迁移的登记行上），
        草稿名下为兜底（载荷外的同草稿附件一并随绑定归档）。
        """
        with tx_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT account_id, owner_type, owner_id, session_id, payload_json"
                " FROM business_chat_dispatch WHERE client_message_id=?",
                (client_message_id,),
            ).fetchone()
            if row is None:
                raise DispatchStateError(f"dispatch 不存在：{client_message_id}")
            account_id, owner_type, owner_id, session_id = (
                str(row[0]), str(row[1]), str(row[2]), row[3],
            )
            payload_json = str(row[4])
            if owner_type == "session":
                return self._read(conn, client_message_id)  # type: ignore[return-value]
            if session_id is None:
                raise DispatchStateError("dispatch 缺少 session_id，无法迁移 owner")
            target = str(session_id)
            conn.execute(
                "UPDATE business_chat_dispatch SET owner_type='session',"
                " owner_id=?, updated_at=? WHERE client_message_id=?",
                (target, _utc_now(), client_message_id),
            )
            conn.execute(
                "UPDATE business_chat_attachment SET owner_type='session',"
                " owner_id=? WHERE account_id=? AND owner_type='draft'"
                " AND owner_id=?",
                (target, account_id, owner_id),
            )
            for attachment_id in payload_attachment_ids(payload_json):
                conn.execute(
                    "UPDATE business_chat_attachment SET owner_type='session',"
                    " owner_id=? WHERE account_id=? AND owner_type='draft'"
                    " AND attachment_id=?",
                    (target, account_id, attachment_id),
                )
            return self._read(conn, client_message_id)  # type: ignore[return-value]

    # —— 内部设施 ——

    def _transition(
        self,
        client_message_id: str,
        target_status: str,
        sources: tuple[str, ...],
        extra: dict[str, str | None] | None = None,
    ) -> DispatchRecord:
        """条件状态迁移：仅 sources 内的状态可迁到 target_status。

        extra 只落非 None 字段（None 表示「不改动」而非「清空」）。
        """
        assignments = {
            key: value for key, value in (extra or {}).items() if value is not None
        }
        assignments["status"] = target_status
        assignments["updated_at"] = _utc_now()
        set_clause = ", ".join(f"{column}=?" for column in assignments)
        placeholders = ", ".join("?" for _ in sources)
        with tx_db(self._db_path) as conn:
            cursor = conn.execute(
                "UPDATE business_chat_dispatch SET "
                + set_clause
                + " WHERE client_message_id=? AND status IN (" + placeholders + ")",
                (*assignments.values(), client_message_id, *sources),
            )
            if cursor.rowcount == 0:
                current = self._read(conn, client_message_id)
                if current is None:
                    raise DispatchStateError(f"dispatch 不存在：{client_message_id}")
                if current.status == target_status:
                    return current  # 幂等：已处目标状态
                raise DispatchStateError(
                    f"dispatch {client_message_id} 不允许 {current.status}"
                    f"→{target_status}"
                )
            return self._read(conn, client_message_id)  # type: ignore[return-value]
