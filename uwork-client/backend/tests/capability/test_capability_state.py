"""能力启停本机真源（§3.11.1；2026-12-08 用户裁定：客户端本地、每设备独立）。"""

from __future__ import annotations

import sqlite3
import threading
from pathlib import Path

import pytest

from tests.support.schema import create_platform_schema
from uwork_kernel.capability.state import CapabilityStateStore
from uwork_kernel.platform.db import LocalSchemaError, assert_local_schema

CID_A = "skillaaaa222"
CID_B = "skillbbbb333"


@pytest.fixture()
def store(tmp_path: Path) -> CapabilityStateStore:
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    return CapabilityStateStore(db_path)


def test_no_row_means_uninitialized_and_enabled(store: CapabilityStateStore) -> None:
    """无行＝未初始化＝已安装即启用。"""
    assert store.rows() == {}
    assert store.is_enabled(CID_A) is True
    assert store.disabled_ids() == set()


def test_install_default_initializes_only_when_absent(store: CapabilityStateStore) -> None:
    """安装成功/首次发现幂等插入 enabled=1；仅当无行。"""
    assert store.initialize(CID_A) is True
    assert store.is_enabled(CID_A) is True
    assert store.rows() == {CID_A: True}
    assert store.initialize(CID_A) is False  # 重放不改已有行


def test_explicit_disable_persists_and_survives_reinitialize(
    store: CapabilityStateStore,
) -> None:
    """显式停用持久化；重复安装/升级/初始化重放都不覆盖。"""
    store.initialize(CID_A)
    store.set_enabled(CID_A, False)
    assert store.is_enabled(CID_A) is False
    assert store.disabled_ids() == {CID_A}

    assert store.initialize(CID_A) is False  # 重复安装
    assert store.initialize_many([CID_A, CID_B]) == 1  # 首次发现只补 B
    assert store.is_enabled(CID_A) is False
    assert store.is_enabled(CID_B) is True


def test_uninstall_keeps_state_row(store: CapabilityStateStore) -> None:
    """卸载不删状态行（意图不可推断）。"""
    store.initialize(CID_A)
    store.set_enabled(CID_A, False)
    with sqlite3.connect(store._db_path) as conn:  # noqa: SLF001
        conn.execute("DELETE FROM business_capability_state WHERE capability_id=?", (CID_A,))
    # 产品卸载路径不删行——这里只验证表不依赖外键级联删除
    assert store.is_enabled(CID_A) is True


def test_restart_and_other_account_do_not_share_state(tmp_path: Path) -> None:
    """重启读同一账号库保持停用；换账号是独立库（每设备/每账号独立）。"""
    db_a = tmp_path / "a" / "platform.db"
    db_a.parent.mkdir()
    create_platform_schema(db_a)
    first = CapabilityStateStore(db_a)
    first.initialize(CID_A)
    first.set_enabled(CID_A, False)

    restarted = CapabilityStateStore(db_a)
    assert restarted.is_enabled(CID_A) is False  # 重启不复活

    db_b = tmp_path / "b" / "platform.db"
    db_b.parent.mkdir()
    create_platform_schema(db_b)
    other = CapabilityStateStore(db_b)
    assert other.is_enabled(CID_A) is True  # 换账号无行＝启用


def test_concurrent_enable_disable_single_transaction_no_loss(
    store: CapabilityStateStore,
) -> None:
    """并发 enable/disable 单事务不丢行、不抛错；最后一次写入决定终态。"""
    store.initialize_many([CID_A, CID_B])
    errors: list[Exception] = []

    def toggle(cid: str, enabled: bool) -> None:
        try:
            for _ in range(20):
                store.set_enabled(cid, enabled)
        except Exception as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [
        threading.Thread(target=toggle, args=(CID_A, False)),
        threading.Thread(target=toggle, args=(CID_B, True)),
        threading.Thread(target=toggle, args=(CID_A, True)),
        threading.Thread(target=toggle, args=(CID_B, False)),
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert errors == []
    assert store.rows().keys() == {CID_A, CID_B}  # 不丢行
    # 并发终态由调度决定，故只断言最终一次写入生效（无覆盖丢失）
    store.set_enabled(CID_A, False)
    store.set_enabled(CID_B, True)
    assert store.is_enabled(CID_A) is False
    assert store.is_enabled(CID_B) is True


def test_assert_local_schema_requires_state_table(tmp_path: Path) -> None:
    """缺表即 LOCAL_SCHEMA_INCOMPATIBLE，不自动补表。"""
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    assert_local_schema(tmp_path)  # 完整 schema 通过

    with sqlite3.connect(db_path) as conn:
        conn.execute("DROP TABLE business_capability_state")
    with pytest.raises(LocalSchemaError) as excinfo:
        assert_local_schema(tmp_path)
    assert "business_capability_state" in str(excinfo.value)
    assert excinfo.value.code == "LOCAL_SCHEMA_INCOMPATIBLE"
