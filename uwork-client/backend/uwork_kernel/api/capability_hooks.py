"""hooks 只读读面端点（§3.18/§3.20.8 G2）：投影 hooks_registry 单源，无写面。"""

from __future__ import annotations

from fastapi import APIRouter

from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.hooks_overview import hooks_overview


def build_hooks_router(assembly: AssemblyInput | None) -> APIRouter:
    """GET /v1/capabilities/hooks（零命令/参数/正文；绑定启停走既有 enable/disable）。"""
    router = APIRouter()

    @router.get("/v1/capabilities/hooks")
    def get_hooks() -> dict[str, object]:
        return hooks_overview(assembly)

    return router
