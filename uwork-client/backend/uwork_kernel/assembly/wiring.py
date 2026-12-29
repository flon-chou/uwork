"""能力域路由注册（GUARDRAIL-16 自 app.py 拆出；行为与接线顺序不变）。"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI

from uwork_kernel.api.capabilities import (
    build_cli_runtime_router,
    build_enable_disable_router,
)
from uwork_kernel.api.capability_cleanup import build_capability_cleanup_router
from uwork_kernel.api.capability_hooks import build_hooks_router
from uwork_kernel.api.connector_secrets import build_connector_secrets_router
from uwork_kernel.api.custom import build_custom_router
from uwork_kernel.api.expert import build_experts_router
from uwork_kernel.api.installer import build_installer_router
from uwork_kernel.api.local_data import build_local_data_router
from uwork_kernel.api.spawn_env import (
    build_cli_spawn_env_router,
    build_spawn_env_router,
)
from uwork_kernel.assembly.cli import load_platform_public_key
from uwork_kernel.capability.assembly import AssemblyInput, RuntimeAssembly
from uwork_kernel.capability.cli_runtime import CliRuntime
from uwork_kernel.capability.hooks_dispatch import shutdown_hooks
from uwork_kernel.capability.org import OrgFetch
from uwork_kernel.connector.launcher import LauncherFactory, SpawnEnvDenied
from uwork_kernel.connector.runtime import ConnectorRuntime
from uwork_kernel.connector.secrets import ConnectorSecretStore
from uwork_kernel.connector.sync import connector_refresh
from uwork_kernel.expert.sync import ExpertSync
from uwork_kernel.installer.core import CapabilityInstaller
from uwork_kernel.installer.recover import reconcile
from uwork_kernel.platform.runtime_auth import RuntimeAuthState


def _reconcile_before_install(data_root: Path, account_dir: Path) -> None:
    """安装前对账（§3.7）：对账结论由恢复/outbox 消费，此处只触发。"""
    reconcile(data_root, account_dir)


def _bind_hooks_shutdown(app: FastAPI) -> None:
    """退出时 abort＋join 后台 async hook 任务（链式 lifespan，不阻断官方收尾）。"""
    official_lifespan = app.router.lifespan_context

    @asynccontextmanager
    async def chained(fa_app: FastAPI) -> AsyncGenerator[None, None]:
        async with official_lifespan(fa_app):
            try:
                yield
            finally:
                await shutdown_hooks()

    app.router.lifespan_context = chained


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
    org_fetch: OrgFetch,
    kb_jobs_provider: Any | None = None,
    cli_runtime: CliRuntime | None = None,
    cli_secret_store: ConnectorSecretStore | None = None,
) -> None:
    """安装/自定义/迁移/专家/凭证/启停路由：账号级变更锁共享（M2）。"""
    platform_public_key = load_platform_public_key()
    mutation_lock = asyncio.Lock()
    app.include_router(build_installer_router(
        data_root,
        account_dir=account_dir,
        platform_public_key=platform_public_key,
        state=assembly_input.state,
        runtime=runtime_assembly,
        mutation_lock=mutation_lock,
    ))
    app.include_router(build_capability_cleanup_router(
        data_root, account_dir=account_dir, state=assembly_input.state,
        mutation_lock=mutation_lock))
    app.include_router(build_hooks_router(
        assembly_input, account_id=account_dir.name, mutation_lock=mutation_lock))
    _bind_hooks_shutdown(app)
    app.include_router(build_custom_router(
        CapabilityInstaller(
            data_root, scope="account", account_dir=account_dir,
            # 与市场安装同编排：安装前对账（§3.7）＋本机状态表＋账号级变更锁
            before_install=lambda: _reconcile_before_install(data_root, account_dir),
        ),
        signing_secret=secret,
        state=assembly_input.state, mutation_lock=mutation_lock))
    expert_sync = ExpertSync(account_dir, data_root=data_root,
                             platform_public_key=platform_public_key)
    app.include_router(build_experts_router(expert_sync))
    # 本地数据清理面（§11.18.7）：与安装/恢复读同一份占用事实
    app.include_router(build_local_data_router(
        account_dir, mutation_lock, kb_jobs_provider=kb_jobs_provider,
        data_root=data_root))
    app.include_router(build_connector_secrets_router(
        secrets_store, connector_dirs=assembly_input.connector_dirs,
        on_changed=connector_refresh(connectors, assembly_input.connector_dirs,
                                     lock=mutation_lock),
        stdio_injectable=launcher is not None))
    if launcher is not None:  # §3.18 stdio spawn-env 间接层（票据门由壳层收口）
        assert connectors is not None

        app.include_router(build_spawn_env_router(
            spawn_tokens, spawn_payload=connectors.spawn_payload))
        if cli_runtime is not None:
            def cli_spawn_payload(scope_id: str) -> dict[str, object]:
                cli_body = cli_runtime.spawn_payload(scope_id)
                if cli_body is None:
                    raise SpawnEnvDenied("CLI 不可用或已停用")
                return cli_body

            app.include_router(build_cli_spawn_env_router(
                spawn_tokens, spawn_payload=cli_spawn_payload))
    app.include_router(build_enable_disable_router(
        assembly_input, org_fetch=org_fetch, runtime=runtime_assembly,
        mutation_lock=mutation_lock))
    if cli_runtime is not None and cli_secret_store is not None:
        app.include_router(build_cli_runtime_router(
            cli_runtime, cli_secret_store,
            spawn_tokens=spawn_tokens if launcher is not None else None,
            kernel_url=launcher.kernel_url if launcher is not None else None))
