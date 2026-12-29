"""macOS Seatbelt 沙箱：deny-default、执行根读写、敏感 deny、网络放行与 env 白名单。"""

from __future__ import annotations

import asyncio
import os
import shutil
import sys
from pathlib import Path

import pytest

from uwork_kernel.sandbox.config import (
    MountSpec,
    SandboxConfig,
    SandboxMode,
    SandboxUnavailableError,
)
from uwork_kernel.sandbox.seatbelt import SeatbeltSandbox, compile_seatbelt_profile

SEATBELT_OK = sys.platform == "darwin" and shutil.which("sandbox-exec") is not None


def _config(tmp_path: Path, **kwargs: object) -> tuple[SandboxConfig, Path]:
    root = tmp_path / "workspace"
    root.mkdir(exist_ok=True)
    (root / "read.txt").write_text("workspace-content\n", encoding="utf-8")
    cfg = SandboxConfig.for_execution_root(
        root, data_root=tmp_path / "data", mode=SandboxMode.SEATBELT, **kwargs)
    return cfg, root


def test_profile_is_deny_default_network_allow_and_escapes_paths(tmp_path: Path) -> None:
    root = tmp_path / 'work"space'
    root.mkdir()
    cfg = SandboxConfig.for_execution_root(
        root, data_root=tmp_path / "data", mode=SandboxMode.SEATBELT)
    profile = compile_seatbelt_profile(cfg)
    assert "(deny default)" in profile
    assert "(allow network*)" in profile
    assert "(deny network*)" not in profile
    assert "(allow signal (target self))" in profile
    assert "(allow signal)" not in profile
    escaped = str(root.resolve()).replace("\\", "\\\\").replace('"', '\\"')
    assert f'(allow file-read* (subpath "{escaped}"))' in profile
    assert f'(allow file-write* (subpath "{escaped}"))' in profile
    # 敏感路径 deny 规则编译为转义正则
    assert "(deny file-read* (regex" in profile
    assert ".ssh" in profile and ".aws" in profile


def test_profile_rejects_newline_injection() -> None:
    bad = "/tmp/bad\npath"
    with pytest.raises(ValueError):
        compile_seatbelt_profile(SandboxConfig(
            mode=SandboxMode.SEATBELT,
            mounts=(MountSpec(bad, True),),
            execution_root=bad,
        ))


def test_network_deny_mode_profile() -> None:
    cfg = SandboxConfig(
        mode=SandboxMode.SEATBELT,
        mounts=(MountSpec("/tmp/root", True),),
        execution_root="/tmp/root",
        network_allow=False,
    )
    assert "(deny network*)" in compile_seatbelt_profile(cfg)


def test_non_darwin_unavailable(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, _ = _config(tmp_path)
    import uwork_kernel.sandbox.seatbelt as seatbelt_module

    monkeypatch.setattr(seatbelt_module.sys, "platform", "linux")
    sandbox = SeatbeltSandbox(cfg)
    with pytest.raises(SandboxUnavailableError):
        asyncio.run(sandbox.execute(["/bin/sh", "-c", "echo x"], cwd=cfg.execution_root))


@pytest.mark.skipif(not SEATBELT_OK, reason="需要 macOS sandbox-exec")
async def test_write_outside_denied_root_writable_and_sensitive_denied(
    tmp_path: Path,
) -> None:
    cfg, root = _config(tmp_path)
    (root / ".ssh").mkdir()
    (root / ".ssh" / "config").write_text("secret", encoding="utf-8")
    (root / "cert.pem").write_text("secret", encoding="utf-8")
    outside = tmp_path / "outside.txt"
    sandbox = SeatbeltSandbox(cfg)
    script = (
        f"echo bad > '{outside}'; echo outside_rc=$?; "
        f"cat '{root / '.ssh' / 'config'}' >/dev/null 2>&1; echo ssh_rc=$?; "
        f"cat '{root / 'cert.pem'}' >/dev/null 2>&1; echo pem_rc=$?; "
        f"echo ok > '{root / 'written.txt'}'; echo root_rc=$?; "
        f"cat '{root / 'written.txt'}'"
    )
    result = await sandbox.execute(
        ["/bin/sh", "-c", script], cwd=cfg.execution_root, timeout=10)
    out = result.stdout.decode()
    assert "outside_rc=1" in out or "outside_rc=2" in out
    assert "ssh_rc=1" in out or "ssh_rc=2" in out
    assert "pem_rc=1" in out or "pem_rc=2" in out
    assert "root_rc=0" in out and "\nok" in out
    assert not outside.exists()
    assert (root / "written.txt").read_text(encoding="utf-8").strip() == "ok"


@pytest.mark.skipif(not SEATBELT_OK, reason="需要 macOS sandbox-exec")
async def test_env_whitelist_and_workspace_readable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("SECRET_TOKEN", "leak")
    monkeypatch.setenv("UWORK_KERNEL_SECRET", "kernel-secret")
    cfg, root = _config(tmp_path, stdin_data=b"input-json")
    sandbox = SeatbeltSandbox(cfg)
    script = (
        "cat read.txt; echo read_rc=$?; "
        "echo env_check=$SECRET_TOKEN,$UWORK_KERNEL_SECRET,$HOME,$TMPDIR; "
        "echo stdin=$(cat)"
    )
    result = await sandbox.execute(
        ["/bin/sh", "-c", script], cwd=cfg.execution_root, timeout=10)
    out = result.stdout.decode()
    assert "workspace-content" in out
    assert "read_rc=0" in out
    assert f"env_check=,,{cfg.execution_root},{cfg.execution_root}" in out
    assert "stdin=input-json" in out


@pytest.mark.skipif(not SEATBELT_OK, reason="需要 macOS sandbox-exec")
async def test_network_allowed_in_sandbox(tmp_path: Path) -> None:
    """沙箱只限制文件系统、不禁网（pip/git/curl 可用性；对齐 QwenPaw）。"""
    cfg, root = _config(tmp_path)
    sandbox = SeatbeltSandbox(cfg)
    script = (
        "python3 - <<'EOF'\n"
        "import socket\n"
        "s = socket.socket(); s.bind(('127.0.0.1', 0)); s.listen(1)\n"
        "port = s.getsockname()[1]\n"
        "c = socket.socket(); c.connect(('127.0.0.1', port))\n"
        "s.close(); c.close(); print('net-ok')\n"
        "EOF"
    )
    result = await sandbox.execute(
        ["/bin/sh", "-c", script], cwd=cfg.execution_root, timeout=15)
    assert "net-ok" in result.stdout.decode(), result.stderr.decode()


@pytest.mark.skipif(not SEATBELT_OK, reason="需要 macOS sandbox-exec")
async def test_seatbelt_signal_outside_denied(tmp_path: Path) -> None:
    cfg, _ = _config(tmp_path)
    sandbox = SeatbeltSandbox(cfg)
    result = await sandbox.execute(
        ["/bin/sh", "-c", f"kill -0 {os.getpid()} 2>/dev/null; echo rc=$?"],
        cwd=cfg.execution_root,
        timeout=10,
    )
    assert "rc=0" not in result.stdout.decode()


@pytest.mark.skipif(not SEATBELT_OK, reason="需要 macOS sandbox-exec")
async def test_timeout_kills_process_group(tmp_path: Path) -> None:
    cfg, root = _config(tmp_path)
    sandbox = SeatbeltSandbox(cfg)
    result = await sandbox.execute(
        ["/bin/sh", "-c", f"sleep 1; echo late > '{root / 'late.txt'}'"],
        cwd=cfg.execution_root,
        timeout=0.15,
    )
    assert result.timed_out and result.exit_code == -1
    assert result.stderr == b"timed out"
