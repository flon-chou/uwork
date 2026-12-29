"""内核进程入口（python -m uwork_kernel.assembly.app 的 main 拆分；GUARDRAIL-16 拆文件）。

``build_app`` 装配留在 app.py；本模块只承载进程参数解析与 uvicorn 启动，
避免 app.py 贴线。``load_platform_public_key`` 同迁：消费方（app.py 装配段）
经本模块导入，环境变量协议不变。
"""

from __future__ import annotations

import argparse
import base64
import logging
import os
from pathlib import Path

import uvicorn

from uwork_kernel.platform import runtime_paths
from uwork_kernel.platform.crash_cleanup import start_background_maintenance
from uwork_kernel.platform.lifecycle import (
    KernelAlreadyRunning,
    KernelLock,
    acquire_account_lock,
    configure_kernel_logging,
    instance_id,
    start_parent_watchdog,
)
from uwork_kernel.platform.observability import install_kernel_exception_hooks

logger = logging.getLogger(__name__)


def load_platform_public_key() -> bytes | None:
    """读取平台公钥；缺失或非法时市场源拒装。"""
    raw = os.environ.get("UWORK_PLATFORM_PUBLIC_KEY")
    if not raw:
        return None
    try:
        key = base64.b64decode(raw, validate=True)
    except ValueError:
        return None
    return key if len(key) == 32 else None  # Ed25519 公钥定长 32 字节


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
    # 秘密仅驻内存：移出环境，避免被内核子进程（Bash/MCP/hooks/CLI）继承
    os.environ.pop("UWORK_KERNEL_SECRET", None)
    data_root = Path(runtime_paths.data_root())
    server_url = os.environ.get("UWORK_SERVER_URL", "http://127.0.0.1:8080")
    account_id = args.account or os.environ.get("UWORK_ACTIVE_ACCOUNT") or None
    log_path = configure_kernel_logging(account_id)
    install_kernel_exception_hooks(account_id)
    start_background_maintenance()
    lock: KernelLock | None = None
    try:
        if account_id is not None:  # 账号级单例锁（§11.8；引导运行时无账号无需互斥）
            try:
                lock = acquire_account_lock(account_id, args.port)
            except KernelAlreadyRunning as exc:
                logger.error(
                    "kernel.already_running pid=%s port=%s",
                    exc.holder.get("pid"), exc.holder.get("port"),
                )
                raise SystemExit(str(exc)) from None
        # 延迟导入避免 cli↔app 环（app.py 顶层导入本模块的 load_platform_public_key）
        from uwork_kernel.assembly.app import build_app

        server = uvicorn.Server(
            uvicorn.Config(
                build_app(data_root, secret, server_url=server_url, account_id=account_id,
                          kernel_base_url=f"http://{args.host}:{args.port}"),
                host=args.host,
                port=args.port,
                lifespan="on",
                log_config=None,  # 统一走根日志（持久滚动文件＋stderr）
                # 优雅关闭宽限：SSE 等活跃长连接任务须在宽限内结束，超时取消后退出，
                # 避免停内核时无限等待活跃连接（§11.8）
                timeout_graceful_shutdown=3,
            )
        )
        watching = start_parent_watchdog(lambda: setattr(server, "should_exit", True))
        logger.info(
            "kernel starting account=%s port=%s pid=%s instance=%s watch=%s log=%s",
            account_id or "bootstrap", args.port, os.getpid(), instance_id(),
            watching, log_path,
        )
        server.run()
        logger.info("kernel stopped account=%s port=%s", account_id or "bootstrap", args.port)
    finally:
        if lock is not None:
            lock.release()
