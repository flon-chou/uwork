"""能力启停端点（§3.18：写本机状态表＋组织策略只读校验）；与安装/卸载共享账号级变更锁。

技能启停不做装配动作：下一轮按自持技能目录的有效集生效（§3.2.1）。
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from uwork_kernel.capability.assembly import (
    CAPABILITY_NOT_INSTALLED,
    CAPABILITY_POLICY_DENIED,
    AssemblyError,
    AssemblyInput,
    RuntimeAssembly,
    apply_enable_disable,
    set_enabled_local,
)
from uwork_kernel.capability.cli_runtime import CliRuntime, cli_spawn_scope
from uwork_kernel.capability.org import OrgFetch
from uwork_kernel.connector.launcher import SpawnTokenRegistry, launcher_command
from uwork_kernel.connector.secrets import ConnectorSecretStore

_STATUS_BY_CODE = {CAPABILITY_POLICY_DENIED: 403}


def build_enable_disable_router(
    assembly: AssemblyInput,
    *,
    org_fetch: OrgFetch | None = None,
    runtime: RuntimeAssembly | None = None,
    mutation_lock: asyncio.Lock | None = None,
) -> APIRouter:
    """M2：与安装/卸载共享变更锁，锁内复核再装配。"""
    router = APIRouter()
    lock = mutation_lock if mutation_lock is not None else asyncio.Lock()

    async def _handle(capability_id: str, request: Request, enable: bool,
                      space_id: str | None) -> dict[str, object]:
        token = request.headers.get("x-uwork-cloud-token", "")
        # M2：账号级变更锁——安装/启停/卸载串行；锁内复核启用集合与安装实体后装配
        async with lock:
            found = assembly.installed_capability(capability_id)
            if enable and found is None:
                # US-CLI-37：启用失败给具体原因（缺安装实体；缺凭证不算未安装）
                raise HTTPException(
                    status_code=404,
                    detail={
                        "code": CAPABILITY_NOT_INSTALLED,
                        "message": f"启用须先安装（缺安装实体）：{capability_id}",
                    },
                )
            try:
                set_enabled_local(
                    assembly, capability_id, enable, org_fetch=org_fetch, token=token,
                    space_id=space_id,
                )
            except AssemblyError as exc:
                raise HTTPException(
                    status_code=_STATUS_BY_CODE.get(exc.code, 422),
                    detail={"code": exc.code, "message": exc.message},
                ) from exc
            # 技能下一轮按自持目录有效集生效；连接器与插件变更触发连接器同步（§3.2.1/§3.2.2）
            return await apply_enable_disable(
                runtime, capability_id, enable, kind=found[0] if found else None)

    @router.post("/v1/capabilities/{capability_id}/enable")
    async def enable_capability(capability_id: str, request: Request,
                                space_id: str | None = None) -> dict[str, object]:
        return await _handle(capability_id, request, True, space_id)

    @router.post("/v1/capabilities/{capability_id}/disable")
    async def disable_capability(capability_id: str, request: Request,
                                 space_id: str | None = None) -> dict[str, object]:
        return await _handle(capability_id, request, False, space_id)

    return router


class CliSecretsPayload(BaseModel):
    """CLI 凭证推送载荷（全量映射；只含 key_ref→值）。"""

    secrets: dict[str, str] = {}


def build_cli_runtime_router(
    runtime: CliRuntime,
    store: ConnectorSecretStore,
    *,
    spawn_tokens: SpawnTokenRegistry | None = None,
    kernel_url: str | None = None,
) -> APIRouter:
    """CLI 注册表读取与凭证推送（§3.20.7；只接受已声明 key_ref，零回显）。"""
    router = APIRouter()

    @router.get("/v1/capabilities/cli")
    def get_cli_registry() -> dict[str, object]:
        runtime.refresh()
        body = runtime.registry()
        if spawn_tokens is not None and kernel_url:
            scopes: set[str] = set()
            for entry in body["entries"]:
                scope = cli_spawn_scope(
                    str(entry["plugin_id"]), str(entry["component_path"]))
                scopes.add(scope)
                entry["spawn_token"] = spawn_tokens.issue_cli(scope)
            spawn_tokens.sync_cli_scopes(scopes)
            command, base = launcher_command()
            body["launch"] = {
                "kernel_url": kernel_url,
                "command": [command, *base],
            }
        return body

    @router.get("/v1/cli-secrets")
    def list_cli_declarations() -> dict[str, object]:
        return {"components": runtime.declarations()}

    @router.put("/v1/cli-secrets")
    @router.post("/v1/cli-secrets")
    def push_cli_secrets(payload: CliSecretsPayload) -> dict[str, object]:
        declared = runtime.declared_key_refs()
        accepted = {
            ref: value for ref, value in payload.secrets.items()
            if ref in declared and value != ""
        }
        stored = store.replace(accepted)
        runtime.refresh()
        if spawn_tokens is not None:
            spawn_tokens.sync_cli_scopes({
                cli_spawn_scope(str(entry["plugin_id"]), str(entry["component_path"]))
                for entry in runtime.registry()["entries"]
            })
        return {"status": "ok", "stored": stored}

    return router
