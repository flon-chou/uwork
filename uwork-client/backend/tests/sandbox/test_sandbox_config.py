"""执行根沙箱配置：读写挂载、敏感路径 deny、网络放行与 env 白名单。"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

from uwork_kernel.platform.path_policy import read_deny_patterns
from uwork_kernel.sandbox.config import (
    MountSpec,
    SandboxCapability,
    SandboxConfig,
    SandboxMode,
    build_child_env,
    detect_capability,
)


def test_for_execution_root_mounts_network_and_deny_patterns(tmp_path: Path) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    data_root = tmp_path / "data"
    data_root.mkdir()
    cfg = SandboxConfig.for_execution_root(
        root, data_root=data_root, mode=SandboxMode.SEATBELT)
    assert cfg.network_allow is True
    assert cfg.mounts == (MountSpec(str(root.resolve()), writable=True),)
    assert cfg.execution_root == str(root.resolve())
    assert cfg.data_root == str(data_root.resolve())
    assert set(read_deny_patterns(data_root)) <= set(cfg.denied_patterns)
    assert "*/.ssh/*" in cfg.denied_patterns
    assert "*/.aws/*" in cfg.denied_patterns


def test_read_write_policy_sensitive_deny_and_symlink_escape(tmp_path: Path) -> None:
    root = tmp_path / "workspace"
    outside = tmp_path / "outside"
    (root / ".ssh").mkdir(parents=True)
    (root / "sub").mkdir()
    outside.mkdir()
    (root / "read.txt").write_text("ok", encoding="utf-8")
    (root / ".ssh" / "id_rsa").write_text("secret", encoding="utf-8")
    (root / "cert.pem").write_text("secret", encoding="utf-8")
    (root / "escape").symlink_to(outside)
    cfg = SandboxConfig.for_execution_root(
        root, data_root=tmp_path / "data", mode=SandboxMode.SEATBELT)
    assert cfg.is_readable(str(root / "read.txt"))
    assert cfg.is_writable(str(root / "sub/out.txt"))
    assert cfg.is_readable("/usr/bin/env")
    # 敏感路径在挂载内也显式 deny（硬拒优先）
    assert not cfg.is_readable(str(root / ".ssh" / "id_rsa"))
    assert not cfg.is_writable(str(root / ".ssh" / "id_rsa"))
    assert not cfg.is_readable(str(root / "cert.pem"))
    assert not cfg.is_readable(str(outside / "secret.txt"))
    assert not cfg.is_readable(str(root / "escape" / "secret.txt"))
    assert not cfg.is_writable(str(root / "escape" / "x"))
    assert not cfg.is_writable(str(outside / "x"))
    assert not cfg.is_writable("/tmp/other")


def test_newline_path_rejected(tmp_path: Path) -> None:
    bad = tmp_path / "bad\npath"
    bad.mkdir()
    with pytest.raises(ValueError):
        SandboxConfig.for_execution_root(
            bad, data_root=tmp_path, mode=SandboxMode.SEATBELT)


def test_child_env_whitelist_excludes_secrets(monkeypatch: pytest.MonkeyPatch,
                                              tmp_path: Path) -> None:
    monkeypatch.setenv("SECRET_TOKEN", "leak")
    monkeypatch.setenv("UWORK_KERNEL_SECRET", "kernel-secret")
    monkeypatch.setenv("UWORK_KERNEL_BEARER", "login-token")
    root = tmp_path / "root"
    root.mkdir()
    cfg = SandboxConfig(
        mode=SandboxMode.SEATBELT,
        mounts=(MountSpec(str(root), True),),
        execution_root=str(root),
        env={"PATH": "/usr/bin:/bin", "HOME": "/wrong"},
    )
    env = build_child_env(cfg)
    assert "SECRET_TOKEN" not in env
    assert "UWORK_KERNEL_SECRET" not in env
    assert "UWORK_KERNEL_BEARER" not in env
    assert env["HOME"] == "/wrong"
    assert env["TMPDIR"] == str(root)
    assert env["PATH"] == "/usr/bin:/bin"


def test_detect_capability_matrix(monkeypatch: pytest.MonkeyPatch) -> None:
    capability = detect_capability()
    if sys.platform == "darwin":
        assert capability.mode == SandboxMode.SEATBELT
    else:
        assert capability.mode == SandboxMode.UNAVAILABLE
        assert capability.supported is False
    unsupported = SandboxCapability(False, SandboxMode.UNAVAILABLE, "unsupported_platform")
    assert unsupported.supported is False
    assert os.path.isabs("/usr")
