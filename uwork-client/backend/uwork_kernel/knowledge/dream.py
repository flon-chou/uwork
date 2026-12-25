"""记忆条目管理与手动 dream 整理（US-CLI-21；§8.7/§8.19.1）。

- ``DreamService.trigger(space_id, source)``：仅 ``manual``＝记忆页「立即整理
  记忆」显式触发（官方 ``auto_dream`` job）；取消空闲每日自动整理（客户端
  不提供空闲触发，后续决策模型判定另案登记）。
- 零余额不启动整理（US-CLI-43④）；归档空间不整理；计费独立项经既有云端链。
- 整理经注册表 ``exclusive`` 独占空间目录（与写回中间件实例互斥，整理期间
  暂停装配），经官方 ReMe 公开应用入口 ``run_job`` 驱动，注入与记忆写回同源
  的账号级记忆模型与向量模型；不读取官方中间件私有属性。
- 条目 CRUD 以文件为源真相（``memory_entries``）；文件操作在 ``mutation_lease``
  内完成（不解析模型），随后尝试重建索引：daily 笔记编辑/删除先删派生天索引
  再经官方 ``daily_reindex`` → ``reindex``。索引失败不回滚文件，结果标注
  ``index_updated=False`` 与可读原因；投影不暴露记忆库物理路径。
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from uwork_kernel.knowledge import memory_entries
from uwork_kernel.knowledge.memory import MemoryRegistry
from uwork_kernel.knowledge.memory_entries import (
    EntryDetail,
    EntryView,
)
from uwork_kernel.model.config import MemoryModels, ModelConfigUnavailable
from uwork_kernel.platform.reme_app import open_reme_application
from uwork_kernel.turn.auxiliary import AuxiliaryRoundError, seed_auxiliary_reply_hint

AppFactory = Callable[[Path, MemoryModels], Awaitable[Any]]
logger = logging.getLogger("uwork_kernel.knowledge.dream")


@dataclass(frozen=True)
class DreamRun:
    """一次整理触发结果（ran=False 时 reason 说明未执行原因）。"""

    space_id: str
    source: str
    ran: bool
    reason: str
    triggered_at: str


@dataclass(frozen=True)
class EntryMutationResult:
    """条目写操作结果：文件操作成功即 ok；索引重建失败只标注不回滚。"""

    ok: bool
    index_updated: bool
    index_error: str | None = None


async def _default_app_factory(root: Path, models: MemoryModels) -> Any:
    return await open_reme_application(root, models)


async def _run_app_job(app: Any, name: str, **kwargs: Any) -> None:
    response = await app.run_job(name, **kwargs)
    if getattr(response, "success", True) is False:
        raise RuntimeError(f"ReMe {name!r} failed: {getattr(response, 'answer', '')}")


def _remove_day_index(root: Path, day: str) -> None:
    try:
        (root / "daily" / f"{day}.md").unlink(missing_ok=True)
    except OSError:
        pass  # 陈旧天索引清理失败不阻断后续重建尝试


def _index_error_message(exc: Exception) -> str:
    if isinstance(exc, (ModelConfigUnavailable, AuxiliaryRoundError)):
        return str(exc)
    return "检索索引更新暂时不可用，请稍后重试"


class DreamService:
    """手动 dream 整理＋记忆条目面（实例由 MemoryRegistry 单例供给）。"""

    def __init__(
        self,
        registry: MemoryRegistry,
        *,
        aux_round: Any,
        app_factory: AppFactory | None = None,
    ) -> None:
        self._registry = registry
        self._aux_round = aux_round
        self._app_factory: AppFactory = app_factory or _default_app_factory

    async def _execute_job(
        self, space_id: str, root: Path, models: MemoryModels, name: str, **kwargs: Any
    ) -> None:
        model_id = (
            models.memory_model_id if name == "auto_dream" else models.embedding_model_id
        )
        async with self._aux_round.open(space_id=space_id, model_id=model_id) as reply_id:
            seed_auxiliary_reply_hint(models, reply_id)
            app = await self._app_factory(root, models)
            try:
                await _run_app_job(app, name, **kwargs)
            finally:
                await app.close()

    async def _run_job(self, space_id: str, name: str, **kwargs: Any) -> None:
        """独占空间目录、辅助轮归属并驱动官方公开 ``run_job``。"""
        async with self._registry.exclusive(space_id) as lease:
            await self._execute_job(space_id, lease.root, lease.models, name, **kwargs)

    async def trigger(
        self,
        space_id: str,
        source: str,
        *,
        space_status: str = "active",
        balance_ok: bool = True,
    ) -> DreamRun:
        """触发记忆整理（仅 manual 显式；零余额/归档不启动）。"""
        stamp = datetime.now(UTC).isoformat()
        if source != "manual":
            raise ValueError(f"未知整理来源：{source}（仅 manual）")
        if not balance_ok:
            return DreamRun(space_id, source, False, "零余额不启动整理（US-CLI-43④）", stamp)
        if space_status != "active":
            return DreamRun(space_id, source, False, "空间已归档/删除，不整理（§8.7 门禁）", stamp)
        await self._run_job(space_id, "auto_dream")
        return DreamRun(space_id, source, True, "已触发整理（auto_dream）", stamp)

    async def list_entries(self, space_id: str) -> list[EntryView]:
        """四类真实记忆卡片元数据（不含正文与物理路径）。"""
        return memory_entries.list_entries(self._registry.memory_root(space_id))

    async def get_entry(self, space_id: str, entry_id: str) -> EntryDetail:
        return memory_entries.get_entry(self._registry.memory_root(space_id), entry_id)

    async def create_entry(
        self,
        space_id: str,
        *,
        category: str = "personal",
        title: str,
        description: str | None = None,
        content: str,
    ) -> EntryMutationResult:
        async with self._registry.mutation_lease(space_id) as lease:
            memory_entries.create_entry(
                lease.root, category, title, description, content
            )
            return await self._rebuild_index(space_id, lease.root, daily_date=None)

    async def update_entry(
        self, space_id: str, entry_id: str, content: str, base_mtime: str
    ) -> EntryMutationResult:
        async with self._registry.mutation_lease(space_id) as lease:
            detail = memory_entries.update_entry(
                lease.root, entry_id, content, base_mtime
            )
            day = detail.date if detail.category == "daily" else None
            if day is not None:
                _remove_day_index(lease.root, day)
            return await self._rebuild_index(space_id, lease.root, daily_date=day)

    async def delete_entry(self, space_id: str, entry_id: str) -> EntryMutationResult:
        async with self._registry.mutation_lease(space_id) as lease:
            outcome = memory_entries.delete_entry(lease.root, entry_id)
            if outcome.date is not None:
                _remove_day_index(lease.root, outcome.date)
            return await self._rebuild_index(
                space_id, lease.root, daily_date=outcome.date
            )

    async def _rebuild_index(
        self, space_id: str, root: Path, *, daily_date: str | None
    ) -> EntryMutationResult:
        """尝试重建索引（文件操作已完成，任何失败只标注不回滚）。"""
        try:
            models = await self._registry.resolve_models()
            await self._execute_index_jobs(space_id, root, models, daily_date)
        except Exception as exc:
            logger.warning(
                "memory.index_update_failed space_id=%s error_class=%s",
                space_id,
                type(exc).__name__,
            )
            return EntryMutationResult(
                ok=True, index_updated=False, index_error=_index_error_message(exc)
            )
        return EntryMutationResult(ok=True, index_updated=True)

    async def _execute_index_jobs(
        self, space_id: str, root: Path, models: MemoryModels, daily_date: str | None
    ) -> None:
        async with self._aux_round.open(
            space_id=space_id, model_id=models.embedding_model_id
        ) as reply_id:
            seed_auxiliary_reply_hint(models, reply_id)
            app = await self._app_factory(root, models)
            try:
                if daily_date is not None:
                    await _run_app_job(app, "daily_reindex", date=daily_date)
                await _run_app_job(app, "reindex")
            finally:
                await app.close()


def _require_normal_space(space: Any) -> None:
    if space.kind != "normal":
        raise ValueError("仅自定义空间可管理记忆")


async def list_space_entries(
    service: DreamService, manager: Any, space_id: str
) -> list[EntryView]:
    space = manager.get_space(space_id)
    _require_normal_space(space)
    return await service.list_entries(space_id)


async def get_space_entry(
    service: DreamService, manager: Any, space_id: str, entry_id: str
) -> EntryDetail:
    space = manager.get_space(space_id)
    _require_normal_space(space)
    return await service.get_entry(space_id, entry_id)


async def create_space_entry(
    service: DreamService,
    manager: Any,
    space_id: str,
    *,
    category: str,
    title: str,
    description: str | None,
    content: str,
) -> EntryMutationResult:
    space = manager.get_space(space_id)
    _require_normal_space(space)
    return await service.create_entry(
        space_id, category=category, title=title, description=description, content=content
    )


async def update_space_entry(
    service: DreamService,
    manager: Any,
    space_id: str,
    entry_id: str,
    content: str,
    base_mtime: str,
) -> EntryMutationResult:
    space = manager.get_space(space_id)
    _require_normal_space(space)
    return await service.update_entry(space_id, entry_id, content, base_mtime)


async def delete_space_entry(
    service: DreamService, manager: Any, space_id: str, entry_id: str
) -> EntryMutationResult:
    space = manager.get_space(space_id)
    _require_normal_space(space)
    return await service.delete_entry(space_id, entry_id)


async def trigger_space_dream(
    service: DreamService, manager: Any, space_id: str, source: str
) -> DreamRun:
    """空间存在性（含未删除）与自定义空间门禁通过后才触发整理。"""
    space = manager.get_space(space_id)
    _require_normal_space(space)
    return await service.trigger(space_id, source, space_status=space.status)
