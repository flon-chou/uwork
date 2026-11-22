"""内核正式装配入口（Task 10；T03 单账号运行时：§3.2 底座整改计划）。

两种形态（account_id 参数区分）：
- 引导运行时（account_id=None）：只装配控制面代理 /v1/**（认证引导＋设备透传），
  官方业务执行面不开放；不创建任何账号共享官方库（bootstrap 库独立于 accounts/）。
- 账号运行时（account_id=活跃账号）：按账号根装配官方 create_app
  （storage=accounts/<account_id>/engine.db，workspace=同账号根）；票据校验
  绑定本运行时账号——官方业务面不接受其他账号票据（§3.2 单账号运行时）。

env：UWORK_KERNEL_SECRET（必需，主进程 spawn 注入）、UWORK_DATA_ROOT
（缺省 ~/.uwork-dev）、UWORK_SERVER_URL（缺省本机 8080）、
UWORK_ACTIVE_ACCOUNT（账号运行时的活跃账号，CLI --account 覆盖）。
"""

from __future__ import annotations

import argparse
import base64
import os
from pathlib import Path
from typing import Any

import uvicorn
from agentscope.app import create_app
from agentscope.app.message_bus import InMemoryMessageBus
from agentscope.app.storage import AsyncSQLAlchemyStorage
from agentscope.app.workspace_manager import LocalWorkspaceManager
from fastapi import FastAPI

from uwork_kernel import runtime_paths
from uwork_kernel.capability_assembly import (
    AssemblyInput,
    _default_org_fetch,
    _default_pref_get,
    _default_pref_put,
    build_enable_disable_router,
)
from uwork_kernel.db import init_databases
from uwork_kernel.device import build_device_router
from uwork_kernel.expert_api import build_experts_router
from uwork_kernel.expert_sync import ExpertSync
from uwork_kernel.identity import ticket_middleware_entry
from uwork_kernel.installer_api import (
    _default_org_policy_fetch,
    build_custom_router,
    build_installer_router,
)
from uwork_kernel.installer_core import CapabilityInstaller
from uwork_kernel.migration_import import build_migration_router
from uwork_kernel.proxy import account_ready_hook, build_proxy_router
from uwork_kernel.spaces import SpaceWorkspaceManager, build_spaces_router

BOOTSTRAP_DIR = "bootstrap"


def build_app(
    data_root: Path,
    secret: bytes,
    server_url: str = "http://127.0.0.1:8080",
    proxy_transport: Any = None,
    account_id: str | None = None,
) -> FastAPI:
    if account_id is None:
        # 引导运行时：独立 bootstrap 库（不与任何账号共享；登录后即弃）
        engine_db = data_root / BOOTSTRAP_DIR / "engine.db"
        official_account: str | None = None
        basedir = data_root / BOOTSTRAP_DIR
    else:
        account_dir = runtime_paths.account_dir(account_id)
        engine_db = account_dir / "engine.db"
        official_account = account_id
        basedir = account_dir
    engine_db.parent.mkdir(parents=True, exist_ok=True)
    skill_paths: list[str] | None = None
    if account_id is not None:
        init_databases(account_dir)  # 播种输入先于官方装配（表须就位）
        # T-b04：新工作区以 skill_paths=启用集播种（逐能力目录，不传全根 §3.2.1）
        skill_paths = [str(d) for d in AssemblyInput(
            data_root, account_dir).build()] or None
    app = create_app(
        storage=AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{engine_db}"),
        message_bus=InMemoryMessageBus(),
        workspace_manager=LocalWorkspaceManager(
            basedir=str(basedir), skill_paths=skill_paths),
        extra_middlewares=[ticket_middleware_entry(secret, expected_account=official_account)],
    )
    if account_id is not None:
        # 账号运行时：账号目录与双库随装配就位（不再依赖登录回调）
        init_databases(runtime_paths.account_dir(account_id))
    on_ready = account_ready_hook(runtime_paths.account_dir, init_databases)
    app.include_router(
        build_proxy_router(server_url, transport=proxy_transport, on_account_ready=on_ready)
    )
    app.include_router(build_device_router())
    if account_id is not None:
        # —— 泳道 a 产品路由挂接段（T-a01；§8.13 登记；跨泳道共享文件：只追加）——
        app.include_router(
            build_spaces_router(SpaceWorkspaceManager(account_dir))
        )
        # —— 泳道 b 产品路由挂接段（T-b01/T-b06；§3.18 登记；跨泳道共享文件：只追加）——
        app.include_router(
            build_installer_router(data_root, account_dir=account_dir)
        )
        app.include_router(
            build_custom_router(
                CapabilityInstaller(data_root, scope="account", account_dir=account_dir),
                org_policy_fetch=_default_org_policy_fetch(server_url),
                signing_secret=secret,
            )
        )
        # —— 泳道 b 迁移向导端点（T-b09；§3.18；只追加）——
        app.include_router(build_migration_router(data_root))
        # —— 泳道 b 专家域端点（T-b08；§4.9；只追加）——
        app.include_router(build_experts_router(
            ExpertSync(account_dir, data_root=data_root)))
        # —— 泳道 b 启停端点（T-b04；§3.18；只追加）——
        app.include_router(
            build_enable_disable_router(
                AssemblyInput(data_root, account_dir),
                pref_get=_default_pref_get(server_url),
                pref_put=_default_pref_put(server_url),
                org_fetch=_default_org_fetch(server_url),
            )
        )
    return app


def main() -> None:
    parser = argparse.ArgumentParser(description="UWork 内核正式装配服务")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument(
        "--account",
        default=None,
        help="活跃账号（账号运行时）；缺省为引导运行时（仅认证引导代理）",
    )
    args = parser.parse_args()
    secret_b64 = os.environ.get("UWORK_KERNEL_SECRET")
    if not secret_b64:
        raise SystemExit("UWORK_KERNEL_SECRET 未设置（主进程 spawn 注入）")
    secret = base64.b64decode(secret_b64)
    data_root = Path(runtime_paths.data_root())
    server_url = os.environ.get("UWORK_SERVER_URL", "http://127.0.0.1:8080")
    account_id = args.account or os.environ.get("UWORK_ACTIVE_ACCOUNT") or None
    uvicorn.Server(
        uvicorn.Config(
            build_app(data_root, secret, server_url=server_url, account_id=account_id),
            host=args.host,
            port=args.port,
            lifespan="on",
        )
    ).run()


if __name__ == "__main__":
    main()
