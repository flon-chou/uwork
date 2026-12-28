"""孤儿组件清单与确认清理端点（§3.9/§3.18；2026-12-28 插件标准化重构）。

孤儿判定：`origin=plugin_component` 且 `references_json` 为空（无 plugin/expert/direct
引用边）且用户未单独显式启用（状态表无 source='user' 的启用行）。清理不自动进行：
GET 列清单与磁盘占用；POST 须 confirmed=true 且执行前重扫，非孤儿拒。
"""

from __future__ import annotations

import asyncio
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.capability.custom import (
    CAPABILITY_CONFIRM_REQUIRED,
    CAPABILITY_CUSTOM_INVALID,
)
from uwork_kernel.capability.installed import list_installed_view
from uwork_kernel.capability.state import CapabilityStateStore
from uwork_kernel.installer.core import (
    CAPABILITY_NOT_INSTALLED,
    CapabilityInstaller,
    InstallError,
)


def orphan_candidates(
    installer: CapabilityInstaller, state: CapabilityStateStore | None
) -> list[dict[str, object]]:
    """当前 scope 下可清理的孤儿组件清单（含磁盘占用；只读）。"""
    explicit = state.explicitly_enabled_ids() if state is not None else set()
    orphans: list[dict[str, object]] = []
    for row in list_installed_view(installer):
        cid = str(row["capability_id"])
        if str(row["origin"]) != "plugin_component":
            continue
        refs = row.get("references")
        if isinstance(refs, list) and refs:
            continue
        if cid in explicit:
            continue
        directory = Path(str(row["directory"]))
        orphans.append({
            "capability_id": cid,
            "kind": str(row["kind"]),
            "version": str(row["version"]),
            "origin": str(row["origin"]),
            "size_bytes": _dir_size(directory),
            "directory": str(directory),
        })
    return orphans


def _dir_size(path: Path) -> int:
    if not path.is_dir():
        return 0
    total = 0
    for child in path.rglob("*"):
        try:
            if child.is_file():
                total += child.stat().st_size
        except OSError:
            continue
    return total


class CleanupPayload(BaseModel):
    """§3.18 POST /v1/capabilities/cleanup-orphans 请求体。"""

    capability_ids: list[str]
    confirmed: bool = False
    scope: str = "device"


def build_capability_cleanup_router(
    data_root: Path, *,
    account_dir: Path | None = None,
    state: CapabilityStateStore | None = None,
    mutation_lock: asyncio.Lock | None = None,
) -> APIRouter:
    """孤儿清理路由（与安装/卸载共享账号级变更锁）。"""
    installers: dict[str, CapabilityInstaller] = {
        "device": CapabilityInstaller(data_root, account_dir=account_dir)
    }
    if account_dir is not None:
        installers["account"] = CapabilityInstaller(
            data_root, scope="account", account_dir=account_dir)
    router = APIRouter()
    lock = mutation_lock if mutation_lock is not None else asyncio.Lock()

    def _installer(scope: str) -> CapabilityInstaller:
        installer = installers.get(scope)
        if installer is None:
            raise HTTPException(
                status_code=422, detail={"message": f"账号运行时未就绪，scope={scope}"})
        return installer

    @router.get("/v1/capabilities/orphans")
    def list_orphans(scope: str = "device") -> dict[str, object]:
        return {"orphans": orphan_candidates(_installer(scope), state)}

    @router.post("/v1/capabilities/cleanup-orphans")
    async def cleanup_orphans(payload: CleanupPayload) -> dict[str, object]:
        if not payload.confirmed:
            raise HTTPException(
                status_code=409,
                detail={"code": CAPABILITY_CONFIRM_REQUIRED,
                        "message": "孤儿清理须用户确认（confirmed=true）后执行"},
            )
        installer = _installer(payload.scope)
        async with lock:
            candidates = {
                str(item["capability_id"])
                for item in orphan_candidates(installer, state)
            }
            requested = list(dict.fromkeys(payload.capability_ids))
            invalid = [cid for cid in requested if cid not in candidates]
            if invalid:
                raise HTTPException(
                    status_code=422,
                    detail={"code": CAPABILITY_CUSTOM_INVALID,
                            "message": f"非孤儿组件不可清理：{','.join(invalid)}"},
                )
            cleaned: list[str] = []
            for cid in requested:
                try:
                    installer.uninstall(cid)
                except InstallError as exc:
                    raise HTTPException(
                        status_code=404 if exc.code == CAPABILITY_NOT_INSTALLED else 422,
                        detail={"code": exc.code, "message": exc.message},
                    ) from exc
                cleaned.append(cid)
        return {"cleaned": cleaned}

    return router
