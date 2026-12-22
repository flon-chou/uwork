"""崩溃目录后台维护（§12.10）：内核启动后的后台线程执行，不占用主进程。"""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass
from pathlib import Path

from uwork_kernel.platform import runtime_paths
from uwork_kernel.platform.safe_log import safe_error_name

CRASH_SOFT_LIMIT_BYTES = 100 * 1024 * 1024
CRASH_MAX_AGE_SECONDS = 7 * 24 * 60 * 60

logger = logging.getLogger("uwork_kernel.platform.crash_cleanup")


@dataclass(frozen=True)
class CrashCleanupResult:
    removed: int
    total_bytes: int
    over_limit: bool


def cleanup_crash(
    crash_dir: Path,
    *,
    max_age_seconds: float = CRASH_MAX_AGE_SECONDS,
    max_total_bytes: int = CRASH_SOFT_LIMIT_BYTES,
    now: float | None = None,
) -> CrashCleanupResult:
    current = time.time() if now is None else now
    try:
        paths = [path for path in crash_dir.iterdir() if path.is_file()]
    except OSError:
        return CrashCleanupResult(0, 0, False)

    kept: list[tuple[Path, int, float]] = []
    total = 0
    removed = 0
    for path in paths:
        try:
            stat = path.stat()
        except OSError:
            continue
        if current - stat.st_mtime > max_age_seconds:
            try:
                path.unlink()
                removed += 1
                continue
            except FileNotFoundError:
                continue
            except OSError:
                pass
        kept.append((path, stat.st_size, stat.st_mtime))
        total += stat.st_size

    if total > max_total_bytes:
        kept.sort(key=lambda item: (item[2], item[0].name))
        for path, size, _ in kept:
            if total <= max_total_bytes:
                break
            try:
                path.unlink()
                total -= size
                removed += 1
            except FileNotFoundError:
                total -= size
            except OSError:
                continue
    return CrashCleanupResult(removed, total, total > max_total_bytes)


def run_maintenance() -> None:
    try:
        crash = cleanup_crash(runtime_paths.crash_dir())
        if crash.removed or crash.over_limit:
            logger.info(
                "crash.cleanup removed=%d total_bytes=%d over_limit=%s",
                crash.removed, crash.total_bytes, crash.over_limit,
            )
    except Exception as exc:  # 清理失败不阻塞内核
        logger.warning("crash.maintenance_failed error=%s", safe_error_name(exc))


def start_background_maintenance() -> threading.Thread:
    thread = threading.Thread(
        target=run_maintenance,
        name="crash-maintenance",
        daemon=True,
    )
    thread.start()
    return thread
