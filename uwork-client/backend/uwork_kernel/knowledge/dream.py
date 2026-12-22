"""记忆页与 dream 双形态（T-a06；US-CLI-21；§8.7/§8.19.1）。

- ``DreamService.trigger(space_id, source)``：① manual＝记忆页「立即整理
  记忆」显式触发（官方 ``auto_dream`` job）；② idle＝``dream_cron`` 每日
  窗口（默认 23 时段）判定＋每日一次（客户端在线空闲调度调用，内核校验
  窗口与去重）。
- 零余额不启动整理（US-CLI-43④）。计费独立项经既有云端链。
- 整理/重建经注册表 ``exclusive`` 独占空间目录（与写回中间件实例互斥，
  整理期间暂停装配），经官方 ReMe 公开应用入口 ``run_job`` 驱动，注入与
  记忆写回同源的账号级记忆模型与向量模型；不读取官方中间件私有属性。
- 记忆条目 ``list_memories``/``delete_memory``：daily/digest 卡片可读可删
  （US-CLI-21）；**删除后索引重建（官方 reindex job）先于成功返回**；
  投影不暴露记忆库物理路径。
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from uwork_kernel.knowledge.memory import MemoryRegistry
from uwork_kernel.model.config import MemoryModels
from uwork_kernel.platform.reme_app import open_reme_application
from uwork_kernel.turn.auxiliary import seed_auxiliary_reply_hint

# dream_cron 默认窗口（官方 0 23 * * *）：23 时段（§8.7 dream 触发行）
_DREAM_WINDOW_HOUR = 23

AppFactory = Callable[[Path, MemoryModels], Awaitable[Any]]


@dataclass(frozen=True)
class DreamRun:
    """一次整理触发结果（ran=False 时 reason 说明未执行原因）。"""

    space_id: str
    source: str
    ran: bool
    reason: str
    triggered_at: str


@dataclass(frozen=True)
class MemoryEntry:
    """记忆条目投影（id=卡片文件主干；不暴露物理路径，US-CLI-21）。"""

    id: str
    kind: str  # daily（会话回写卡）| digest（整理产物节点）
    title: str
    content: str
    updated_at: str


async def _default_app_factory(root: Path, models: MemoryModels) -> Any:
    return await open_reme_application(root, models)


class DreamService:
    """dream 双形态＋记忆条目面（实例由 MemoryRegistry 单例供给）。"""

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
        self._last_idle_day: dict[str, str] = {}  # space_id → 已触发日（进程内）

    async def _run_job(self, space_id: str, name: str, **kwargs: Any) -> None:
        """独占空间目录、辅助轮归属并驱动官方公开 ``run_job``。"""
        async with self._registry.exclusive(space_id) as lease:
            models = lease.models
            model_id = (
                models.memory_model_id
                if name == "auto_dream"
                else models.embedding_model_id
            )
            async with self._aux_round.open(
                space_id=space_id, model_id=model_id
            ) as reply_id:
                seed_auxiliary_reply_hint(models, reply_id)
                app = await self._app_factory(lease.root, models)
                try:
                    response = await app.run_job(name, **kwargs)
                    if getattr(response, "success", True) is False:
                        raise RuntimeError(
                            f"ReMe {name!r} failed: {getattr(response, 'answer', '')}"
                        )
                finally:
                    await app.close()

    async def trigger(
        self,
        space_id: str,
        source: str,
        *,
        space_status: str = "active",
        balance_ok: bool = True,
        now: datetime | None = None,
    ) -> DreamRun:
        """触发记忆整理（manual 显式；idle 每日窗口一次；零余额/归档不启动）。"""
        moment = now or datetime.now(UTC)
        stamp = moment.isoformat()
        if source not in ("manual", "idle"):
            raise ValueError(f"未知整理来源：{source}（manual|idle）")
        if not balance_ok:
            return DreamRun(space_id, source, False, "零余额不启动整理（US-CLI-43④）", stamp)
        if space_status != "active":
            return DreamRun(space_id, source, False, "空间已归档/删除，不整理（§8.7 门禁）", stamp)
        if source == "idle":
            if moment.hour != _DREAM_WINDOW_HOUR:
                return DreamRun(
                    space_id, source, False,
                    f"未到每日整理窗口（{_DREAM_WINDOW_HOUR} 时段，dream_cron）", stamp,
                )
            today = moment.date().isoformat()
            if self._last_idle_day.get(space_id) == today:
                return DreamRun(space_id, source, False, "今日窗口已整理一次", stamp)
            self._last_idle_day[space_id] = today
        await self._run_job(space_id, "auto_dream")
        return DreamRun(space_id, source, True, "已触发整理（auto_dream）", stamp)

    async def list_memories(self, space_id: str) -> list[MemoryEntry]:
        """记忆条目清单（digest 在前、daily 在后；不含物理路径）。"""
        root = self._registry.memory_root(space_id)
        entries: list[MemoryEntry] = []
        for kind, directory in (("digest", root / "digest"), ("daily", root / "daily")):
            if not directory.is_dir():
                continue
            for card in sorted(directory.glob("*.md")):
                content = card.read_text(encoding="utf-8")
                title = next(
                    (
                        line.lstrip("# ").strip()
                        for line in content.splitlines()
                        if line.startswith("#")
                    ),
                    card.stem,
                )
                entries.append(
                    MemoryEntry(
                        id=card.stem,
                        kind=kind,
                        title=title or card.stem,
                        content=content,
                        updated_at=datetime.fromtimestamp(
                            card.stat().st_mtime, UTC
                        ).isoformat(),
                    )
                )
        return entries

    async def delete_memory(self, space_id: str, memory_id: str) -> None:
        """删除记忆条目：删卡＋官方 reindex 重建索引，先于成功返回（§8.7 删除行）。"""
        if "/" in memory_id or memory_id in (".", "..") or not memory_id:
            raise LookupError(f"记忆条目不存在：{memory_id}")
        root = self._registry.memory_root(space_id)
        for kind in ("digest", "daily"):
            card = root / kind / f"{memory_id}.md"
            if card.is_file():
                card.unlink()
                await self._run_job(space_id, "reindex")
                return
        raise LookupError(f"记忆条目不存在：{memory_id}")


def list_space_memories(
    service: DreamService, manager: Any, space_id: str
) -> Awaitable[list[MemoryEntry]]:
    """空间存在性（含未删除）通过后才列记忆条目。"""
    manager.get_space(space_id)
    return service.list_memories(space_id)


def delete_space_memory(
    service: DreamService, manager: Any, space_id: str, memory_id: str
) -> Awaitable[None]:
    """空间存在性（含未删除）通过后才删记忆条目。"""
    manager.get_space(space_id)
    return service.delete_memory(space_id, memory_id)


async def trigger_space_dream(
    service: DreamService, manager: Any, space_id: str, source: str
) -> DreamRun:
    """空间存在性（含未删除）通过后才触发整理；空间状态透传给门禁。"""
    space = manager.get_space(space_id)
    return await service.trigger(space_id, source, space_status=space.status)
