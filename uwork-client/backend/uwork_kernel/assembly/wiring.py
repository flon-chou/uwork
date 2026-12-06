"""能力域路由注册（GUARDRAIL-16 自 app.py 拆出；行为与接线顺序不变）。"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from fastapi import FastAPI

from uwork_kernel.api.capabilities import build_enable_disable_router
from uwork_kernel.api.connector_secrets import build_connector_secrets_router
from uwork_kernel.api.custom import (
    _default_org_policy_fetch,
    build_custom_router,
)
from uwork_kernel.api.expert import build_experts_router
from uwork_kernel.api.installer import build_installer_router
from uwork_kernel.api.migration import build_migration_router
from uwork_kernel.api.spawn_env import build_spawn_env_router
from uwork_kernel.assembly.cli import load_platform_public_key
from uwork_kernel.capability.assembly import AssemblyInput, RuntimeAssembly
from uwork_kernel.capability.prefs import OrgFetch, PrefGet, PrefPut
from uwork_kernel.connector.launcher import LauncherFactory
from uwork_kernel.connector.runtime import ConnectorRuntime, connector_refresh
from uwork_kernel.connector.secrets import ConnectorSecretStore
from uwork_kernel.expert.sync import ExpertSync
from uwork_kernel.installer.core import CapabilityInstaller
from uwork_kernel.platform.runtime_auth import RuntimeAuthState


def register_capability_routers(
    app: FastAPI,
    *,
    data_root: Path,
    account_dir: Path,
    assembly_input: AssemblyInput,
    runtime_assembly: RuntimeAssembly | None,
    connectors: ConnectorRuntime | None,
    secrets_store: ConnectorSecretStore,
    launcher: LauncherFactory | None,
    spawn_tokens: Any,
    server_url: str,
    secret: bytes,
    auth_state: RuntimeAuthState,
    pref_get: PrefGet,
    pref_put: PrefPut,
    org_fetch: OrgFetch,
) -> None:
    """安装/自定义/迁移/专家/凭证/启停路由：账号级变更锁共享（M2）。"""
    platform_public_key = load_platform_public_key()
    mutation_lock = asyncio.Lock()
    app.include_router(build_installer_router(
        data_root,
        account_dir=account_dir,
        platform_public_key=platform_public_key,
        enabled_ids=assembly_input.enabled_ids,
        runtime=runtime_assembly,
        pref_get=pref_get,
        pref_put=pref_put,
        token_provider=lambda: auth_state.authorization() or "",
        mutation_lock=mutation_lock,
    ))
    app.include_router(build_custom_router(
        CapabilityInstaller(data_root, scope="account", account_dir=account_dir),
        org_policy_fetch=_default_org_policy_fetch(server_url), signing_secret=secret))
    app.include_router(build_migration_router(data_root))
    expert_sync = ExpertSync(account_dir, data_root=data_root,
                             platform_public_key=platform_public_key)
    app.include_router(build_experts_router(expert_sync))
    app.include_router(build_connector_secrets_router(
        secrets_store, connector_dirs=assembly_input.connector_dirs,
        on_changed=connector_refresh(connectors, assembly_input.connector_dirs,
                                     lock=mutation_lock),
        stdio_injectable=launcher is not None))
    if launcher is not None:  # §3.18 stdio spawn-env 间接层（票据门由壳层收口）
        assert connectors is not None
        app.include_router(build_spawn_env_router(
            spawn_tokens, spawn_payload=connectors.spawn_payload))
    app.include_router(build_enable_disable_router(
        assembly_input, pref_get=pref_get, pref_put=pref_put,
        org_fetch=org_fetch, runtime=runtime_assembly,
        mutation_lock=mutation_lock))
