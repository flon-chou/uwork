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
from agentscope.app.message_bus import InMemoryMessageBus, MessageBusKeys
from agentscope.app.storage import AsyncSQLAlchemyStorage
from agentscope.app.workspace_manager import LocalWorkspaceManager
from fastapi import FastAPI

from uwork_kernel import runtime_paths
from uwork_kernel.db import init_databases
from uwork_kernel.device import build_device_router
from uwork_kernel.dream import DreamService, build_dream_router
from uwork_kernel.identity import ticket_middleware_entry
from uwork_kernel.interrupt import build_interrupt_router
from uwork_kernel.memory_registry import MemoryRegistry
from uwork_kernel.proxy import account_ready_hook, build_proxy_router
from uwork_kernel.space_policy import (
    PermissionModeWhitelistFilter,
    build_space_policy_factory,
)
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
        policy_factory = None
        spaces_manager: SpaceWorkspaceManager | None = None
    else:
        account_dir = runtime_paths.account_dir(account_id)
        engine_db = account_dir / "engine.db"
        official_account = account_id
        basedir = account_dir
        spaces_manager = SpaceWorkspaceManager(account_dir)
        # —— 泳道 a 中间件挂接段（T-a04；§8.4/§8.5；共享文件：只追加）——
        # 空间策略中间件工厂：按会话解析执行根与附加文件夹（None=不装配）
        policy_factory = build_space_policy_factory(spaces_manager.policy_inputs)
    engine_db.parent.mkdir(parents=True, exist_ok=True)
    message_bus = InMemoryMessageBus()
    app = create_app(
        storage=AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{engine_db}"),
        message_bus=message_bus,
        workspace_manager=LocalWorkspaceManager(basedir=str(basedir)),
        extra_middlewares=[ticket_middleware_entry(secret, expected_account=official_account)],
        extra_agent_middlewares=policy_factory,
    )
    if account_id is not None:
        # §8.5 L4 模式白名单：接口层拒绝 permission_mode=bypass（403）
        app.add_middleware(PermissionModeWhitelistFilter)
        # —— 泳道 a 挂接段（T-a05；§8.6 在途 409；共享文件：只追加）——
        # 官方会话锁探测：chat run 持锁期间迁移端点前置拒绝
        assert spaces_manager is not None  # 账号运行时必建（上文分支）

        async def _session_running(session_id: str) -> bool:
            return await message_bus.is_locked(
                MessageBusKeys.session_lock(session_id)
            )

        app.include_router(
            build_spaces_router(spaces_manager, is_session_running=_session_running)
        )
        # —— 泳道 a 挂接段（T-a06；§8.13 记忆/dream 端点；共享文件：只追加）——
        app.include_router(
            build_dream_router(
                DreamService(MemoryRegistry(account_dir)), spaces_manager
            )
        )
        # —— 泳道 a 挂接段（T-a07；§8.13 打断端点；共享文件：只追加）——
        app.include_router(build_interrupt_router(lambda _session_id: account_dir))
    if account_id is not None:
        # 账号运行时：账号目录与双库随装配就位（不再依赖登录回调）
        init_databases(runtime_paths.account_dir(account_id))
    on_ready = account_ready_hook(runtime_paths.account_dir, init_databases)
    app.include_router(
        build_proxy_router(server_url, transport=proxy_transport, on_account_ready=on_ready)
    )
    app.include_router(build_device_router())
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
