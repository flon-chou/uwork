"""记忆页与 dream 手动整理＋条目 CRUD 判据（US-CLI-21；§8.7/§8.19.1）。

- 仅手动整理：``source=manual`` 触发官方 ``auto_dream`` job；idle/其他来源拒绝；
- 零余额不启动整理（US-CLI-43④）；归档空间不整理；
- 条目列表/详情/新建/编辑/删除：文件为源真相；索引重建在返回前尝试完成，
  失败不回滚文件操作、响应标注 ``indexUpdated=false`` 与 ``indexError``；
- daily 笔记编辑/删除先删派生天索引，再经官方 ``daily_reindex`` → ``reindex``；
- 记忆作用域：``default`` 或 kind=default 空间 id 解析到默认对话共享域（无 422）；
- 投影不暴露记忆库物理路径。
"""

from __future__ import annotations

import types
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from tests.support.memory_models import stub_models_factory
from uwork_kernel.api.memories import build_dream_router
from uwork_kernel.knowledge.dream import DreamService
from uwork_kernel.knowledge.memory import MEMORY_DEFAULT_SCOPE, MemoryRegistry
from uwork_kernel.knowledge.memory_entries import MemoryEntryConflict
from uwork_kernel.model.config import MEMORY_MODEL_REQUIRED, ModelConfigUnavailable
from uwork_kernel.platform.reme_app import build_reme_app_config
from uwork_kernel.space.manager import SpaceWorkspaceManager
from uwork_kernel.turn.auxiliary import AuxiliaryRoundError

ACCOUNT = "qz4m2xk7ab3c"
SPACE = "spaaaaaaaaaa01"


class FakeApp:
    """官方 ReMe 应用替身：记录 run_job 调用、调用时刻的模型归属槽位与天索引存在性。"""

    def __init__(
        self, calls: list[tuple[str, dict[str, Any]]], models: Any, root: Path
    ) -> None:
        self._calls = calls
        self._models = models
        self._root = root
        self.closed = False
        self.reply_hints: list[tuple[str, str, str]] = []
        self.day_index_seen: list[bool] = []

    async def run_job(self, name: str, **kwargs: Any) -> Any:
        self._calls.append((name, dict(kwargs)))
        self.reply_hints.append((
            name,
            str(getattr(self._models.chat_model, "reply_hint", "")),
            str(getattr(self._models.embedding_model, "reply_hint", "")),
        ))
        day = str(kwargs.get("date", ""))
        self.day_index_seen.append(
            (self._root / "daily" / f"{day}.md").is_file() if day else False
        )
        return types.SimpleNamespace(success=True, answer="ok")

    async def close(self) -> None:
        self.closed = True


class RecordingAppFactory:
    """可注入应用工厂（记录 job 调用；真实 ReMe 应用由默认工厂构造）。"""

    def __init__(self, *, fail: Exception | None = None) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.apps: list[FakeApp] = []
        self._fail = fail

    async def __call__(self, root: Path, models: Any) -> FakeApp:
        if self._fail is not None:
            raise self._fail
        app = FakeApp(self.calls, models, root)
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
    run = await service.trigger(SPACE, "manual")
    assert run.ran is True
    assert run.source == "manual"
    assert [call[0] for call in factory.calls] == ["auto_dream"]
    assert factory.apps and all(app.closed for app in factory.apps)
    # 辅助轮：空间真实标识＋记忆模型标识；逐调用种入该辅助轮归属头
    assert aux.opened == [(SPACE, "stub-memory-chat")]
    assert factory.apps[0].reply_hints == [
        ("auto_dream", FakeAuxRound.reply_id, FakeAuxRound.reply_id)
    ]
    assert aux.entered == 1 and aux.exited == 1
    # 手动形态不受每日一次限制（再触发仍执行）
    again = await service.trigger(SPACE, "manual")
    assert again.ran is True
    assert len(factory.calls) == 2
    assert len(aux.opened) == 2


async def test_default_scope_dream_uses_default_auxiliary_space_id(tmp_path: Path) -> None:
    """默认对话域整理：辅助轮 space_id 使用保留标识 default，文件落在 memory/default/.reme。"""
    factory = RecordingAppFactory()
    aux = FakeAuxRound()
    service = DreamService(_registry(tmp_path), aux_round=aux, app_factory=factory)
    run = await service.trigger(MEMORY_DEFAULT_SCOPE, "manual")
    assert run.ran is True
    assert run.space_id == MEMORY_DEFAULT_SCOPE
    assert [call[0] for call in factory.calls] == ["auto_dream"]
    assert aux.opened == [(MEMORY_DEFAULT_SCOPE, "stub-memory-chat")]

    created = await service.create_entry(
        MEMORY_DEFAULT_SCOPE,
        category="personal",
        title="对话约定",
        description=None,
        content="- 默认对话共享\n",
    )
    assert created.ok is True and created.index_updated is True
    entry_id = "digest/personal/对话约定.md"
    assert (tmp_path / "memory" / "default" / ".reme" / entry_id).is_file()
    assert aux.opened[-1] == (MEMORY_DEFAULT_SCOPE, "stub-memory-embedding")
    assert [entry.id for entry in await service.list_entries(MEMORY_DEFAULT_SCOPE)] == [entry_id]
    assert not (tmp_path / "memory" / "spaaaaaaaaaa01").exists()


async def test_clear_entries_removes_cards_day_indexes_and_rebuilds(tmp_path: Path) -> None:
    """清空作用域：移除 daily/digest 卡片与天索引，保留内部目录并重建索引。"""
    factory = RecordingAppFactory()
    aux = FakeAuxRound()
    service = DreamService(_registry(tmp_path), aux_round=aux, app_factory=factory)
    root = tmp_path / "memory" / "default" / ".reme"
    created = await service.create_entry(
        MEMORY_DEFAULT_SCOPE, category="wiki", title="摘录", description=None, content="- 正文\n"
    )
    assert created.index_updated is True
    (root / "daily" / "2026-11-23").mkdir(parents=True)
    (root / "daily" / "2026-11-23" / "session-a.md").write_text(
        "---\nname: 会话甲\n---\n\n- 要点\n", encoding="utf-8"
    )
    (root / "daily" / "2026-11-23.md").write_text(
        "---\nname: 2026-11-23\n---\n\n- 旧索引\n", encoding="utf-8"
    )
    (root / "metadata").mkdir(parents=True)
    (root / "metadata" / "state.json").write_text("{}", encoding="utf-8")
    factory.calls.clear()
    aux.opened.clear()

    result = await service.clear_entries(MEMORY_DEFAULT_SCOPE)
    assert result.ok is True and result.index_updated is True
    assert [call[0] for call in factory.calls] == ["daily_reindex", "reindex"]
    assert factory.calls[0][1] == {"date": "2026-11-23"}
    assert aux.opened == [(MEMORY_DEFAULT_SCOPE, "stub-memory-embedding")]
    assert await service.list_entries(MEMORY_DEFAULT_SCOPE) == []
    assert not (root / "digest" / "wiki" / "摘录.md").exists()
    assert not (root / "daily" / "2026-11-23" / "session-a.md").exists()
    assert not (root / "daily" / "2026-11-23.md").exists()
    assert (root / "metadata" / "state.json").is_file()


async def test_clear_entries_index_failure_keeps_files_cleared_and_reports(tmp_path: Path) -> None:
    """清空索引失败：文件已清不回滚，返回 ok=true、indexUpdated=false 与原因。"""
    service = DreamService(
        _registry(tmp_path), aux_round=FakeAuxRound(),
        app_factory=RecordingAppFactory(fail=RuntimeError("boom")),
    )
    root = tmp_path / "memory" / "default" / ".reme"
    (root / "digest" / "personal").mkdir(parents=True)
    (root / "digest" / "personal" / "card.md").write_text("- 正文\n", encoding="utf-8")
    result = await service.clear_entries(MEMORY_DEFAULT_SCOPE)
    assert result.ok is True
    assert result.index_updated is False
    assert result.index_error
    assert not (root / "digest" / "personal" / "card.md").exists()


async def test_trigger_only_accepts_manual_source(tmp_path: Path) -> None:
    """取消空闲自动整理：idle 与其他来源一律拒绝（无 idle 状态残留）。"""
    factory = RecordingAppFactory()
    service = DreamService(_registry(tmp_path), aux_round=FakeAuxRound(), app_factory=factory)
    assert not hasattr(service, "_last_idle_day")
    for source in ("idle", "auto", ""):
        with pytest.raises(ValueError):
            await service.trigger(SPACE, source)
    assert factory.calls == []


async def test_zero_balance_and_archived_space_do_not_start(tmp_path: Path) -> None:
    """零余额不启动整理（US-CLI-43④）；归档空间门禁。"""
    factory = RecordingAppFactory()
    aux = FakeAuxRound()
    service = DreamService(_registry(tmp_path), aux_round=aux, app_factory=factory)
    broke = await service.trigger(SPACE, "manual", balance_ok=False)
    assert broke.ran is False
    assert "零余额" in broke.reason
    archived = await service.trigger(SPACE, "manual", space_status="archived")
    assert archived.ran is False
    assert factory.calls == []


async def test_create_and_update_digest_entry_rebuilds_search_index(tmp_path: Path) -> None:
    """新建/编辑 digest 条目：文件落盘、仅 reindex、返回 ok＋indexUpdated。"""
    factory = RecordingAppFactory()
    aux = FakeAuxRound()
    service = DreamService(_registry(tmp_path), aux_round=aux, app_factory=factory)

    created = await service.create_entry(
        SPACE,
        category="personal",
        title="项目口径",
        description=None,
        content="- 政务文档优先\n",
    )
    assert created.ok is True
    assert created.index_updated is True
    assert created.index_error is None
    entries = await service.list_entries(SPACE)
    assert [entry.title for entry in entries] == ["项目口径"]
    entry_id = entries[0].id
    assert entry_id == "digest/personal/项目口径.md"
    assert (tmp_path / "memory" / SPACE / ".reme" / entry_id).is_file()
    assert [call[0] for call in factory.calls] == ["reindex"]
    assert aux.opened == [(SPACE, "stub-memory-embedding")]
    assert factory.apps[0].reply_hints == [
        ("reindex", FakeAuxRound.reply_id, FakeAuxRound.reply_id)
    ]

    detail = await service.get_entry(SPACE, entry_id)
    assert "- 政务文档优先" in detail.content
    updated = await service.update_entry(
        SPACE, entry_id, "---\nname: 项目口径\n---\n\n- 优先政务\n", detail.mtime
    )
    assert updated.ok is True and updated.index_updated is True
    assert [call[0] for call in factory.calls] == ["reindex", "reindex"]
    assert "政务文档优先" not in (tmp_path / "memory" / SPACE / ".reme" / entry_id).read_text(
        encoding="utf-8"
    )

    with pytest.raises(MemoryEntryConflict):
        await service.update_entry(SPACE, entry_id, "覆盖", detail.mtime)

    deleted = await service.delete_entry(SPACE, entry_id)
    assert deleted.ok is True and deleted.index_updated is True
    assert [call[0] for call in factory.calls] == ["reindex", "reindex", "reindex"]
    assert await service.list_entries(SPACE) == []


async def test_daily_edit_and_delete_rebuild_day_index_then_search_index(
    tmp_path: Path,
) -> None:
    """daily 编辑/删除：先删天索引，再 daily_reindex(date) → reindex 次序。"""
    registry = _registry(tmp_path)
    factory = RecordingAppFactory()
    aux = FakeAuxRound()
    service = DreamService(registry, aux_round=aux, app_factory=factory)
    root = tmp_path / "memory" / SPACE / ".reme"
    daily_dir = root / "daily" / "2026-11-23"
    daily_dir.mkdir(parents=True, exist_ok=True)
    note = daily_dir / "session-a.md"
    note.write_text("---\nname: 会话甲\n---\n\n- 旧要点\n", encoding="utf-8")
    (daily_dir / "session-b.md").write_text(
        "---\nname: 会话乙\n---\n\n- 另一条\n", encoding="utf-8"
    )
    day_index = root / "daily" / "2026-11-23.md"
    day_index.write_text("---\nname: 2026-11-23\n---\n\n陈旧索引\n", encoding="utf-8")

    entry_id = "daily/2026-11-23/session-a.md"
    detail = await service.get_entry(SPACE, entry_id)
    updated = await service.update_entry(
        SPACE, entry_id, "---\nname: 会话甲\n---\n\n- 新要点\n", detail.mtime
    )
    assert updated.ok is True and updated.index_updated is True
    assert [call[0] for call in factory.calls] == ["daily_reindex", "reindex"]
    assert factory.calls[0][1] == {"date": "2026-11-23"}
    # 天索引在 daily_reindex 之前已删除（防陈旧命中）
    assert factory.apps[0].day_index_seen[0] is False
    assert not day_index.exists()

    # 删除 daily 笔记：同样先删天索引再按序重建
    detail = await service.get_entry(SPACE, entry_id)
    deleted = await service.delete_entry(SPACE, entry_id)
    assert deleted.ok is True and deleted.index_updated is True
    assert [call[0] for call in factory.calls] == [
        "daily_reindex", "reindex", "daily_reindex", "reindex"
    ]
    assert factory.calls[2][1] == {"date": "2026-11-23"}
    assert factory.apps[1].day_index_seen[0] is False
    assert not note.exists()
    remaining = await service.list_entries(SPACE)
    assert [entry.id for entry in remaining] == ["daily/2026-11-23/session-b.md"]
    assert remaining[0].date == "2026-11-23"


async def test_index_failure_keeps_file_operation_and_reports_not_updated(
    tmp_path: Path,
) -> None:
    """索引重建失败不回滚文件：返回 ok=true、indexUpdated=false 与可读原因。"""
    registry = _registry(tmp_path)
    factory = RecordingAppFactory(fail=RuntimeError("reme unavailable"))
    service = DreamService(registry, aux_round=FakeAuxRound(), app_factory=factory)
    created = await service.create_entry(
        SPACE, category="wiki", title="知识条", description=None, content="- 正文\n"
    )
    assert created.ok is True
    assert created.index_updated is False
    assert created.index_error
    files = list((tmp_path / "memory" / SPACE / ".reme" / "digest" / "wiki").iterdir())
    assert [file.name for file in files] == ["知识条.md"]

    failing_aux = FakeAuxRound()
    failing_aux.error = AuxiliaryRoundError("BILLING_CONCURRENCY_LIMIT", "并发名额已满")
    service2 = DreamService(
        registry, aux_round=failing_aux, app_factory=RecordingAppFactory()
    )
    entry_id = "digest/wiki/知识条.md"
    detail = await service2.get_entry(SPACE, entry_id)
    updated = await service2.update_entry(
        SPACE, entry_id, "---\nname: 知识条\n---\n\n- 新正文\n", detail.mtime
    )
    assert updated.ok is True and updated.index_updated is False
    assert updated.index_error == "并发名额已满"
    assert "- 新正文" in (tmp_path / "memory" / SPACE / ".reme" / entry_id).read_text(
        encoding="utf-8"
    )


async def test_active_dream_operations_fail_explicitly_without_models(
    tmp_path: Path,
) -> None:
    """主动操作不降级：整理显式失败；条目文件操作成功但索引失败只标注不回滚。"""

    async def unavailable_models() -> Any:
        raise ModelConfigUnavailable(MEMORY_MODEL_REQUIRED, "账号级记忆模型未配置")

    registry = MemoryRegistry(tmp_path, models_factory=unavailable_models)
    service = DreamService(
        registry, aux_round=FakeAuxRound(), app_factory=RecordingAppFactory()
    )
    with pytest.raises(ModelConfigUnavailable) as exc:
        await service.trigger(SPACE, "manual")
    assert exc.value.code == MEMORY_MODEL_REQUIRED

    created = await service.create_entry(
        SPACE, category="procedure", title="手册", description=None, content="步骤\n"
    )
    assert created.ok is True and created.index_updated is False
    assert created.index_error == "账号级记忆模型未配置"
    entry_id = "digest/procedure/手册.md"
    assert (tmp_path / "memory" / SPACE / ".reme" / entry_id).is_file()
    detail = await service.get_entry(SPACE, entry_id)
    deleted = await service.delete_entry(SPACE, entry_id)
    assert deleted.ok is True and deleted.index_updated is False
    assert detail.title == "手册"


async def test_real_reme_rebuild_makes_edits_and_deletes_effective(tmp_path: Path) -> None:
    """真实官方 ReMe 应用：新建/删除后检索即时生效；daily 编辑重建天索引。"""
    registry = _registry(tmp_path)
    service = DreamService(registry, aux_round=FakeAuxRound())
    created = await service.create_entry(
        SPACE, category="personal", title="项目口径", description=None, content="- 凤凰涅槃甲\n"
    )
    assert created.index_updated is True
    entry_id = "digest/personal/项目口径.md"
    middleware = await registry.acquire(SPACE)
    assert middleware is not None
    try:
        (tool,) = await middleware.list_tools()

        async def _search(query: str) -> str:
            result = await tool(query=query, limit=5)
            return "".join(b.text for b in result.content if hasattr(b, "text"))

        assert "凤凰涅槃甲" in await _search("凤凰涅槃甲")
    finally:
        await registry.release(SPACE)

    # 删除 → reindex 先于返回：已删关键词即时不可检索
    deleted = await service.delete_entry(SPACE, entry_id)
    assert deleted.index_updated is True
    middleware = await registry.acquire(SPACE)
    assert middleware is not None
    try:
        (tool,) = await middleware.list_tools()
        result = await tool(query="凤凰涅槃甲", limit=5)
        text = "".join(b.text for b in result.content if hasattr(b, "text"))
        assert "凤凰涅槃甲" not in text
    finally:
        await registry.release(SPACE)

    # daily 笔记编辑/删除经官方 daily_reindex 重建天索引
    root = tmp_path / "memory" / SPACE / ".reme"
    daily_dir = root / "daily" / "2026-11-23"
    daily_dir.mkdir(parents=True, exist_ok=True)
    note_a = daily_dir / "session-a.md"
    note_a.write_text("---\nname: 会话甲\n---\n\n- 旧要点\n", encoding="utf-8")
    (daily_dir / "session-b.md").write_text(
        "---\nname: 会话乙\n---\n\n- 另一条\n", encoding="utf-8"
    )
    daily_id = "daily/2026-11-23/session-a.md"
    detail = await service.get_entry(SPACE, daily_id)
    updated = await service.update_entry(
        SPACE, daily_id, "---\nname: 会话甲改\n---\n\n- 新要点\n", detail.mtime
    )
    assert updated.index_updated is True
    day_index = root / "daily" / "2026-11-23.md"
    assert day_index.is_file()
    index_text = day_index.read_text(encoding="utf-8")
    assert "daily/2026-11-23/session-a.md" in index_text
    assert "会话甲改" in index_text
    assert "daily/2026-11-23/session-b.md" in index_text
    assert "旧要点" not in index_text

    detail = await service.get_entry(SPACE, daily_id)
    deleted_daily = await service.delete_entry(SPACE, daily_id)
    assert deleted_daily.index_updated is True
    index_text = day_index.read_text(encoding="utf-8")
    assert "session-a.md" not in index_text
    assert "daily/2026-11-23/session-b.md" in index_text

    detail = await service.get_entry(SPACE, "daily/2026-11-23/session-b.md")
    deleted_b = await service.delete_entry(SPACE, "daily/2026-11-23/session-b.md")
    assert deleted_b.index_updated is True
    # 当日笔记删空：天索引不再保留陈旧内容
    assert not day_index.exists()
    assert detail.title == "会话乙"
    await registry.aclose()


async def test_memory_http_endpoints(tmp_path: Path) -> None:
    """§8.13 端点：列表/详情/新建/保存/删除/dream/清空；作用域解析与冲突映射。"""
    import os

    from uwork_kernel.api.device import build_device_router
    from uwork_kernel.platform.db import init_databases

    data_root = tmp_path / "data-root"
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
            default_space_id = manager.prepare_session_binding(
                None, owner_key="default-owner", workspace_id="default-ws"
            ).space_id

            listed = await c.get(f"/v1/spaces/{space.id}/memories")
            assert listed.status_code == 200, listed.text
            assert listed.json() == {"memories": []}

            created = await c.post(
                f"/v1/spaces/{space.id}/memories",
                json={"category": "personal", "title": "简洁文风", "content": "- 回复简洁\n"},
            )
            assert created.status_code == 200, created.text
            assert created.json() == {"ok": True, "indexUpdated": True}
            assert [call[0] for call in factory.calls] == ["reindex"]

            listed = await c.get(f"/v1/spaces/{space.id}/memories")
            assert listed.status_code == 200, listed.text
            rows = listed.json()["memories"]
            assert len(rows) == 1
            entry_id = rows[0]["id"]
            assert entry_id == "digest/personal/简洁文风.md"
            assert rows[0]["category"] == "personal"
            assert rows[0]["title"] == "简洁文风"
            assert rows[0]["description"] == "简洁文风"
            assert rows[0]["date"] is None
            assert "updated_at" in rows[0]
            assert "content" not in rows[0]
            assert ".reme" not in listed.text
            assert str(data_root) not in listed.text

            detail_resp = await c.get(
                f"/v1/spaces/{space.id}/memory-entry", params={"id": entry_id}
            )
            assert detail_resp.status_code == 200, detail_resp.text
            detail = detail_resp.json()
            assert detail["id"] == entry_id
            assert detail["category"] == "personal"
            assert detail["title"] == "简洁文风"
            assert detail["description"] == "简洁文风"
            assert detail["date"] is None
            assert detail["content"].startswith("---\n")
            assert "- 回复简洁" in detail["content"]
            assert detail["mtime"] == detail["updated_at"]
            assert ".reme" not in detail_resp.text

            saved = await c.put(
                f"/v1/spaces/{space.id}/memory-entry",
                json={
                    "id": entry_id,
                    "content": "---\nname: 简洁文风\n---\n\n- 回复更简洁\n",
                    "baseMtime": detail["mtime"],
                },
            )
            assert saved.status_code == 200, saved.text
            assert saved.json() == {"ok": True, "indexUpdated": True}

            conflict = await c.put(
                f"/v1/spaces/{space.id}/memory-entry",
                json={"id": entry_id, "content": "覆盖", "baseMtime": detail["mtime"]},
            )
            assert conflict.status_code == 409, conflict.text
            assert conflict.json()["detail"]["message"]

            invalid_path = await c.put(
                f"/v1/spaces/{space.id}/memory-entry",
                json={"id": "../escape.md", "content": "x", "baseMtime": detail["mtime"]},
            )
            assert invalid_path.status_code == 422, invalid_path.text

            # daily 笔记保存：daily_reindex(date) → reindex
            daily_id = "daily/2026-11-23/session-a.md"
            note = account_dir / "memory" / space.id / ".reme" / daily_id
            note.parent.mkdir(parents=True, exist_ok=True)
            note.write_text("---\nname: 会话甲\n---\n\n- 旧\n", encoding="utf-8")
            daily_detail = await c.get(
                f"/v1/spaces/{space.id}/memory-entry", params={"id": daily_id}
            )
            assert daily_detail.status_code == 200, daily_detail.text
            assert daily_detail.json()["date"] == "2026-11-23"
            daily_saved = await c.put(
                f"/v1/spaces/{space.id}/memory-entry",
                json={
                    "id": daily_id,
                    "content": "---\nname: 会话甲\n---\n\n- 新\n",
                    "baseMtime": daily_detail.json()["mtime"],
                },
            )
            assert daily_saved.status_code == 200, daily_saved.text
            assert [call[0] for call in factory.calls][-2:] == ["daily_reindex", "reindex"]

            deleted = await c.delete(
                f"/v1/spaces/{space.id}/memory-entry", params={"id": entry_id}
            )
            assert deleted.status_code == 200, deleted.text
            assert deleted.json() == {"ok": True, "indexUpdated": True}
            gone = await c.get(
                f"/v1/spaces/{space.id}/memory-entry", params={"id": entry_id}
            )
            assert gone.status_code == 404, gone.text

            dreamed = await c.post(f"/v1/spaces/{space.id}/dream", json={})
            assert dreamed.status_code == 200, dreamed.text
            assert dreamed.json()["ran"] is True
            assert dreamed.json()["source"] == "manual"
            assert [call[0] for call in factory.calls][-1] == "auto_dream"

            idle = await c.post(f"/v1/spaces/{space.id}/dream", json={"source": "idle"})
            assert idle.status_code == 422, idle.text

            # 默认对话域：scope=default 与默认空间 id 均解析到 default 域（取消 422）
            legacy_dir = account_dir / "memory" / default_space_id / ".reme"
            (legacy_dir / "digest" / "personal").mkdir(parents=True, exist_ok=True)
            (legacy_dir / "digest" / "personal" / "secret.md").write_text(
                "---\nname: 旧默认空间记忆\n---\n\n正文\n", encoding="utf-8"
            )
            default_created = await c.post(
                "/v1/spaces/default/memories",
                json={"category": "procedure", "title": "默认对话条目", "content": "- 共享\n"},
            )
            assert default_created.status_code == 200, default_created.text
            assert default_created.json() == {"ok": True, "indexUpdated": True}
            default_file = (
                account_dir / "memory" / "default" / ".reme" / "digest" / "procedure"
                / "默认对话条目.md"
            )
            assert default_file.is_file()

            via_default_space = await c.get(f"/v1/spaces/{default_space_id}/memories")
            assert via_default_space.status_code == 200, via_default_space.text
            default_rows = via_default_space.json()["memories"]
            assert [row["title"] for row in default_rows] == ["默认对话条目"]
            assert all("secret" not in row["id"] for row in default_rows)
            default_direct = await c.get("/v1/spaces/default/memories")
            assert default_direct.status_code == 200
            assert default_direct.json() == via_default_space.json()
            # 旧默认空间遗留目录不展示、不被触碰
            assert (legacy_dir / "digest" / "personal" / "secret.md").is_file()

            default_dreamed = await c.post(f"/v1/spaces/{default_space_id}/dream", json={})
            assert default_dreamed.status_code == 200, default_dreamed.text
            assert default_dreamed.json()["ran"] is True
            assert default_dreamed.json()["space_id"] == "default"
            assert aux.opened[-1] == ("default", "stub-memory-chat")

            default_cleared = await c.delete("/v1/spaces/default/memories")
            assert default_cleared.status_code == 200, default_cleared.text
            assert default_cleared.json() == {"ok": True, "indexUpdated": True}
            after_clear = await c.get(f"/v1/spaces/{default_space_id}/memories")
            assert after_clear.json() == {"memories": []}
            assert not default_file.exists()
            assert (legacy_dir / "digest" / "personal" / "secret.md").is_file()

            non_default_clear = await c.delete(f"/v1/spaces/{space.id}/memories")
            assert non_default_clear.status_code == 422, non_default_clear.text
            nosuch_clear = await c.delete("/v1/spaces/nosuchspace00/memories")
            assert nosuch_clear.status_code == 404, nosuch_clear.text

            nosuch_space = await c.get("/v1/spaces/nosuchspace00/memories")
            assert nosuch_space.status_code == 404, nosuch_space.text
            nosuch_entry = await c.get(
                f"/v1/spaces/{space.id}/memory-entry",
                params={"id": "digest/personal/none.md"},
            )
            assert nosuch_entry.status_code == 404, nosuch_entry.text
    finally:
        if old is None:
            del os.environ["UWORK_DATA_ROOT"]
        else:
            os.environ["UWORK_DATA_ROOT"] = old


async def test_memory_http_mutation_reports_index_failure_without_rollback(
    tmp_path: Path,
) -> None:
    """索引失败：HTTP 仍 200，响应 ok=true、indexUpdated=false、indexError 存在。"""
    import os

    from uwork_kernel.api.device import build_device_router
    from uwork_kernel.platform.db import init_databases

    data_root = tmp_path / "data-root2"
    old = os.environ.get("UWORK_DATA_ROOT")
    os.environ["UWORK_DATA_ROOT"] = str(data_root)
    try:
        account_dir = data_root / "accounts" / ACCOUNT
        init_databases(account_dir)
        manager = SpaceWorkspaceManager(account_dir)
        service = DreamService(
            _registry(account_dir),
            aux_round=FakeAuxRound(),
            app_factory=RecordingAppFactory(fail=RuntimeError("boom")),
        )
        app = FastAPI()
        app.include_router(build_device_router())
        app.include_router(build_dream_router(service, manager))
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as c:
            dev = await c.post(
                "/v1/device/identity",
                json={
                    "account_id": ACCOUNT,
                    "device_id": "dreamdev00002",
                    "public_key_fingerprint": "cd" * 32,
                },
            )
            assert dev.status_code == 200, dev.text
            space = manager.create_space("索引失败空间")
            created = await c.post(
                f"/v1/spaces/{space.id}/memories",
                json={"title": "落盘成功", "content": "- 正文\n"},
            )
            assert created.status_code == 200, created.text
            body = created.json()
            assert body["ok"] is True
            assert body["indexUpdated"] is False
            assert isinstance(body["indexError"], str) and body["indexError"]
            listed = await c.get(f"/v1/spaces/{space.id}/memories")
            assert len(listed.json()["memories"]) == 1
    finally:
        if old is None:
            del os.environ["UWORK_DATA_ROOT"]
        else:
            os.environ["UWORK_DATA_ROOT"] = old


async def test_dream_http_endpoint_explicit_error_when_models_unavailable(
    tmp_path: Path,
) -> None:
    """POST /v1/spaces/{id}/dream：模型不可用时显式映射 HTTP（409＋错误码）。"""
    import os

    from uwork_kernel.api.device import build_device_router
    from uwork_kernel.platform.db import init_databases

    data_root = tmp_path / "data-root3"
    old = os.environ.get("UWORK_DATA_ROOT")
    os.environ["UWORK_DATA_ROOT"] = str(data_root)
    try:
        account_dir = data_root / "accounts" / ACCOUNT
        init_databases(account_dir)
        manager = SpaceWorkspaceManager(account_dir)

        async def unavailable_models() -> Any:
            raise ModelConfigUnavailable(MEMORY_MODEL_REQUIRED, "账号级记忆模型未配置")

        registry = MemoryRegistry(account_dir, models_factory=unavailable_models)
        service = DreamService(
            registry, aux_round=FakeAuxRound(), app_factory=RecordingAppFactory()
        )
        app = FastAPI()
        app.include_router(build_device_router())
        app.include_router(build_dream_router(service, manager))
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as c:
            dev = await c.post(
                "/v1/device/identity",
                json={
                    "account_id": ACCOUNT,
                    "device_id": "dreamdev00003",
                    "public_key_fingerprint": "ef" * 32,
                },
            )
            assert dev.status_code == 200, dev.text
            space = manager.create_space("缺模型空间")
            response = await c.post(f"/v1/spaces/{space.id}/dream", json={})
            assert response.status_code == 409
            assert response.json()["detail"]["code"] == MEMORY_MODEL_REQUIRED
            created = await c.post(
                f"/v1/spaces/{space.id}/memories",
                json={"title": "落盘", "content": "正文\n"},
            )
            assert created.status_code == 200, created.text
            body = created.json()
            assert body["ok"] is True
            assert body["indexUpdated"] is False
            assert body["indexError"] == "账号级记忆模型未配置"
            saved_file = account_dir / "memory" / space.id / ".reme" / "digest/personal/落盘.md"
            assert saved_file.is_file()
    finally:
        if old is None:
            del os.environ["UWORK_DATA_ROOT"]
        else:
            os.environ["UWORK_DATA_ROOT"] = old


def test_reme_app_config_keeps_memory_lifecycle_jobs() -> None:
    """公开应用配置与官方 memory-reme 嵌入应用同口径（整理/重建/重建天索引/索引循环齐备）。"""
    config = build_reme_app_config(workspace_dir="/tmp/reme", embedding_dimensions=64)
    assert {"auto_dream", "reindex", "daily_reindex", "search", "index_update_loop"} <= set(
        config["jobs"]
    )
    daily_job = config["jobs"]["daily_reindex"]
    assert daily_job["steps"] == [{"backend": "daily_reindex_step"}]
    assert daily_job["parameters"]["properties"]["date"] == {
        "type": "string",
        "default": "",
    }
    assert config["components"]["as_embedding"]["default"]["dimensions"] == 64
    assert config["components"]["file_store"]["default"]["embedding_store"] == "default"
