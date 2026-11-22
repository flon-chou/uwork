"""记忆页与 dream 双形态（T-a06；US-CLI-21；§8.7 dream 触发行/P-10d）。

- ``DreamService.trigger(space_id, source)``：① manual＝记忆页「立即整理
  记忆」显式触发（官方 ``auto_dream`` job，P-10d：同一 ``_dream_steps``
  管线，产物=digest 节点）；② idle＝``dream_cron`` 每日窗口（默认 23 时
  段）判定＋每日一次（客户端在线空闲调度调用，内核校验窗口与去重）。
- 零余额不启动整理（US-CLI-43④；计费预检联测落 T-d06——``balance_ok``
  入参即联测断言位）。计费独立项经既有云端链（§8.7 计费行），内核不新建
  计费。
- 记忆条目 ``list_memories``/``delete_memory``：daily/digest 卡片可读可删
  （US-CLI-21）；**删除后索引重建（官方 reindex job）先于成功返回**——
  否则索引仍指向已删卡片；投影不暴露记忆库物理路径。
- 官方边界注记：官方 ReMe 中间件未暴露 job 面；dream/reindex 经内嵌
  ``reme.ReMe`` 应用的公开 ``run_job`` 驱动（应用经公开 memory_search
  首调完成惰性启动；P-10d 核证口径），不导入 agentscope 私有模块。
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.memory_registry import MemoryRegistry

# dream_cron 默认窗口（官方 0 23 * * *）：23 时段（§8.7 dream 触发行）
_DREAM_WINDOW_HOUR = 23

JobRunner = Callable[..., Awaitable[None]]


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


async def _default_job_runner(app: Any, name: str, **kwargs: Any) -> None:
    """默认 job 执行：内嵌 ReMe 应用公开 run_job（dream 管线走模型链）。"""
    response = await app.run_job(name, **kwargs)
    if getattr(response, "success", True) is False:
        raise RuntimeError(f"ReMe {name!r} failed: {getattr(response, 'answer', '')}")


async def _started_app(middleware: Any) -> Any:
    """官方中间件内嵌 ReMe 应用（公开面启动：memory_search 首调驱动惰性启动）。"""
    if getattr(middleware, "_app", None) is None:
        (tool,) = await middleware.list_tools()
        await tool(query="uwork-reme-start", limit=1)
    app = getattr(middleware, "_app", None)
    if app is None:  # pragma: no cover - 启动异常兜底
        raise RuntimeError("ReMe 内嵌应用未启动")
    return app


class DreamService:
    """dream 双形态＋记忆条目面（实例由 MemoryRegistry 单例供给）。"""

    def __init__(
        self, registry: MemoryRegistry, *, job_runner: JobRunner | None = None
    ) -> None:
        self._registry = registry
        self._job_runner: JobRunner = job_runner or _default_job_runner
        self._last_idle_day: dict[str, str] = {}  # space_id → 已触发日（进程内）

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
        middleware = self._registry.acquire(space_id, space_status=space_status)
        if middleware is None:  # pragma: no cover - 门禁已在上方拦截
            return DreamRun(space_id, source, False, "空间状态不可装配", stamp)
        try:
            app = await _started_app(middleware)
            await self._job_runner(app, "auto_dream")
        finally:
            await self._registry.release(space_id)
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
                middleware = self._registry.acquire(space_id)
                if middleware is None:  # pragma: no cover - 归档空间无卡片可删
                    return
                try:
                    app = await _started_app(middleware)
                    await _default_job_runner(app, "reindex")  # 索引重建先于返回
                finally:
                    await self._registry.release(space_id)
                return
        raise LookupError(f"记忆条目不存在：{memory_id}")


class DreamPayload(BaseModel):
    """dream 请求体：source 省缺=manual（记忆页按钮）；idle 供客户端空闲调度。"""

    source: str = "manual"


def build_dream_router(service: DreamService, manager: Any) -> APIRouter:
    """§8.13 记忆/dream 端点（GET/DELETE memories、POST dream）。"""

    router = APIRouter()

    @router.get("/v1/spaces/{space_id}/memories")
    async def list_memories(space_id: str) -> dict[str, object]:
        try:
            manager.get_space(space_id)  # 空间存在性（含未删除）
            entries = await service.list_memories(space_id)
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
        return {
            "memories": [
                {
                    "id": entry.id,
                    "kind": entry.kind,
                    "title": entry.title,
                    "content": entry.content,
                    "updated_at": entry.updated_at,
                }
                for entry in entries
            ]
        }

    @router.delete("/v1/spaces/{space_id}/memories/{memory_id}")
    async def delete_memory(space_id: str, memory_id: str) -> dict[str, object]:
        try:
            manager.get_space(space_id)
            await service.delete_memory(space_id, memory_id)
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
        return {"deleted": True}

    @router.post("/v1/spaces/{space_id}/dream")
    async def trigger_dream(
        space_id: str, payload: DreamPayload | None = None
    ) -> dict[str, object]:
        source = payload.source if payload is not None else "manual"
        try:
            space = manager.get_space(space_id)
            run = await service.trigger(space_id, source, space_status=space.status)
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail={"message": str(exc)}) from exc
        return {
            "space_id": run.space_id,
            "source": run.source,
            "ran": run.ran,
            "reason": run.reason,
            "triggered_at": run.triggered_at,
        }

    return router
