"""专家域 HTTP 面与云端通道默认实现（T-b08；§4.9 内核本地端点＋云端端点直用）。

expert_sync 触 P-1 400 行上限拆出：端点层（GET /v1/experts、install/uninstall/
purge、POST /v1/experts/version-check）与默认 httpx 云端通道（detail 带
If-None-Match／version-check 批量／制品下载）在此；同步器本体在 expert_sync。
"""

from __future__ import annotations

from collections.abc import Callable

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from uwork_kernel.expert.sync import (
    CAPABILITY_NOT_INSTALLED,
    CONNECTOR_AUTHORIZATION_MISSING,
    EXPERT_DEFINITION_CONFLICT,
    EXPERT_NOT_FOUND,
    EXPERT_SYNC_FAILED,
    ExpertSync,
    ExpertSyncError,
)
from uwork_kernel.platform.observability import outbound_trace_headers

CloudDetail = Callable[[str, str | None], tuple[int, dict[str, object], str]]
CloudVersionCheck = Callable[[list[dict[str, object]]], list[dict[str, object]]]
# H-2：市场补装随制品回签名（x-uwork-signature 头，base64；缺失/非法＝None）
CloudArchive = Callable[[dict[str, object]], tuple[bytes, bytes | None]]


def _as_int(value: object) -> int:
    return value if isinstance(value, int) else 0


def _default_detail(server_url: str) -> CloudDetail:
    def detail(expert_id: str, etag: str | None,
    ) -> tuple[int, dict[str, object], str]:
        import httpx

        headers = {"If-None-Match": etag} if etag else {}
        headers.update(outbound_trace_headers())
        response = httpx.get(f"{server_url}/api/v1/experts/{expert_id}/detail",
                             headers=headers, trust_env=False, timeout=15)
        new_etag = response.headers.get("etag", "")
        body: dict[str, object] = {}
        if response.status_code != 304 and response.content:
            body = dict(response.json())
        return response.status_code, body, new_etag

    return detail


def _default_version_check(server_url: str) -> CloudVersionCheck:
    def check(pairs: list[dict[str, object]]) -> list[dict[str, object]]:
        import httpx

        response = httpx.post(f"{server_url}/api/v1/experts/version-check",
                              json=pairs, headers=outbound_trace_headers(),
                              trust_env=False, timeout=15)
        if response.status_code != 200:
            raise OSError(f"version-check 失败：{response.status_code}")
        return list(response.json())

    return check


def _default_archive(server_url: str, bearer: str) -> CloudArchive:
    def archive(binding: dict[str, object]) -> tuple[bytes, bytes | None]:
        import base64

        import httpx

        cid = str(binding["capability_id"])
        version = str(binding.get("compat_range", "1.0.0")).lstrip(">=~^")
        response = httpx.get(
            f"{server_url}/api/v1/capabilities/{cid}/versions/{version}/archive",
            headers={"Authorization": bearer, **outbound_trace_headers()},
            trust_env=False, timeout=60)
        if response.status_code != 200:
            raise OSError(f"制品下载失败：{response.status_code}")
        raw = response.headers.get("x-uwork-signature", "")
        try:  # 非法 base64 视同未提供（阶段机 fail-closed 拒，不虚构通过）
            signature = base64.b64decode(raw, validate=True) if raw else None
        except ValueError:
            signature = None
        return response.content, signature

    return archive


class VersionCheckPayload(BaseModel):
    pairs: list[dict[str, object]]


def build_experts_router(sync: ExpertSync) -> APIRouter:
    """专家域内核本地端点（§4.9：GET /v1/experts、install/uninstall/purge、
    POST /v1/experts/version-check）。"""

    router = APIRouter()
    codes = {EXPERT_SYNC_FAILED: 503, EXPERT_NOT_FOUND: 404,
             EXPERT_DEFINITION_CONFLICT: 409,
             CONNECTOR_AUTHORIZATION_MISSING: 403,
             CAPABILITY_NOT_INSTALLED: 409}

    def _raise(exc: ExpertSyncError) -> None:
        raise HTTPException(status_code=codes.get(exc.code, 422),
                            detail={"code": exc.code,
                                    "message": exc.message}) from exc

    @router.get("/v1/experts")
    def list_experts() -> dict[str, object]:
        return {"experts": sync.list_installed()}

    @router.post("/v1/experts/{expert_id}/install")
    def install_expert(expert_id: str) -> dict[str, object]:
        try:
            report = sync.install(expert_id)
        except ExpertSyncError as exc:
            _raise(exc)
        return {"expert_id": report.expert_id,
                "definition_version": report.definition_version,
                "status": report.status, "backfilled": report.backfilled,
                "authorization_statuses": report.authorization_statuses}

    @router.post("/v1/experts/{expert_id}/uninstall")
    def uninstall_expert(expert_id: str) -> dict[str, object]:
        try:
            sync.uninstall(expert_id)
        except ExpertSyncError as exc:
            _raise(exc)
        return {"expert_id": expert_id, "status": "disabled"}

    @router.post("/v1/experts/{expert_id}/purge")
    def purge_expert(expert_id: str) -> dict[str, object]:
        sync.purge(expert_id)
        return {"expert_id": expert_id, "purged": True}

    @router.post("/v1/experts/version-check")
    async def version_check(payload: VersionCheckPayload,
                            request: Request) -> dict[str, object]:
        try:
            changes = sync.check_versions(
                [(str(item["expert_id"]), _as_int(item["definition_version"]))
                 for item in payload.pairs])
        except ExpertSyncError as exc:
            _raise(exc)
        return {"changes": changes}

    return router
