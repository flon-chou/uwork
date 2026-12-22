"""内核进程生命周期（§11.8 重建）：账号单例锁、父存活看门狗、持久滚动日志。

- 账号单例锁：pidfile＋进程标识（启动墙钟）双要素，活持有者拒绝重复服务
  （``KERNEL_ALREADY_RUNNING``，启动边界 fail-closed）；stale 持有者保守接管。
- 父存活看门狗：主进程 spawn 时持有一条 stdin pipe；EOF（父崩溃/强退/dev
  重载）即优雅退出。macOS 无 PDEATHSIG，pipe-EOF 为可移植模式。
- 持久滚动日志：``logs/kernel-<account>.log``（零正文：只记账号/端口/事件与
  脱敏元数据，不写会话正文、提示词或凭据）。
"""

from __future__ import annotations

import json
import logging
import os
import subprocess
import sys
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Final

from uwork_kernel.platform import runtime_paths
from uwork_kernel.platform.observability import EndpointFormatter, TraceContextFilter
from uwork_kernel.platform.safe_ids import require_account_key

KERNEL_ALREADY_RUNNING: Final = "KERNEL_ALREADY_RUNNING"
PARENT_WATCH_ENV: Final = "UWORK_KERNEL_PARENT_WATCH"
_LOG_MAX_BYTES: Final = 5 * 1024 * 1024
_LOG_BACKUPS: Final = 3
_LOG_LEVELS: Final = {
    "DEBUG": logging.DEBUG,
    "INFO": logging.INFO,
    "WARN": logging.WARNING,
    "ERROR": logging.ERROR,
}
_THIRD_PARTY_LOGGERS: Final = (
    "uvicorn",
    "uvicorn.access",
    "uvicorn.error",
    "httpx",
    "httpcore",
)

logger = logging.getLogger("uwork_kernel.platform.lifecycle")
_INSTANCE = uuid.uuid4().hex
_EPOCH: str | None = None


class KernelAlreadyRunning(RuntimeError):
    """同账号已有存活内核持有单例锁（启动边界拒绝重复服务）。"""

    code: Final = KERNEL_ALREADY_RUNNING

    def __init__(self, holder: dict[str, object]) -> None:
        super().__init__(
            f"{KERNEL_ALREADY_RUNNING}: 账号内核已在运行"
            f"（pid={holder.get('pid')} port={holder.get('port')}）"
        )
        self.holder = holder


def instance_id() -> str:
    return _INSTANCE


def process_start_time(pid: int) -> str | None:
    """进程启动墙钟（`ps -o lstart=`）；进程不存在或不可查返回 None。"""
    try:
        result = subprocess.run(
            ["ps", "-p", str(pid), "-o", "lstart="],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    text = result.stdout.strip()
    return text if result.returncode == 0 and text else None


def _pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def owner_epoch() -> str:
    """本进程的启动墙钟（单例锁与轮次归属共用同一标识）。"""
    global _EPOCH
    if _EPOCH is None:
        _EPOCH = process_start_time(os.getpid()) or f"pid:{os.getpid()}"
    return _EPOCH


def process_running(pid: int | None, epoch: str | None) -> bool:
    """进程是否仍为登记的那个实例（pid 存活且启动墙钟一致）。"""
    if pid is None or pid <= 0 or not _pid_alive(pid):
        return False
    if not epoch:
        return True  # 无标识可核，按存活处理（保守拒绝重复服务）
    current = process_start_time(pid)
    if current is None:
        return True  # 查询失败不推断死亡
    return current == epoch


def _lock_path(account_id: str) -> Path:
    return runtime_paths.tmp_dir() / f"kernel-{account_id}.lock"


@dataclass(frozen=True, slots=True)
class KernelLock:
    account_id: str
    path: Path

    def release(self) -> None:
        """仅删除本实例持有的锁（并发接管场景不误删他人锁）。"""
        try:
            holder = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        if holder.get("instance") == _INSTANCE:
            self.path.unlink(missing_ok=True)


def acquire_account_lock(account_id: str, port: int) -> KernelLock:
    """按账号取独占锁：活持有者→KernelAlreadyRunning；stale→接管。

    内容先写临时文件再 ``os.link`` 原子落位：目标路径从不出现空档，
    竞争方不会读到半写锁而误删活锁；撞档后以 pid＋启动墙钟双要素判定存活。
    """
    path = _lock_path(account_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "account_id": account_id,
        "pid": os.getpid(),
        "instance": _INSTANCE,
        "epoch": owner_epoch(),
        "port": port,
        "started_at": datetime.now(UTC).isoformat(),
    }
    tmp = path.with_name(f".{path.name}.{_INSTANCE}.tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    try:
        for _attempt in range(3):
            try:
                os.link(tmp, path)
            except FileExistsError:
                holder = _read_lock(path)
                if holder is not None and process_running(
                    _as_int(holder.get("pid")), _as_text(holder.get("epoch"))
                ):
                    raise KernelAlreadyRunning(holder) from None
                # stale/损坏持有者保守接管后重试；内容已变（他人活锁）也重试重读
                _remove_if_unchanged(path, holder)
                continue
            return KernelLock(account_id=account_id, path=path)
        raise KernelAlreadyRunning(_read_lock(path) or {"pid": None})
    finally:
        tmp.unlink(missing_ok=True)


def _remove_if_unchanged(path: Path, holder: dict[str, object] | None) -> bool:
    """并发安全接管：仅损坏锁或内容未变的 stale 锁才删除，绝不误删他人活锁。"""
    current = _read_lock(path)
    if current is None:
        path.unlink(missing_ok=True)  # 损坏/不可读锁文件同样接管，避免永久阻塞启动
        return True
    if holder is not None and (
        current.get("instance") == holder.get("instance")
        and current.get("pid") == holder.get("pid")
    ):
        path.unlink(missing_ok=True)
        return True
    return False


def _read_lock(path: Path) -> dict[str, object] | None:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return value if isinstance(value, dict) else None


def _as_int(value: object) -> int | None:
    return value if isinstance(value, int) else None


def _as_text(value: object) -> str | None:
    return value if isinstance(value, str) and value else None


def start_parent_watchdog(on_eof: Callable[[], None]) -> bool:
    """父进程 pipe EOF 即回调（父持有 stdin 写端；关闭=父消失）。"""
    if os.environ.get(PARENT_WATCH_ENV) != "1":
        return False
    if os.name == "nt":
        # Windows 本期不启用（设计 §11.8 平台范围裁定）：ps epoch 缺失＋管道/组语义差异
        return False

    def watch() -> None:
        try:
            while os.read(0, 4096):
                pass
        except OSError:
            pass
        logger.info("parent pipe EOF; shutting down")
        on_eof()

    threading.Thread(target=watch, name="parent-watchdog", daemon=True).start()
    return True


def configure_kernel_logging(account_id: str | None) -> Path:
    """持久滚动日志（设备层 logs/，零正文）＋stderr 双写。"""
    name = require_account_key(account_id)
    logs = runtime_paths.logs_dir()
    logs.mkdir(parents=True, exist_ok=True)
    path = logs / f"kernel-{name}.log"
    raw_level = os.environ.get("UWORK_LOG_LEVEL")
    level = logging.INFO
    invalid_level_length: int | None = None
    if raw_level is not None:
        mapped = _LOG_LEVELS.get(raw_level)
        if mapped is None:
            invalid_level_length = len(raw_level)
        else:
            level = mapped
    root = logging.getLogger()
    root.setLevel(level)
    logging.getLogger("uwork_kernel").setLevel(level)
    formatter = EndpointFormatter()
    file_handler = RotatingFileHandler(
        path, maxBytes=_LOG_MAX_BYTES, backupCount=_LOG_BACKUPS, encoding="utf-8"
    )
    file_handler.setFormatter(formatter)
    file_handler.addFilter(TraceContextFilter())
    stream_handler = logging.StreamHandler(sys.stderr)
    stream_handler.setFormatter(formatter)
    stream_handler.addFilter(TraceContextFilter())
    for handler in (file_handler, stream_handler):
        if not any(
            isinstance(existing, type(handler))
            and getattr(existing, "baseFilename", None) == getattr(handler, "baseFilename", None)
            for existing in root.handlers
        ):
            root.addHandler(handler)
    for logger_name in _THIRD_PARTY_LOGGERS:
        logging.getLogger(logger_name).setLevel(logging.WARNING)
    if invalid_level_length is not None:
        logger.warning("log.level_invalid length=%d", invalid_level_length)
    return path
