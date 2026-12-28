"""沙箱配置策略（deny-default 读插件根/PLUGIN_DATA，写仅 PLUGIN_DATA，默认禁网）。"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

from uwork_kernel.sandbox.config import (
    MountSpec,
    SandboxCapability,
    SandboxConfig,
    SandboxMode,
    build_child_env,
    detect_capability,
)


def test_for_plugin_deny_default_mounts_and_network(tmp_path: Path) -> None:
    plugin = tmp_path / "plugin"
    data = tmp_path / "data"
    plugin.mkdir()
    cfg = SandboxConfig.for_plugin(plugin, data, mode=SandboxMode.SEATBELT)
    assert cfg.network_allow is False
    assert cfg.mounts == (
        MountSpec(str(plugin.resolve()), writable=False),
        MountSpec(str(data.resolve()), writable=True),
    )
    assert cfg.plugin_root == str(plugin.resolve())
    assert cfg.plugin_data == str(data.resolve())
    assert cfg.env["PLUGIN_ROOT"] == cfg.plugin_root
    assert cfg.env["PLUGIN_DATA"] == cfg.plugin_data


def test_read_write_policy_and_symlink_escape(tmp_path: Path) -> None:
    plugin = tmp_path / "plugin"
    data = tmp_path / "data"
    outside = tmp_path / "outside"
    for directory in (plugin, data, outside):
        directory.mkdir()
    (plugin / "read.txt").write_text("ok", encoding="utf-8")
    (plugin / "escape").symlink_to(outside)
    cfg = SandboxConfig.for_plugin(plugin, data, mode=SandboxMode.SEATBELT)
    assert cfg.is_readable(str(plugin / "read.txt"))
    assert cfg.is_readable(str(data / "state.json"))
    assert cfg.is_readable("/usr/bin/env")
    assert not cfg.is_readable(str(outside / "secret.txt"))
    assert not cfg.is_readable(str(plugin / "escape" / "secret.txt"))
    assert cfg.is_writable(str(data / "state.json"))
    assert not cfg.is_writable(str(plugin / "read.txt"))
    assert not cfg.is_writable(str(plugin / "escape" / "x"))
    assert not cfg.is_writable(str(outside / "x"))
    assert not cfg.is_writable("/tmp/other")


def test_newline_path_rejected(tmp_path: Path) -> None:
    bad = tmp_path / "bad\npath"
    bad.mkdir()
    with pytest.raises(ValueError):
        SandboxConfig.for_plugin(bad, tmp_path / "data", mode=SandboxMode.SEATBELT)


def test_child_env_whitelist_plugin_vars_last(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SECRET_TOKEN", "leak")
    cfg = SandboxConfig(
        mode=SandboxMode.SEATBELT,
        mounts=(MountSpec("/p", False), MountSpec("/d", True)),
        plugin_root="/p",
        plugin_data="/d",
        env={"PATH": "/usr/bin:/bin", "PLUGIN_ROOT": "/wrong", "PLUGIN_DATA": "/wrong"},
    )
    env = build_child_env(cfg)
    assert "SECRET_TOKEN" not in env
    assert env["PLUGIN_ROOT"] == "/p"
    assert env["PLUGIN_DATA"] == "/d"
    assert env["HOME"] == "/d"
    assert env["TMPDIR"] == "/d"
    assert env["PATH"] == "/usr/bin:/bin"


def test_detect_capability_matrix(monkeypatch: pytest.MonkeyPatch) -> None:
    capability = detect_capability()
    if sys.platform == "darwin":
        assert capability.mode == SandboxMode.SEATBELT
        assert capability.supported is True
    else:
        assert capability.mode in (SandboxMode.WINDOWS, SandboxMode.UNAVAILABLE)
    unsupported = SandboxCapability(False, SandboxMode.UNAVAILABLE, "unsupported_platform")
    assert unsupported.supported is False
    assert os.path.isabs("/usr")
