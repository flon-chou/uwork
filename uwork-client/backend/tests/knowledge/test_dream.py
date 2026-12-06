"""记忆页与 dream 双形态判据（T-a06；US-CLI-21；§8.7 R-D/P-10d）。

- 手动触发一次（memory 页「立即整理」→ auto_dream job）；idle 形态＝
  ``dream_cron`` 每日窗口（默认 23 时段）判定＋每日一次；
- 零余额不启动整理（US-CLI-43④；T-d06 联测断言位＝``balance_ok`` 入参）；
- 记忆条目 list/delete：digest/daily 卡片可读可删；**删除后索引重建先于
  成功返回**（reindex 后已删关键词即检零命中）；
- 界面/接口不暴露记忆库物理路径（内核投影断言；组件测试另证）。
"""

from __future__ import annotations

from datetime import datetime
from pathlib import Path

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from uwork_kernel.api.memories import build_dream_router
from uwork_kernel.knowledge.dream import DreamService
from uwork_kernel.knowledge.memory import MemoryRegistry
from uwork_kernel.space.manager import SpaceWorkspaceManager

ACCOUNT = "qz4m2xk7ab3c"


class RecordingRunner:
    """可注入 job 执行器（记录调用；dream 管线依赖模型链，真实执行留接线后）。"""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []

    async def __call__(self, app: object, name: str, **kwargs: object) -> None:
        self.calls.append((name, dict(kwargs)))


async def test_manual_dream_triggers_auto_dream_job(tmp_path: Path) -> None:
    """手动触发：执行 auto_dream job（P-10d：manual→显式 job）。"""
    runner = RecordingRunner()
    service = DreamService(MemoryRegistry(tmp_path), job_runner=runner)
    run = await service.trigger("spaaaaaaaaaa01", "manual")
    assert run.ran is True
    assert run.source == "manual"
    assert [call[0] for call in runner.calls] == ["auto_dream"]
    # 手动形态不受每日一次限制（再触发仍执行）
    again = await service.trigger("spaaaaaaaaaa01", "manual")
    assert again.ran is True
    assert len(runner.calls) == 2


async def test_idle_dream_daily_window_and_once_per_day(tmp_path: Path) -> None:
    """idle 形态：23 时窗口判定＋每日一次（dream_cron 默认窗口）。"""
    runner = RecordingRunner()
    service = DreamService(MemoryRegistry(tmp_path), job_runner=runner)
    early = datetime(2026, 11, 23, 22, 0)
    refused = await service.trigger("spaaaaaaaaaa01", "idle", now=early)
    assert refused.ran is False
    assert "窗口" in refused.reason
    assert runner.calls == []

    in_window = datetime(2026, 11, 23, 23, 30)
    first = await service.trigger("spaaaaaaaaaa01", "idle", now=in_window)
    assert first.ran is True
    second = await service.trigger(
        "spaaaaaaaaaa01", "idle", now=datetime(2026, 11, 23, 23, 59)
    )
    assert second.ran is False  # 每日窗口一次
    assert "一次" in second.reason
    next_day = await service.trigger(
        "spaaaaaaaaaa01", "idle", now=datetime(2026, 11, 24, 23, 5)
    )
    assert next_day.ran is True  # 次日窗口恢复
    assert len(runner.calls) == 2


async def test_zero_balance_and_archived_space_do_not_start(tmp_path: Path) -> None:
    """零余额不启动整理（US-CLI-43④；T-d06 联测断言位）；归档空间门禁。"""
    runner = RecordingRunner()
    service = DreamService(MemoryRegistry(tmp_path), job_runner=runner)
    broke = await service.trigger("spaaaaaaaaaa01", "manual", balance_ok=False)
    assert broke.ran is False
    assert "零余额" in broke.reason
    archived = await service.trigger(
        "spaaaaaaaaaa01", "manual", space_status="archived"
    )
    assert archived.ran is False
    assert runner.calls == []


async def test_list_and_delete_rebuild_index_before_return(tmp_path: Path) -> None:
    """记忆条目 list/delete：可读可删；删除后索引重建先于成功返回（即时零命中）。"""
    registry = MemoryRegistry(tmp_path)
    service = DreamService(registry)
    space = "spaaaaaaaaaa01"
    middleware = registry.acquire(space)
    assert middleware is not None
    daily = tmp_path / "memory" / space / ".reme" / "daily"
    digest = tmp_path / "memory" / space / ".reme" / "digest"
    daily.mkdir(parents=True, exist_ok=True)
    digest.mkdir(parents=True, exist_ok=True)
    (daily / "2026-11-23.md").write_text(
        "# 日常记忆\n\n- 张三偏好简洁文风\n", encoding="utf-8"
    )
    (digest / "node-001.md").write_text(
        "# 整理产物\n\n- 项目口径：政务文档优先\n", encoding="utf-8"
    )

    entries = await service.list_memories(space)
    assert [entry.id for entry in entries] == ["node-001", "2026-11-23"]
    kinds = {entry.id: entry.kind for entry in entries}
    assert kinds["node-001"] == "digest"
    assert kinds["2026-11-23"] == "daily"
    by_id = {entry.id: entry for entry in entries}
    assert "政务文档优先" in by_id["node-001"].content
    # 投影不暴露记忆库物理路径（US-CLI-21；.reme/绝对路径零出现）
    dumped = repr(entries)
    assert ".reme" not in dumped and str(tmp_path) not in dumped

    # 删除 → 索引重建先于返回：已删关键词即时零命中，未删项仍可命中
    await service.delete_memory(space, "2026-11-23")
    (tool,) = await middleware.list_tools()
    result = await tool(query="张三偏好", limit=5)
    text = "".join(b.text for b in result.content if hasattr(b, "text"))
    assert "no relevant memories" in text
    result_kept = await tool(query="政务文档优先", limit=5)
    text_kept = "".join(
        b.text for b in result_kept.content if hasattr(b, "text")
    )
    assert "政务文档优先" in text_kept

    with pytest.raises(LookupError):
        await service.delete_memory(space, "2026-11-23")  # 已删→404 语义
    await registry.aclose()


async def test_dream_http_endpoints(tmp_path: Path) -> None:
    """§8.13 端点：GET/DELETE memories、POST dream（票据面由壳层统一）。"""
    from uwork_kernel.api.device import build_device_router
    from uwork_kernel.platform.db import init_databases

    data_root = tmp_path / "data-root"
    import os

    old = os.environ.get("UWORK_DATA_ROOT")
    os.environ["UWORK_DATA_ROOT"] = str(data_root)
    try:
        account_dir = data_root / "accounts" / ACCOUNT
        init_databases(account_dir)
        manager = SpaceWorkspaceManager(account_dir)
        runner = RecordingRunner()
        service = DreamService(MemoryRegistry(account_dir), job_runner=runner)
        app = FastAPI()
        app.include_router(build_device_router())
        app.include_router(build_dream_router(service, manager))
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as c:
            dev = await c.post(
                "/v1/device/identity",
                json={
                    "account_id": ACCOUNT,
                    "device_id": "dreamdev00001",
                    "public_key_fingerprint": "ab" * 32,
                },
            )
            assert dev.status_code == 200, dev.text
            space = manager.create_space("记忆空间")
            daily = account_dir / "memory" / space.id / ".reme" / "daily"
            daily.mkdir(parents=True, exist_ok=True)
            (daily / "2026-11-23.md").write_text("# 卡\n\n- 要点一\n", encoding="utf-8")

            listed = await c.get(f"/v1/spaces/{space.id}/memories")
            assert listed.status_code == 200, listed.text
            rows = listed.json()["memories"]
            assert [row["id"] for row in rows] == ["2026-11-23"]
            assert ".reme" not in listed.text  # 路径不暴露（HTTP 面）

            dreamed = await c.post(f"/v1/spaces/{space.id}/dream", json={})
            assert dreamed.status_code == 200, dreamed.text
            assert dreamed.json()["ran"] is True
            assert dreamed.json()["source"] == "manual"
            assert [call[0] for call in runner.calls] == ["auto_dream"]

            deleted = await c.delete(f"/v1/spaces/{space.id}/memories/2026-11-23")
            assert deleted.status_code == 200, deleted.text
            missing = await c.delete(f"/v1/spaces/{space.id}/memories/2026-11-23")
            assert missing.status_code == 404, missing.text
            nosuch_space = await c.get("/v1/spaces/nosuchspace00/memories")
            assert nosuch_space.status_code == 404, nosuch_space.text
    finally:
        if old is None:
            del os.environ["UWORK_DATA_ROOT"]
        else:
            os.environ["UWORK_DATA_ROOT"] = old
