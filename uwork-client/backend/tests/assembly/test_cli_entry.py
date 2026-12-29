"""内核进程入口：秘密环境变量读入内存后即移出进程环境。"""

from __future__ import annotations

import base64
import sys
from pathlib import Path

from fastapi import FastAPI

from uwork_kernel.assembly import cli


def test_main_removes_secret_env_before_serving(
    tmp_path: Path, monkeypatch
) -> None:
    raw_secret = b"kernel-secret-for-env-test-0123"
    monkeypatch.setenv(
        "UWORK_KERNEL_SECRET", base64.b64encode(raw_secret).decode("ascii"))
    monkeypatch.setenv("UWORK_KERNEL_BEARER", "login-secret")
    monkeypatch.setenv("UWORK_GATEWAY_TOKEN", "gateway-secret")
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data"))
    monkeypatch.setattr(sys, "argv", ["uwork-kernel", "--port", "18999"])
    monkeypatch.setattr(cli, "configure_kernel_logging", lambda _account: None)
    monkeypatch.setattr(cli, "install_kernel_exception_hooks", lambda _account: None)
    monkeypatch.setattr(cli, "start_background_maintenance", lambda: None)
    monkeypatch.setattr(cli, "start_parent_watchdog", lambda _stop: False)

    import uwork_kernel.assembly.app as app_module

    captured: dict[str, object] = {}

    def fake_build_app(data_root, secret, **kwargs):
        from uwork_kernel.platform.runtime_auth import RuntimeAuthState

        RuntimeAuthState.from_env()  # build_app 真实装配入口会消费并移出这两个环境键
        captured["secret"] = secret
        return FastAPI()

    monkeypatch.setattr(app_module, "build_app", fake_build_app)

    class _FakeServer:
        def __init__(self, config):
            self.config = config
            self.should_exit = False

        def run(self) -> None:
            import os

            captured["has_secret"] = "UWORK_KERNEL_SECRET" in os.environ
            captured["has_bearer"] = "UWORK_KERNEL_BEARER" in os.environ
            captured["has_gateway"] = "UWORK_GATEWAY_TOKEN" in os.environ

    monkeypatch.setattr(cli.uvicorn, "Server", _FakeServer)

    cli.main()

    assert captured["secret"] == raw_secret
    assert captured["has_secret"] is False
    assert captured["has_bearer"] is False
    assert captured["has_gateway"] is False
