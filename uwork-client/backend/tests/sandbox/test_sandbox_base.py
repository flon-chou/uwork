"""沙箱子进程收集器（stdin/cwd/env、超时按进程组强杀）。"""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

from uwork_kernel.sandbox.base import run_process


async def test_run_process_stdin_stdout_cwd_env(tmp_path: Path) -> None:
    result = await run_process(
        ["/bin/sh", "-c", "cat; pwd; printf '|%s' \"$PLUGIN_ROOT\""],
        cwd=str(tmp_path),
        env={"PATH": "/usr/bin:/bin", "PLUGIN_ROOT": "/plugin-root"},
        stdin_data="输入-json".encode(),
        timeout=5.0,
    )
    assert result.exit_code == 0 and not result.timed_out
    text = result.stdout.decode()
    assert text.startswith("输入-json")
    assert str(tmp_path.resolve()) in text
    assert "|/plugin-root" in text


async def test_run_process_timeout_kills_process_group(tmp_path: Path) -> None:
    marker = tmp_path / "late.txt"
    loop = asyncio.get_running_loop()
    started = loop.time()
    result = await run_process(
        ["/bin/sh", "-c", f"sleep 1; echo late > '{marker}'"],
        cwd=str(tmp_path),
        env={"PATH": "/usr/bin:/bin"},
        stdin_data=None,
        timeout=0.15,
    )
    assert result.timed_out and result.exit_code == -1
    assert result.stderr.strip() == b"timed out"
    assert loop.time() - started < 1.0
    await asyncio.sleep(1.1)
    assert not marker.exists()


async def test_run_process_spawn_error_raises(tmp_path: Path) -> None:
    with pytest.raises(OSError):
        await run_process(
            ["/definitely/not/exist"],
            cwd=str(tmp_path),
            env={"PATH": "/usr/bin:/bin"},
            stdin_data=None,
            timeout=1.0,
        )
