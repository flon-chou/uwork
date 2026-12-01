"""端侧审计哈希链写入器（聊天窗口重设计 Task 2；软件设计 §2.7.2 business_audit_outbox）。

单进程写入器约定：
- ``chain_index`` 是全库全局唯一递增轴，不是按账号/实例的轴——进程内用
  模块级全局 ``threading.Lock`` 串行追加，grant/edit/delete 等审计共用本
  写入器，不各写一套；内核按单进程部署，不新增跨进程审计协调机制。
- 调用方必须已处于同一 SQLite 写事务（``BEGIN IMMEDIATE`` 之后再调用，
  ``append`` 不自行 commit/rollback），保证「读链尾→插入」与业务写同生共死。
- entry_hash 字节协议与 tests/test_audit_payload.py 的 golden 向量同源：
  ``SHA-256(hex_decode(prev_hash) || uint64_be(chain_index) || UTF8(payload_json))``。
- payload 仅元数据（ID、结果、哈希），不含会话正文/提示词/文件正文
  （REQ-QUALITY-04）。
"""

from __future__ import annotations

import hashlib
import json
import secrets
import sqlite3
import threading
from datetime import UTC, datetime

# 进程内全局串行锁：chain_index 全局唯一轴，不能只按账号或按实例加锁。
_AUDIT_CHAIN_LOCK = threading.Lock()
_GENESIS_PREV_HASH = "0" * 64
# SQLite 锁冲突重试上界（进程内写锁由调用方持有，理论上不冲突；防御时钟错排）。
_MAX_ATTEMPTS = 3


class AuditWriter:
    """向 ``business_audit_outbox`` 追加一条哈希链审计记录。

    前置条件：``conn`` 处于调用方开启的写事务内；本方法只追加不提交。
    """

    def append(
        self,
        conn: sqlite3.Connection,
        event_type: str,
        payload: dict[str, object],
    ) -> None:
        payload_json = json.dumps(
            payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False
        )
        created_at = datetime.now(UTC).isoformat()
        for attempt in range(1, _MAX_ATTEMPTS + 1):
            try:
                with _AUDIT_CHAIN_LOCK:
                    row = conn.execute(
                        "SELECT chain_index, entry_hash FROM business_audit_outbox"
                        " ORDER BY chain_index DESC LIMIT 1"
                    ).fetchone()
                    chain_index = int(row[0]) + 1 if row is not None else 1
                    prev_hash = str(row[1]) if row is not None else _GENESIS_PREV_HASH
                    entry_hash = _entry_hash(prev_hash, chain_index, payload_json)
                    conn.execute(
                        "INSERT INTO business_audit_outbox ("
                        " id, chain_index, event_type, payload_json, prev_hash,"
                        " entry_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                        (
                            secrets.token_hex(12),
                            chain_index,
                            event_type,
                            payload_json,
                            prev_hash,
                            entry_hash,
                            created_at,
                        ),
                    )
                return
            except sqlite3.OperationalError:
                # 锁冲突重试；链锁保证串行，这里只兜底短暂的系统级 busy。
                if attempt == _MAX_ATTEMPTS:
                    raise


def _entry_hash(prev_hash: str, chain_index: int, payload_json: str) -> str:
    """SHA-256(hex_decode(prev_hash) || uint64_be(chain_index) || UTF8(payload_json))。"""
    head = bytes.fromhex(prev_hash) + chain_index.to_bytes(8, "big")
    return hashlib.sha256(head + payload_json.encode("utf-8")).hexdigest()
