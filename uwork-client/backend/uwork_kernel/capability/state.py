"""能力启停本机真源（§3.11.1；2026-12-08 用户裁定：客户端本地、每设备独立）。

语义（唯一真源，不引入第二启停表/清单）：
- 无行＝未初始化＝已安装即启用；
- 安装成功/首次发现幂等插入 ``enabled=1``（仅当无行，不覆盖既有行）；
- 显式停用写 ``enabled=0`` 并持久化（``source='user'``）；
- 重复安装、升级、重启、换账号、初始化重放、卸载均不改/不删已有行；
- 写入一律单事务（不做「读全集合→改→写全集合」）。
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

from uwork_kernel.platform.db import connect_db, tx_db

INSTALL_DEFAULT = "install_default"
DISCOVERY_DEFAULT = "discovery_default"
USER = "user"


class CapabilityStateStore:
    """账号库 ``business_capability_state`` 读写（单写者：能力域账号级变更锁内）。"""

    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path

    # —— 读 ——

    def rows(self) -> dict[str, bool]:
        """全部已初始化状态（capability_id → enabled）。"""
        with connect_db(self._db_path) as conn:
            return {
                str(cid): bool(int(enabled))
                for cid, enabled in conn.execute(
                    "SELECT capability_id, enabled FROM business_capability_state")
            }

    def is_enabled(self, capability_id: str) -> bool:
        """无行＝未初始化＝启用；显式停用行返回 False。"""
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT enabled FROM business_capability_state WHERE capability_id=?",
                (capability_id,)).fetchone()
        return True if row is None else bool(int(row[0]))

    def disabled_ids(self) -> set[str]:
        """显式停用集合（候选隐藏与新轮过滤的唯一依据）。"""
        with connect_db(self._db_path) as conn:
            return {
                str(cid) for (cid,) in conn.execute(
                    "SELECT capability_id FROM business_capability_state WHERE enabled=0")
            }

    def explicitly_enabled_ids(self) -> set[str]:
        """用户显式启用的能力（source='user' 且 enabled=1；孤儿判定用）。"""
        with connect_db(self._db_path) as conn:
            return {
                str(cid) for (cid,) in conn.execute(
                    "SELECT capability_id FROM business_capability_state"
                    " WHERE enabled=1 AND source='user'")
            }

    # —— 写（单事务） ——

    def initialize(self, capability_id: str, source: str = INSTALL_DEFAULT) -> bool:
        """幂等初始化：仅当无行时插入 enabled=1；已有行（含停用）一律不动。

        返回是否实际插入（True＝本次初始化写入）。
        """
        with tx_db(self._db_path) as conn:
            cursor = conn.execute(
                "INSERT OR IGNORE INTO business_capability_state"
                " (capability_id, enabled, source, updated_at) VALUES (?, 1, ?, ?)",
                (capability_id, source, _utc_now()))
        return cursor.rowcount > 0

    def initialize_many(self, capability_ids: list[str], source: str = DISCOVERY_DEFAULT) -> int:
        """首次发现批量幂等初始化（单事务）；返回实际插入行数。"""
        now = _utc_now()
        inserted = 0
        with tx_db(self._db_path) as conn:
            for capability_id in capability_ids:
                cursor = conn.execute(
                    "INSERT OR IGNORE INTO business_capability_state"
                    " (capability_id, enabled, source, updated_at) VALUES (?, 1, ?, ?)",
                    (capability_id, source, now))
                inserted += cursor.rowcount
        return inserted

    def set_enabled(self, capability_id: str, enabled: bool) -> None:
        """显式启停（source=user）；单事务 upsert，不读改写全集合。"""
        with tx_db(self._db_path) as conn:
            conn.execute(
                "INSERT INTO business_capability_state"
                " (capability_id, enabled, source, updated_at) VALUES (?, ?, ?, ?)"
                " ON CONFLICT(capability_id) DO UPDATE SET"
                " enabled=excluded.enabled, source=excluded.source,"
                " updated_at=excluded.updated_at",
                (capability_id, 1 if enabled else 0, USER, _utc_now()))


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()
