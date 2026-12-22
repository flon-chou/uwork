"""崩溃目录后台维护判据（§12.10）：保留期、容量上限与启动后台线程。"""

from __future__ import annotations

import os
from pathlib import Path

from uwork_kernel.platform import crash_cleanup


def _touch(path: Path, content: str, mtime: float | None = None) -> Path:
    path.write_text(content, encoding="utf-8")
    if mtime is not None:
        os.utime(path, (mtime, mtime))
    return path


def test_default_limits_stay_small() -> None:
    assert crash_cleanup.CRASH_SOFT_LIMIT_BYTES == 100 * 1024 * 1024
    assert crash_cleanup.CRASH_MAX_AGE_SECONDS == 7 * 24 * 60 * 60


def test_cleanup_crash_removes_old_then_oldest_for_size(tmp_path: Path) -> None:
    crash = tmp_path / "crash"
    crash.mkdir()
    now = 1_000_000.0
    _touch(crash / "old.dmp", "o" * 10, now - 7 * 24 * 3600 - 1)
    _touch(crash / "newer.dmp", "a" * 10, now - 100)
    _touch(crash / "newest.dmp", "b" * 10, now - 10)
    result = crash_cleanup.cleanup_crash(
        crash, max_age_seconds=7 * 24 * 3600, max_total_bytes=10, now=now
    )
    assert result.removed == 2
    assert result.total_bytes == 10
    assert result.over_limit is False
    assert not (crash / "old.dmp").exists()
    assert not (crash / "newer.dmp").exists()
    assert (crash / "newest.dmp").exists()


def test_cleanup_crash_keeps_remaining_when_delete_fails(tmp_path: Path) -> None:
    crash = tmp_path / "crash"
    crash.mkdir()
    now = 1_000_000.0
    _touch(crash / "a.dmp", "a" * 20, now - 100)
    crash.chmod(0o500)
    try:
        result = crash_cleanup.cleanup_crash(crash, max_total_bytes=10, now=now)
    finally:
        crash.chmod(0o700)
    assert result.removed == 0
    assert result.total_bytes == 20
    assert result.over_limit is True


def test_run_maintenance_cleans_crash_only(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path))
    logs = tmp_path / "logs"
    logs.mkdir()
    legacy = _touch(logs / "kernel-qz4m2xk7ab3c.log", "a" * 10, 1_000.0)
    _touch(logs / "kernel.log", "k" * 10, 1_000.0)
    crash = tmp_path / "crash"
    crash.mkdir()
    _touch(crash / "old.dmp", "o", 1_000.0)
    _touch(crash / "new.dmp", "n")
    thread = crash_cleanup.start_background_maintenance()
    thread.join(timeout=5)
    assert not thread.is_alive()
    assert legacy.exists()
    assert (logs / "kernel.log").exists()
    assert not (crash / "old.dmp").exists()
    assert (crash / "new.dmp").exists()
