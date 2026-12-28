"""Windows 受限令牌沙箱：平台闸门 fail-closed 与命令行映射。"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

from uwork_kernel.sandbox.config import SandboxConfig, SandboxMode, SandboxUnavailableError
from uwork_kernel.sandbox.windows import WindowsRestrictedSandbox, _command_line


def test_command_line_uses_list2cmdline() -> None:
    argv = ["cmd.exe", "/c", "echo", "a b", 'c"d']
    assert _command_line(argv) == subprocess.list2cmdline(argv)


def test_non_windows_is_fail_closed(tmp_path: Path) -> None:
    if sys.platform == "win32":
        pytest.skip("仅非 Windows 平台验证闸门")
    cfg = SandboxConfig(
        mode=SandboxMode.WINDOWS,
        mounts=(),
        plugin_root=str(tmp_path),
        plugin_data=str(tmp_path),
    )
    sandbox = WindowsRestrictedSandbox(cfg)
    assert sandbox.enforced_fields() == frozenset({"write"})
    import asyncio

    with pytest.raises(SandboxUnavailableError):
        asyncio.run(sandbox.execute(["/bin/sh", "-c", "echo x"], cwd=str(tmp_path)))
