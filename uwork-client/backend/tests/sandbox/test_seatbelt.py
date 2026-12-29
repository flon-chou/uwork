"""macOS Seatbelt 沙箱负例：越界写拒、根只读、PLUGIN_DATA 可写、禁网、env 白名单。"""

from __future__ import annotations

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


def _config(tmp_path: Path, **kwargs: object) -> tuple[SandboxConfig, Path, Path]:
    plugin = tmp_path / "plugin"
    data = tmp_path / "plugin-data"
    plugin.mkdir()
    data.mkdir(exist_ok=True)
    (plugin / "read.txt").write_text("secret-plugin\n", encoding="utf-8")
    cfg = SandboxConfig.for_plugin(plugin, data, mode=SandboxMode.SEATBELT, **kwargs)
    return cfg, plugin, data


def test_profile_is_deny_default_and_escapes_paths(tmp_path: Path) -> None:
    plugin = tmp_path / 'plu"gin'
    data = tmp_path / "data"
    plugin.mkdir()
    data.mkdir()
    cfg = SandboxConfig.for_plugin(plugin, data, mode=SandboxMode.SEATBELT)
    profile = compile_seatbelt_profile(cfg)
    assert "(deny default)" in profile
    assert "(deny network*)" in profile
    assert "(allow signal (target self))" in profile
    assert "(allow signal)" not in profile
    assert '(allow file-read* (literal "/"))' in profile
    # 引号路径必须转义注入
    escaped = str(plugin.resolve()).replace("\\", "\\\\").replace('"', '\\"')
    assert f'(subpath "{escaped}")' in profile
    # 插件根不得出现写放行；写仅 PLUGIN_DATA 与设备节点
    assert f'(allow file-write* (subpath "{escaped}"))' not in profile
    assert f'(allow file-write* (subpath "{data.resolve()}"))' in profile


def test_profile_rejects_newline_injection(tmp_path: Path) -> None:
    bad = tmp_path / "bad\npath"
    with pytest.raises(ValueError):
        compile_seatbelt_profile(SandboxConfig(
            mode=SandboxMode.SEATBELT,
            mounts=(MountSpec(str(bad), False),),
            plugin_root=str(bad),
            plugin_data=str(tmp_path),
        ))


def test_non_darwin_fail_closed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg, _, _ = _config(tmp_path)
    import uwork_kernel.sandbox.seatbelt as seatbelt_module

    monkeypatch.setattr(seatbelt_module.sys, "platform", "linux")
    sandbox = SeatbeltSandbox(cfg)
    with pytest.raises(SandboxUnavailableError):
        import asyncio

        asyncio.run(sandbox.execute(["/bin/sh", "-c", "echo x"], cwd=cfg.plugin_root))


@pytest.mark.skipif(not SEATBELT_OK, reason="需要 macOS sandbox-exec")
async def test_write_outside_denied_and_plugin_root_readonly(tmp_path: Path) -> None:
    cfg, plugin, data = _config(tmp_path)
    outside = tmp_path / "outside.txt"
    sandbox = SeatbeltSandbox(cfg)
    script = (
        f"echo bad > '{outside}'; echo outside_rc=$?; "
        f"echo bad > '{plugin / 'write.txt'}'; echo root_rc=$?; "
        f"echo ok > '{data / 'state.txt'}'; echo data_rc=$?; "
        "echo done"
    )
    result = await sandbox.execute(["/bin/sh", "-c", script], cwd=cfg.plugin_root, timeout=10)
    out = result.stdout.decode()
    assert "outside_rc=1" in out or "outside_rc=2" in out
    assert "root_rc=1" in out or "root_rc=2" in out
    assert "data_rc=0" in out
    assert not outside.exists()
    assert not (plugin / "write.txt").exists()
    assert (data / "state.txt").read_text(encoding="utf-8").strip() == "ok"


@pytest.mark.skipif(not SEATBELT_OK, reason="需要 macOS sandbox-exec")
async def test_plugin_root_readable_and_env_whitelist(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("SECRET_TOKEN", "leak")
    cfg, plugin, data = _config(tmp_path, stdin_data=b"input-json")
    sandbox = SeatbeltSandbox(cfg)
    script = (
        "read line < \"$PLUGIN_ROOT/read.txt\"; echo read=$line; "
        "echo env_check=$PLUGIN_ROOT,$PLUGIN_DATA,${SECRET_TOKEN-unset}; "
        "echo stdin=$(cat)"
    )
    result = await sandbox.execute(["/bin/sh", "-c", script], cwd=cfg.plugin_root, timeout=10)
    out = result.stdout.decode()
    assert "read=secret-plugin" in out
    assert f"env_check={cfg.plugin_root},{cfg.plugin_data},unset" in out
    assert "stdin=input-json" in out


@pytest.mark.skipif(not SEATBELT_OK, reason="需要 macOS sandbox-exec")
async def test_network_denied(tmp_path: Path) -> None:
    cfg, _, _ = _config(tmp_path)
    sandbox = SeatbeltSandbox(cfg)
    result = await sandbox.execute(
        ["/bin/sh", "-c", "exec 3<>/dev/tcp/127.0.0.1/9"],
        cwd=cfg.plugin_root,
        timeout=10,
    )
    assert result.exit_code != 0
    assert result.timed_out is False


@pytest.mark.skipif(not SEATBELT_OK, reason="需要 macOS sandbox-exec")
async def test_seatbelt_signal_outside_denied(tmp_path: Path) -> None:
    cfg, _, _ = _config(tmp_path)
    sandbox = SeatbeltSandbox(cfg)
    result = await sandbox.execute(
        ["/bin/sh", "-c", f"kill -0 {os.getpid()} 2>/dev/null; echo rc=$?"],
        cwd=cfg.plugin_root,
        timeout=10,
    )
    assert "rc=0" not in result.stdout.decode()


@pytest.mark.skipif(
    not (SEATBELT_OK and os.path.exists("/usr/bin/python3")),
    reason="需要 macOS sandbox-exec 与系统 python3",
)
async def test_system_python3_runs_in_sandbox(tmp_path: Path) -> None:
    """/var /etc /tmp 符号链接别名可读：系统 python3 shim 在沙箱内正常执行。"""
    cfg, _, _ = _config(tmp_path)
    sandbox = SeatbeltSandbox(cfg)
    result = await sandbox.execute(
        ["/bin/sh", "-c", "/usr/bin/python3 -c 'print(\"ok\")'"],
        cwd=cfg.plugin_root,
        timeout=15,
    )
    assert result.exit_code == 0, result.stderr.decode()
    assert "ok" in result.stdout.decode()


@pytest.mark.skipif(not SEATBELT_OK, reason="需要 macOS sandbox-exec")
async def test_timeout_kills_process_group(tmp_path: Path) -> None:
    cfg, _, data = _config(tmp_path)
    sandbox = SeatbeltSandbox(cfg)
    result = await sandbox.execute(
        ["/bin/sh", "-c", f"sleep 1; echo late > '{data / 'late.txt'}'"],
        cwd=cfg.plugin_root,
        timeout=0.15,
    )
    assert result.timed_out and result.exit_code == -1
    assert result.stderr == b"timed out"
