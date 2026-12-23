"""记忆页与 dream 双形态判据（T-a06；US-CLI-21；§8.7/§8.19.1）。

- 手动触发一次（memory 页「立即整理」→ auto_dream job）；idle 形态＝
  ``dream_cron`` 每日窗口（默认 23 时段）判定＋每日一次；
- 零余额不启动整理（US-CLI-43④）；归档空间不整理；
- 记忆条目 list/delete：digest/daily 卡片可读可删；**删除后索引重建先于
  成功返回**；投影不暴露记忆库物理路径；
- 整理/重建经注册表独占与官方公开应用入口 ``run_job`` 驱动（不读官方
  中间件私有属性）。
"""

from __future__ import annotations

import types
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from tests.support.memory_models import stub_models_factory
from uwork_kernel.api.memories import build_dream_router
from uwork_kernel.knowledge.dream import DreamService
from uwork_kernel.knowledge.memory import MemoryRegistry
from uwork_kernel.model.config import MEMORY_MODEL_REQUIRED, ModelConfigUnavailable
from uwork_kernel.platform.reme_app import build_reme_app_config
from uwork_kernel.space.manager import SpaceWorkspaceManager

ACCOUNT = "qz4m2xk7ab3c"


class FakeApp:
    """官方 ReMe 应用替身：记录 run_job 调用与调用时刻的模型归属槽位。"""

    def __init__(
        self, calls: list[tuple[str, dict[str, Any]]], models: Any
    ) -> None:
        self._calls = calls
        self._models = models
        self.closed = False
        self.reply_hints: list[tuple[str, str, str]] = []

    async def run_job(self, name: str, **kwargs: Any) -> Any:
        self._calls.append((name, dict(kwargs)))
        self.reply_hints.append((
            name,
            str(getattr(self._models.chat_model, "reply_hint", "")),
            str(getattr(self._models.embedding_model, "reply_hint", "")),
        ))
        return types.SimpleNamespace(success=True, answer="ok")

    async def close(self) -> None:
        self.closed = True


class RecordingAppFactory:
    """可注入应用工厂（记录 job 调用；真实 ReMe 应用由默认工厂构造）。"""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.apps: list[FakeApp] = []

    async def __call__(self, root: Path, models: Any) -> FakeApp:
        app = FakeApp(self.calls, models)
        self.apps.append(app)
        return app


class FakeAuxRound:
    """辅助轮替身：记录 (space_id, model_id) 与进出次数，产出固定合成轮标识。"""

    reply_id = "aux_aaaaaaaaaaaa"

    def __init__(self) -> None:
        self.opened: list[tuple[str, str]] = []
        self.entered = 0
        self.exited = 0
        self.error: Exception | None = None

    @asynccontextmanager
    async def open(self, *, space_id: str, model_id: str) -> Any:
        self.opened.append((space_id, model_id))
        if self.error is not None:
            raise self.error
        self.entered += 1
        try:
            yield self.reply_id
        finally:
            self.exited += 1


def _registry(account_dir: Path) -> MemoryRegistry:
    return MemoryRegistry(account_dir, models_factory=stub_models_factory)


async def test_manual_dream_triggers_auto_dream_job(tmp_path: Path) -> None:
    """手动触发：经注册表独占与公开 run_job 执行 auto_dream。"""
    factory = RecordingAppFactory()
    aux = FakeAuxRound()
    service = DreamService(_registry(tmp_path), aux_round=aux, app_factory=factory)
    run = await service.trigger("spaaaaaaaaaa01", "manual")
    assert run.ran is True
    assert run.source == "manual"
    assert [call[0] for call in factory.calls] == ["auto_dream"]
    assert factory.apps and all(app.closed for app in factory.apps)
    # 辅助轮：空间真实标识＋记忆模型标识；逐调用种入该辅助轮归属头
    assert aux.opened == [("spaaaaaaaaaa01", "stub-memory-chat")]
    assert factory.apps[0].reply_hints == [
        ("auto_dream", FakeAuxRound.reply_id, FakeAuxRound.reply_id)
    ]
    assert aux.entered == 1 and aux.exited == 1
    # 手动形态不受每日一次限制（再触发仍执行）
    again = await service.trigger("spaaaaaaaaaa01", "manual")
    assert again.ran is True
    assert len(factory.calls) == 2
    assert len(aux.opened) == 2


async def test_idle_dream_daily_window_and_once_per_day(tmp_path: Path) -> None:
    """idle 形态：23 时窗口判定＋每日一次（dream_cron 默认窗口）。"""
    factory = RecordingAppFactory()
    aux = FakeAuxRound()
    service = DreamService(_registry(tmp_path), aux_round=aux, app_factory=factory)
    early = datetime(2026, 11, 23, 22, 0)
    refused = await service.trigger("spaaaaaaaaaa01", "idle", now=early)
    assert refused.ran is False
    assert "窗口" in refused.reason
    assert factory.calls == []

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
    assert len(factory.calls) == 2


async def test_zero_balance_and_archived_space_do_not_start(tmp_path: Path) -> None:
    """零余额不启动整理（US-CLI-43④）；归档空间门禁。"""
    factory = RecordingAppFactory()
    aux = FakeAuxRound()
    service = DreamService(_registry(tmp_path), aux_round=aux, app_factory=factory)
    broke = await service.trigger("spaaaaaaaaaa01", "manual", balance_ok=False)
    assert broke.ran is False
    assert "零余额" in broke.reason
    archived = await service.trigger(
        "spaaaaaaaaaa01", "manual", space_status="archived"
    )
    assert archived.ran is False
    assert factory.calls == []


async def test_list_and_delete_rebuild_index_before_return(tmp_path: Path) -> None:
    """记忆条目 list/delete：可读可删；删除后索引重建先于成功返回（即时零命中）。"""
    registry = _registry(tmp_path)
    aux = FakeAuxRound()
    service = DreamService(registry, aux_round=aux)
    space = "spaaaaaaaaaa01"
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
    assert aux.opened[-1] == (space, "stub-memory-embedding")
    middleware = await registry.acquire(space)
    assert middleware is not None
    (tool,) = await middleware.list_tools()
    result = await tool(query="张三偏好", limit=5)
    text = "".join(b.text for b in result.content if hasattr(b, "text"))
    assert "张三偏好" not in text  # 已删条目不可检索（索引重建先于返回）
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
        factory = RecordingAppFactory()
        aux = FakeAuxRound()
        service = DreamService(
            _registry(account_dir), aux_round=aux, app_factory=factory
        )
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
            assert [call[0] for call in factory.calls] == ["auto_dream"]

            deleted = await c.delete(f"/v1/spaces/{space.id}/memories/2026-11-23")
            assert deleted.status_code == 200, deleted.text
            assert [call[0] for call in factory.calls] == ["auto_dream", "reindex"]
            missing = await c.delete(f"/v1/spaces/{space.id}/memories/2026-11-23")
            assert missing.status_code == 404, missing.text
            nosuch_space = await c.get("/v1/spaces/nosuchspace00/memories")
            assert nosuch_space.status_code == 404, nosuch_space.text
    finally:
        if old is None:
            del os.environ["UWORK_DATA_ROOT"]
        else:
            os.environ["UWORK_DATA_ROOT"] = old



async def test_active_dream_operations_fail_explicitly_without_models(
    tmp_path: Path,
) -> None:
    """主动操作不降级：模型不可用时记忆整理/重建索引显式失败（错误码不变）。"""

    async def unavailable_models() -> Any:
        raise ModelConfigUnavailable(MEMORY_MODEL_REQUIRED, "账号级记忆模型未配置")

    space = "spaaaaaaaaaa01"
    registry = MemoryRegistry(tmp_path, models_factory=unavailable_models)
    service = DreamService(
        registry, aux_round=FakeAuxRound(), app_factory=RecordingAppFactory()
    )
    with pytest.raises(ModelConfigUnavailable) as exc:
        await service.trigger(space, "manual")
    assert exc.value.code == MEMORY_MODEL_REQUIRED

    daily = tmp_path / "memory" / space / ".reme" / "daily"
    daily.mkdir(parents=True, exist_ok=True)
    (daily / "2026-11-23.md").write_text("# 卡\n\n- 要点\n", encoding="utf-8")
    with pytest.raises(ModelConfigUnavailable) as reindex_exc:
        await service.delete_memory(space, "2026-11-23")
    assert reindex_exc.value.code == MEMORY_MODEL_REQUIRED


async def test_dream_http_endpoint_explicit_error_when_models_unavailable(
    tmp_path: Path,
) -> None:
    """POST /v1/spaces/{id}/dream：模型不可用时显式映射 HTTP（code 不变）。"""
    import os

    from uwork_kernel.platform.db import init_databases

    data_root = tmp_path / "data-root"
    old = os.environ.get("UWORK_DATA_ROOT")
    os.environ["UWORK_DATA_ROOT"] = str(data_root)
    try:
        account_dir = data_root / "accounts" / ACCOUNT
        init_databases(account_dir)
        manager = SpaceWorkspaceManager(account_dir)
        space = manager.create_space("缺模型空间")

        async def unavailable_models() -> Any:
            raise ModelConfigUnavailable(MEMORY_MODEL_REQUIRED, "账号级记忆模型未配置")

        registry = MemoryRegistry(account_dir, models_factory=unavailable_models)
        service = DreamService(
            registry, aux_round=FakeAuxRound(), app_factory=RecordingAppFactory()
        )
        app = FastAPI()
        app.include_router(build_dream_router(service, manager))
        daily = account_dir / "memory" / space.id / ".reme" / "daily"
        daily.mkdir(parents=True, exist_ok=True)
        (daily / "2026-11-23.md").write_text("# 卡\n\n- 要点\n", encoding="utf-8")
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as c:
            response = await c.post(f"/v1/spaces/{space.id}/dream", json={})
            assert response.status_code == 409
            assert response.json()["detail"]["code"] == MEMORY_MODEL_REQUIRED
            deleted = await c.delete(f"/v1/spaces/{space.id}/memories/2026-11-23")
            assert deleted.status_code == 409
            assert deleted.json()["detail"]["code"] == MEMORY_MODEL_REQUIRED
    finally:
        if old is None:
            del os.environ["UWORK_DATA_ROOT"]
        else:
            os.environ["UWORK_DATA_ROOT"] = old


def test_reme_app_config_keeps_memory_lifecycle_jobs() -> None:
    """公开应用配置与官方 memory-reme 嵌入应用同口径（整理/重建/索引循环齐备）。"""
    config = build_reme_app_config(workspace_dir="/tmp/reme", embedding_dimensions=64)
    assert {"auto_dream", "reindex", "search", "index_update_loop"} <= set(config["jobs"])
    assert config["components"]["as_embedding"]["default"]["dimensions"] == 64
    assert config["components"]["file_store"]["default"]["embedding_store"] == "default"
