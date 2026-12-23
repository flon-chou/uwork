"""本地数据清理内核面（US-CLI-52；§11.18.7）。

两个只读/封账端点，供主进程与退出检查读取同一份占用事实：

- ``GET /v1/local-data/state``：运行/等待/封账轮次、持久安装/恢复占用与 KB 后台作业；
- ``POST /v1/local-data/quiesce``：在既有账号级变更锁下确认无在途并封账，
  成功后进入静默门禁（阻止后续新作业/写入进入）。

清理与安装/恢复读同一记录：不以 mtime、后缀或界面忙态猜空闲。
"""

from __future__ import annotations

import asyncio
import inspect
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from fastapi import APIRouter
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from uwork_kernel.platform.db import connect_db


@dataclass(frozen=True)
class LocalDataState:
    """占用事实快照（与安装/恢复读同一记录）。"""

    running: int
    waiting: int
    sealed: int
    installs: list[dict[str, object]]


class QuiesceState:
    """进程内封账门禁：一旦封账成功，拒绝新的非只读操作进入。"""

    def __init__(self) -> None:
        self.active = False


_QUIESCE = QuiesceState()


def is_local_data_quiesced() -> bool:
    return _QUIESCE.active


def reset_local_data_quiesce() -> None:
    _QUIESCE.active = False


class LocalDataQuiesceMiddleware:
    """封账后拒绝新的写/执行请求（GET/HEAD/OPTIONS 与本地数据读面除外）。"""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope.get("type") == "http" and _QUIESCE.active:
            method = str(scope.get("method", "GET")).upper()
            path = str(scope.get("path", ""))
            allowed = method in ("GET", "HEAD", "OPTIONS") or path.startswith(
                "/v1/local-data/"
            )
            if not allowed:
                response = JSONResponse(
                    status_code=409,
                    content={
                        "detail": {
                            "code": "LOCAL_DATA_QUIESCED",
                            "message": "本地数据清除进行中，暂不接受新操作",
                        }
                    },
                )
                await response(scope, receive, send)
                return
        await self.app(scope, receive, send)


# 轮次运行态（§8.14 本地执行轮）：running/resumed 视为在途；等待确认与等待准入视为等待；
# close_intent 已置但尚未提交＝封账中。
_RUNNING_STATES = ("running", "resumed")
_WAITING_STATES = ("awaiting_permission", "waiting_admission")
_ACTIVE_INSTALL_STAGES = ("downloading", "verifying", "staging", "installing")


def _count(conn: sqlite3.Connection, sql: str, params: tuple[object, ...] = ()) -> int:
    try:
        row = conn.execute(sql, params).fetchone()
    except sqlite3.Error:
        return 0
    if row is None:
        return 0
    return int(row[0])


def _install_rows(conn: sqlite3.Connection) -> list[dict[str, object]]:
    placeholders = ",".join("?" for _ in _ACTIVE_INSTALL_STAGES)
    try:
        rows = conn.execute(
            "SELECT id, capability_id, stage, staging_path"
            " FROM business_capability_install_operation"
            f" WHERE stage NOT IN ('committed','failed') AND stage IN ({placeholders})"
            " ORDER BY created_at",
            _ACTIVE_INSTALL_STAGES,
        ).fetchall()
    except sqlite3.Error:
        return []
    return [
        {
            "id": str(row[0]),
            "capability_id": str(row[1]),
            "stage": str(row[2]),
            "staging_path": str(row[3]),
        }
        for row in rows
    ]


def _device_install_rows(data_root: Path | None) -> list[dict[str, object]]:
    """设备安装库（install.db）中的在途安装/恢复操作（与账号库同结构）。"""
    if data_root is None:
        return []
    install_db = data_root / "install.db"
    if not install_db.exists():
        return []
    try:
        with connect_db(install_db) as conn:
            return _install_rows(conn)
    except sqlite3.Error:
        return []


def _local_state(account_dir: Path, data_root: Path | None = None) -> LocalDataState:
    platform_db = account_dir / "platform.db"
    running = waiting = sealed = 0
    installs: list[dict[str, object]] = []
    if platform_db.exists():
        with connect_db(platform_db) as conn:
            running = _count(
                conn,
                "SELECT COUNT(*) FROM business_pending_reply WHERE run_state IN (?, ?)",
                _RUNNING_STATES,
            )
            waiting = _count(
                conn,
                "SELECT COUNT(*) FROM business_pending_reply WHERE run_state IN (?, ?)",
                _WAITING_STATES,
            )
            sealed = _count(
                conn,
                "SELECT COUNT(*) FROM business_pending_reply"
                " WHERE close_intent IS NOT NULL AND committed_at IS NULL",
            )
            installs = _install_rows(conn)
    installs = [*installs, *_device_install_rows(data_root)]
    return LocalDataState(
        running=int(running),
        waiting=int(waiting),
        sealed=int(sealed),
        installs=list(installs),
    )


async def _read_kb_jobs(
    provider: Callable[[], Any] | None,
) -> list[dict[str, object]]:
    if provider is None:
        return []
    try:
        result = provider()
        if inspect.isawaitable(result):
            result = await result
        return [dict(item) for item in (result or [])]
    except Exception:  # noqa: BLE001 - KB 读失败不伪造空闲
        return [{"kb_id": "unknown", "status": "unknown"}]


def _infer_data_root(account_dir: Path) -> Path | None:
    if account_dir.parent.name == "accounts":
        return account_dir.parent.parent
    return None


def build_local_data_router(
    account_dir: Path,
    mutation_lock: asyncio.Lock,
    kb_jobs_provider: Callable[[], Any] | None = None,
    data_root: Path | None = None,
) -> APIRouter:
    """账号级本地数据面（票据保护；账号运行时装配）。"""
    router = APIRouter()
    resolved_root = data_root if data_root is not None else _infer_data_root(account_dir)

    @router.get("/v1/local-data/state")
    async def local_data_state() -> dict[str, object]:
        """运行/等待/封账、持久安装/恢复占用、KB 后台作业与封账门禁状态。"""
        state = _local_state(account_dir, resolved_root)
        kb_jobs = await _read_kb_jobs(kb_jobs_provider)
        unknown_occupancy: list[str] = []
        if any(str(job.get("status", "")) == "unknown" for job in kb_jobs):
            unknown_occupancy.append("kb_jobs_unknown")
        return {
            "running": state.running,
            "waiting": state.waiting,
            "sealed": state.sealed,
            "installs": state.installs,
            "kb_jobs": kb_jobs,
            "unknown_occupancy": unknown_occupancy,
            "quiesced": _QUIESCE.active,
        }

    @router.post("/v1/local-data/quiesce")
    async def local_data_quiesce() -> dict[str, object]:
        """在账号级变更锁下确认无在途并封账；busy/unknown 返回具体阻塞，不停止现有任务。"""
        try:
            await asyncio.wait_for(mutation_lock.acquire(), timeout=2.0)
        except TimeoutError:
            return {
                "ok": False,
                "blockers": [{"kind": "mutation_busy", "detail": "账号级变更锁被占用"}],
            }
        try:
            state = _local_state(account_dir, resolved_root)
            kb_jobs = await _read_kb_jobs(kb_jobs_provider)
            blockers: list[dict[str, object]] = []
            if state.running > 0:
                blockers.append(
                    {"kind": "running", "detail": f"{state.running} 个任务正在执行"}
                )
            if state.waiting > 0:
                blockers.append(
                    {"kind": "waiting", "detail": f"{state.waiting} 个任务等待确认"}
                )
            if state.sealed > 0:
                blockers.append(
                    {"kind": "sealed", "detail": f"{state.sealed} 个任务处于封账中"}
                )
            if state.installs:
                blockers.append(
                    {
                        "kind": "install",
                        "detail": f"{len(state.installs)} 个安装/恢复操作在途",
                    }
                )
            if kb_jobs:
                if any(str(job.get("status", "")) == "unknown" for job in kb_jobs):
                    blockers.append(
                        {"kind": "unknown", "detail": "知识库后台作业状态无法确认"}
                    )
                else:
                    blockers.append(
                        {
                            "kind": "kb_job",
                            "detail": f"{len(kb_jobs)} 个知识库后台作业在运行",
                        }
                    )
            if blockers:
                return {"ok": False, "blockers": blockers}
            _QUIESCE.active = True
            return {"ok": True, "blockers": [], "quiesced": True}
        finally:
            mutation_lock.release()

    return router


__all__ = [
    "LocalDataQuiesceMiddleware",
    "build_local_data_router",
    "is_local_data_quiesced",
    "reset_local_data_quiesce",
]
