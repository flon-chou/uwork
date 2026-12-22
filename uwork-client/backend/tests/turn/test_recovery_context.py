"""恢复扫描直接 executor 调用复制 contextvars（§12.3.4）。"""

from __future__ import annotations

from contextvars import ContextVar
from pathlib import Path
from typing import Any

import pytest

from tests.support.schema import create_platform_schema
from uwork_kernel.turn import recovery
from uwork_kernel.turn.contract import BatchState
from uwork_kernel.turn.recovery import RoundRecoveryService
from uwork_kernel.turn.store import PendingReplyStore

_PROBE: ContextVar[str | None] = ContextVar("probe", default=None)
_OBSERVED: list[str | None] = []


def _capture_foreign_owner(record: Any) -> bool:
    _OBSERVED.append(_PROBE.get())
    _PROBE.set("worker-mutated")
    return True


class _UnusedOfficial:
    async def snapshot(self, reply_id: str, session_id: str) -> Any:
        raise AssertionError("foreign owner 为真时应短路")


class _UnusedCloud:
    async def get_round(self, reply_id: str) -> dict[str, Any] | None:
        return None


class _UnusedClose:
    async def mark_terminal(self, **kwargs: Any) -> dict[str, Any]:
        return kwargs


async def test_recover_one_executor_sees_contextvars(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    store = PendingReplyStore(db)
    store.upsert_started(
        reply_id="r-1",
        session_id="s-1",
        space_id="sp-1",
        model_id="m-1",
        billable=False,
        batch_state=BatchState.NO,
        admission_status="accepted",
    )
    monkeypatch.setattr(recovery, "_foreign_live_owner", _capture_foreign_owner)
    _OBSERVED.clear()
    service = RoundRecoveryService(
        store=store,
        db_path=db,
        official=_UnusedOfficial(),
        cloud=_UnusedCloud(),
        close=_UnusedClose(),
    )
    token = _PROBE.set("tra2bcdefghj")
    try:
        await service.recover_once()
        assert _PROBE.get() == "tra2bcdefghj"
    finally:
        _PROBE.reset(token)
    assert _OBSERVED == ["tra2bcdefghj"]
