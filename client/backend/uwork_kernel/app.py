"""内核正式装配入口（Task 10；替换阶段 0 空跑载体 emptyrun）。

装配链：官方 create_app（extra_middlewares 挂票据中间件，OFFICIAL-01）＋
产品控制面代理路由 /v1/**。env：UWORK_KERNEL_SECRET（必需，主进程 spawn
注入）、UWORK_DATA_ROOT（缺省 ~/.uwork-dev）、UWORK_SERVER_URL（缺省本机
8080）。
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
from uwork_kernel.db import init_databases
from uwork_kernel.device import build_device_router
from uwork_kernel.identity import ticket_middleware_entry
from uwork_kernel.proxy import account_ready_hook, build_proxy_router


def build_app(
    data_root: Path,
    secret: bytes,
    server_url: str = "http://127.0.0.1:8080",
    proxy_transport: Any = None,
) -> FastAPI:
    engine_db = data_root / "engine.db"
    app = create_app(
        storage=AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{engine_db}"),
        message_bus=InMemoryMessageBus(),
        workspace_manager=LocalWorkspaceManager(basedir=str(data_root)),
        extra_middlewares=[ticket_middleware_entry(secret)],
    )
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
    args = parser.parse_args()
    secret_b64 = os.environ.get("UWORK_KERNEL_SECRET")
    if not secret_b64:
        raise SystemExit("UWORK_KERNEL_SECRET 未设置（主进程 spawn 注入）")
    secret = base64.b64decode(secret_b64)
    data_root = Path(runtime_paths.data_root())
    server_url = os.environ.get("UWORK_SERVER_URL", "http://127.0.0.1:8080")
    uvicorn.Server(
        uvicorn.Config(
            build_app(data_root, secret, server_url=server_url),
            host=args.host,
            port=args.port,
            lifespan="on",
        )
    ).run()


if __name__ == "__main__":
    main()
