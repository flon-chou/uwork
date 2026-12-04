"""能力安装域 HTTP 面（T-b01；§3.18 内核本地端点登记）。

installer_core 触 P-1 单文件 400 行上限后按裁定拆出：端点层与只读视图在此，
阶段机/切换留在 installer_core。基座端点：GET /v1/capabilities、POST
/v1/capabilities/install、POST /v1/capabilities/{id}/uninstall、GET
/v1/capabilities/operations（enable/disable 随 T-b04、custom 随 T-b06、
migration 随 T-b09 扩展本路由）。制品下载由客户端主进程编排入数据根
cache/ 后交内核（§3.18 语义的实现分工）。2026-12-02 D11：安装成功即按启用
清单增量装配；卸载前给出 references 影响面，卸载后撤销装配并收敛启用偏好。
C7（2026-12-04）：新增已安装详情端点，内容一律读本地安装目录，不依赖云端可达。
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import sqlite3
from collections.abc import Callable
from pathlib import Path
from typing import NoReturn

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from uwork_kernel.capability_assembly import RuntimeAssembly, skill_name_of
from uwork_kernel.capability_prefs import PrefGet, PrefPut
from uwork_kernel.custom_capability import (
    CAPABILITY_AGENT_CONFIRM_REQUIRED,
    CAPABILITY_CUSTOM_INVALID,
    CAPABILITY_CUSTOM_SCAN_REJECTED,
    CAPABILITY_POLICY_DENIED,
    CustomCapabilityError,
    CustomCapabilityManager,
    OrgPolicyFetch,
)
from uwork_kernel.installed_meta import (
    CAPABILITY_REFERENCE_UNAVAILABLE,
    installed_detail_view,
    installed_display_meta,
)
from uwork_kernel.installer_core import (
    CAPABILITY_ARCHIVE_LOCATION_INVALID,
    CAPABILITY_INSTALL_SWITCH_FAILED,
    CAPABILITY_NOT_INSTALLED,
    CAPABILITY_OPERATION_IN_PROGRESS,
    CAPABILITY_SAME_VERSION,
    CapabilityInstaller,
    InstallError,
)
from uwork_kernel.installer_guard import (
    CAPABILITY_MANIFEST_INVALID,
    CAPABILITY_SIGNATURE_REQUIRED,
)
from uwork_kernel.installer_recover import reconcile
from uwork_kernel.installer_views import (
    converge_enabled,
    list_operations_view,
    uninstall_impact_view,
)


class InstallPayload(BaseModel):
    """§3.18 install 请求体（signature?：marketplace 源必填，H-2 裁定）。"""

    capability_id: str
    version: str | None = None
    archive_path: str
    archive_sha256: str | None = None
    signature: str | None = None  # Ed25519 签名 base64（市场源必填）
    origin: str = "marketplace"
    scope: str = "device"


_STATUS_BY_CODE: dict[str, int] = {
    CAPABILITY_SAME_VERSION: 409,
    CAPABILITY_OPERATION_IN_PROGRESS: 409,
    CAPABILITY_NOT_INSTALLED: 404,
    CAPABILITY_ARCHIVE_LOCATION_INVALID: 422,
    CAPABILITY_SIGNATURE_REQUIRED: 422,
    CAPABILITY_INSTALL_SWITCH_FAILED: 500,
    CAPABILITY_REFERENCE_UNAVAILABLE: 409,  # C7 详情：安装实体不可用（§3.9 登记码复用）
}


def _raise_install_error(exc: InstallError) -> NoReturn:
    raise HTTPException(
        status_code=_STATUS_BY_CODE.get(exc.code, 422),
        detail={"code": exc.code, "message": exc.message},
    ) from exc


def list_installed_view(installer: CapabilityInstaller) -> list[dict[str, object]]:
    """本地安装清单视图（§3.18 GET /v1/capabilities）。"""
    with contextlib.closing(installer.db_connect()) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT capability_id, kind, version, origin, status, directory,"
            " archive_sha256, conflict, links_json, references_json, installed_at"
            " FROM business_capability_install"
            " WHERE scope=? AND status!='uninstalled' AND deleted_at IS NULL"
            " ORDER BY installed_at",
            (installer.scope,),
        ).fetchall()
    return [
        {
            **{k: str(r[k]) for k in (
                "capability_id", "kind", "version", "origin", "status",
                "archive_sha256", "installed_at")},
            "directory": str(installer.base_dir / str(r["directory"])),
            "conflict": r["conflict"],
            "links": json.loads(str(r["links_json"])),
            "references": json.loads(str(r["references_json"])),
            **installed_display_meta(  # C8：展示名与摘要（读盘失败仅字段缺省，不阻断列表）
                installer.base_dir / str(r["directory"]),
                capability_id=str(r["capability_id"]), kind=str(r["kind"]),
                version=str(r["version"])),
        }
        for r in rows
    ]


async def _removal_metadata(
        installer: CapabilityInstaller, capability_id: str) -> dict[str, object]:
    """M1：卸载前保存元数据（kind/目录/技能名；实体删除后据此强制撤销副本）。"""
    row = next((item for item in list_installed_view(installer)
                if str(item["capability_id"]) == capability_id), None)
    if row is None:
        raise InstallError(CAPABILITY_NOT_INSTALLED, f"能力未安装：{capability_id}")
    directory = str(row["directory"])
    kind = str(row["kind"])
    skill_name = None
    if kind == "skill" and Path(directory).is_dir():
        skill_name = await skill_name_of(Path(directory))
    return {"kind": kind, "directory": directory, "skill_name": skill_name}


async def _revoke_removed(
        runtime: RuntimeAssembly, capability_id: str,
        metadata: dict[str, object]) -> dict[str, object]:
    """M1：卸载后按元数据强制撤销；失败重试一次，仍失败如实上报（不静默成功）。"""

    async def revoke() -> dict[str, object]:
        return await runtime.apply_disabled(
            capability_id,
            kind=str(metadata["kind"]),
            directory=str(metadata["directory"]),
            skill_name=(str(metadata["skill_name"])
                        if metadata["skill_name"] is not None else None),
        )

    try:
        return await revoke()
    except Exception:
        try:
            return await revoke()  # remove_skill 幂等：重试一次
        except Exception as retry_error:
            return {"revoked": [], "errors": [{
                "capability_id": capability_id,
                "message": f"卸载后撤销失败（已重试）：{retry_error}"}]}


def build_installer_router(
    data_root: Path,
    *,
    account_dir: Path | None = None,
    platform_public_key: bytes | None = None,
    before_install: Callable[[], None] | None = None,
    enabled_ids: Callable[[], list[str]] | None = None,
    runtime: RuntimeAssembly | None = None,
    pref_get: PrefGet | None = None,
    pref_put: PrefPut | None = None,
    token_provider: Callable[[], str] | None = None,
    mutation_lock: asyncio.Lock | None = None,
) -> APIRouter:
    """泳道 b 能力安装路由（§3.18 登记；账号运行时挂接，票据鉴权复用壳层）。

    M2：安装/卸载与启停共享账号级变更锁（app 注入同一把），锁内复核启用集合再装配。
    """

    if before_install is None:
        def before_install() -> None:  # §3.7：每次安装前对账（默认接线；M-5 双库）
            reconcile(data_root, account_dir)

    installers: dict[str, CapabilityInstaller] = {
        "device": CapabilityInstaller(
            data_root, platform_public_key=platform_public_key, before_install=before_install
        )
    }
    if account_dir is not None:
        installers["account"] = CapabilityInstaller(
            data_root,
            scope="account",
            account_dir=account_dir,
            platform_public_key=platform_public_key,
            before_install=before_install,
        )
    router = APIRouter()
    lock = mutation_lock if mutation_lock is not None else asyncio.Lock()

    def _installer(scope: str) -> CapabilityInstaller:
        installer = installers.get(scope)
        if installer is None:
            raise HTTPException(
                status_code=422, detail={"message": f"账号运行时未就绪，scope={scope}"}
            )
        return installer

    def _validated_archive(payload: InstallPayload) -> Path:
        # 制品路径白名单：仅数据根 cache/ 内（§1.4 cache 属性；防任意路径安装）
        cache_root = (data_root / "cache").resolve()
        archive = Path(payload.archive_path).resolve()
        if cache_root not in archive.parents:
            raise InstallError(
                CAPABILITY_ARCHIVE_LOCATION_INVALID,
                f"制品路径须位于数据根 cache/ 内：{payload.archive_path}",
            )
        return archive

    def _signature_of(payload: InstallPayload) -> bytes | None:
        # H-2：marketplace 源必带 signature（base64；非法 base64 按缺签拒）
        if payload.signature is None:
            return None
        try:
            return base64.b64decode(payload.signature, validate=True)
        except ValueError:
            raise InstallError(
                CAPABILITY_SIGNATURE_REQUIRED, "制品签名不是合法 base64") from None

    @router.get("/v1/capabilities")
    def list_capabilities(scope: str = "device") -> dict[str, object]:
        rows = list_installed_view(_installer(scope))
        enabled = set(enabled_ids()) if enabled_ids is not None else set()
        for row in rows:
            row["enabled"] = str(row["capability_id"]) in enabled
        return {"capabilities": rows}

    @router.post("/v1/capabilities/install")
    async def install_capability(payload: InstallPayload) -> dict[str, object]:
        # M2：账号级变更锁——与启停/卸载串行；锁内复核启用集合再装配
        async with lock:
            try:
                archive = _validated_archive(payload)
                result = _installer(payload.scope).install(
                    archive,
                    payload.capability_id,
                    payload.origin,
                    expected_sha256=payload.archive_sha256,
                    signature=_signature_of(payload),
                )
                if payload.version is not None and payload.version != result.version:
                    raise InstallError(
                        CAPABILITY_MANIFEST_INVALID,
                        f"制品版本与请求不符：{result.version}≠{payload.version}",
                    )
            except InstallError as exc:
                _raise_install_error(exc)
            # D11：已启用能力安装成功即注入既有工作区（下一轮生效；失败逐项上报）
            assembly: dict[str, object] = {}
            if runtime is not None and result.capability_id in set(
                    enabled_ids() if enabled_ids is not None else []):
                assembly = await runtime.apply_enabled(result.capability_id)
            return {
                "install_id": result.install_id,
                "capability_id": result.capability_id,
                "kind": result.kind,
                "version": result.version,
                "origin": result.origin,
                "status": result.status,
                "directory": result.directory,
                "archive_sha256": result.archive_sha256,
                "assembly": assembly,
            }

    @router.post("/v1/capabilities/{capability_id}/uninstall")
    async def uninstall_capability(capability_id: str, request: Request,
                                   scope: str = "device") -> dict[str, object]:
        installer = _installer(scope)
        async with lock:
            try:
                impact = uninstall_impact_view(installer, capability_id)  # 卸载前校验影响面
                # M1：卸载前保存元数据（实体删除后按元数据强制撤销已装配副本）
                metadata = await _removal_metadata(installer, capability_id)
                result = installer.uninstall(capability_id)
            except InstallError as exc:
                _raise_install_error(exc)
            assembly: dict[str, object] = {}
            if runtime is not None:
                assembly = await _revoke_removed(runtime, capability_id, metadata)
            preference: dict[str, object] = {}
            if account_dir is not None:
                cloud_token = request.headers.get("x-uwork-cloud-token", "") or (
                    token_provider() if token_provider is not None else "")
                preference = converge_enabled(
                    account_dir, capability_id, pref_get=pref_get, pref_put=pref_put,
                    token=cloud_token)
            return {
                "install_id": result.install_id,
                "capability_id": result.capability_id,
                "status": result.status,
                "impact": impact,
                "assembly": assembly,
                "preference": preference,
            }

    @router.get("/v1/capabilities/operations")
    def list_operations(scope: str = "device") -> dict[str, object]:
        return {"operations": list_operations_view(_installer(scope))}

    @router.get("/v1/capabilities/{capability_id}/detail")
    def capability_detail(capability_id: str, scope: str = "device") -> dict[str, object]:
        """C7：已安装详情（事实＋入口内容＋凭证键态＋组件；读本地安装目录）。"""
        try:
            return installed_detail_view(_installer(scope), capability_id)
        except InstallError as exc:
            _raise_install_error(exc)

    return router


# —— T-b06：自定义能力端点（§3.18 POST /v1/capabilities/custom；扩展本路由） ——


def _default_org_policy_fetch(server_url: str) -> OrgPolicyFetch:
    """内核层策略核验：以调用方令牌经控制面读 /me/organization（不自报可信）。"""

    def fetch(token: str) -> dict[str, object] | None:
        import httpx

        try:
            resp = httpx.get(
                f"{server_url}/api/v1/me/organization",
                headers={"Authorization": token},
                trust_env=False, timeout=10,
            )
        except httpx.HTTPError:
            raise CustomCapabilityError(
                CAPABILITY_POLICY_DENIED, "组织策略核验不可达，请联网后重试") from None
        if resp.status_code == 200:
            value: dict[str, object] | None = resp.json()
            return value
        if resp.status_code == 404:  # 无组织归属（§3.11.1：无上下文跳过判定）
            return None
        raise CustomCapabilityError(
            CAPABILITY_POLICY_DENIED, f"组织策略核验失败：{resp.status_code}")

    return fetch


class CustomPayload(BaseModel):
    """§3.18 POST /v1/capabilities/custom 请求体（语义回写见同节）。"""

    kind: str
    payload: dict[str, object]
    origin: str = "custom"
    confirmed: bool = False
    method: str = "form"


_CUSTOM_STATUS_BY_CODE: dict[str, int] = {
    CAPABILITY_POLICY_DENIED: 403,
    CAPABILITY_AGENT_CONFIRM_REQUIRED: 409,
    CAPABILITY_CUSTOM_INVALID: 422,
    CAPABILITY_CUSTOM_SCAN_REJECTED: 422,
    CAPABILITY_MANIFEST_INVALID: 422,
    CAPABILITY_NOT_INSTALLED: 404,
}


def build_custom_router(installer: CapabilityInstaller, *,
                        org_policy_fetch: OrgPolicyFetch | None = None,
                        signing_secret: bytes = b"",
                        ) -> APIRouter:
    """自定义能力路由（§3.18 custom 端点；账号运行时挂接）。

    内核层策略核验令牌取 ``x-uwork-cloud-token`` 请求头（渲染层经 preload
    白名单透传云端会话令牌；内核以之向控制面核验，不信任自报策略）。
    """
    manager = CustomCapabilityManager(
        installer, org_policy_fetch=org_policy_fetch, signing_secret=signing_secret)
    router = APIRouter()

    @router.post("/v1/capabilities/custom")
    async def create_custom(payload: CustomPayload,
                            request: Request) -> dict[str, object]:
        token = request.headers.get("x-uwork-cloud-token", "")
        try:
            result = manager.create_custom(
                payload.payload, payload.origin, confirmed=payload.confirmed,
                method=payload.method, cloud_token=token)
        except CustomCapabilityError as exc:
            raise HTTPException(
                status_code=_CUSTOM_STATUS_BY_CODE.get(exc.code, 422),
                detail={"code": exc.code, "message": exc.message}) from exc
        return {"capability_id": result.capability_id, "kind": result.kind,
                "version": result.version, "origin": result.origin,
                "directory": result.directory}

    return router
