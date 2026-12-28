"""插件生命周期端点判据（§3.9/§3.18）：孤儿清理、卸载去向、版本回滚。"""

from __future__ import annotations

import json
import sqlite3
import zipfile
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.api.capability_cleanup import (
    build_capability_cleanup_router,
    orphan_candidates,
)
from uwork_kernel.api.custom import build_custom_router
from uwork_kernel.api.installer import build_installer_router
from uwork_kernel.capability.custom import CustomCapabilityManager
from uwork_kernel.capability.plugin_manifest import component_capability_id
from uwork_kernel.capability.state import CapabilityStateStore
from uwork_kernel.installer.core import CapabilityInstaller
from uwork_kernel.installer.plugin_installer import PluginInstaller

ACCOUNT = "qz4m2xk7ab3c"
PID = "pluginbbbb22"
SCHEMA = "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json"
MCP_SCHEMA = "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json"
GREET_CID = component_capability_id("skill", "greet")
SRV_CID = component_capability_id("connector", "srv")


def _plugin_archive(path: Path, pid: str = PID) -> Path:
    files = {
        "capability.json": json.dumps(
            {"capability_id": pid, "kind": "plugin", "version": "1.0.0",
             "display_name": f"插件 {pid}"}).encode(),
        "plugin.json": json.dumps({
            "$schema": SCHEMA, "name": "demo-plugin", "version": "1.0.0"}).encode(),
        "skills/greet/SKILL.md": (
            "---\nname: greet\ndescription: 演示\n---\nbody\n").encode(),
        "mcp.json": json.dumps({
            "$schema": MCP_SCHEMA,
            "mcpServers": {"srv": {"type": "stdio", "command": "./bin/s"}}}).encode(),
    }
    with zipfile.ZipFile(path, "w") as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return path


@pytest.fixture
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Path, Path, CapabilityInstaller]:
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    from uwork_kernel.platform.db import init_databases

    account_dir = root / "accounts" / ACCOUNT
    init_databases(account_dir)
    return root, account_dir, CapabilityInstaller(root, account_dir=account_dir)


def _cleanup_app(env: tuple[Path, Path, CapabilityInstaller]) -> TestClient:
    root, account_dir, _ = env
    app = FastAPI()
    app.include_router(build_capability_cleanup_router(
        root, account_dir=account_dir,
        state=CapabilityStateStore(account_dir / "platform.db")))
    return TestClient(app)


def test_orphans_listing_and_cleanup_requires_confirm(
    env: tuple[Path, Path, CapabilityInstaller], tmp_path: Path
) -> None:
    root, account_dir, _ = env
    plugins = PluginInstaller(CapabilityInstaller(root, account_dir=account_dir))
    plugins.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    report = plugins.uninstall_plugin(PID)
    assert set(report.orphaned_components) == {GREET_CID, SRV_CID}
    client = _cleanup_app(env)

    listed = client.get("/v1/capabilities/orphans")
    assert listed.status_code == 200, listed.text
    rows = {item["capability_id"]: item for item in listed.json()["orphans"]}
    assert set(rows) == {GREET_CID, SRV_CID}
    assert rows[GREET_CID]["size_bytes"] > 0
    assert rows[GREET_CID]["kind"] == "skill"

    unconfirmed = client.post(
        "/v1/capabilities/cleanup-orphans",
        json={"capability_ids": [GREET_CID], "confirmed": False})
    assert unconfirmed.status_code == 409
    assert unconfirmed.json()["detail"]["code"] == "CAPABILITY_CONFIRM_REQUIRED"

    cleaned = client.post(
        "/v1/capabilities/cleanup-orphans",
        json={"capability_ids": [GREET_CID], "confirmed": True})
    assert cleaned.status_code == 200, cleaned.text
    assert cleaned.json()["cleaned"] == [GREET_CID]
    assert not (root / "capabilities" / "skills" / GREET_CID).exists()
    left = {item["capability_id"]
            for item in client.get("/v1/capabilities/orphans").json()["orphans"]}
    assert left == {SRV_CID}

    # 非孤儿不可清理（独立安装的技能 origin 非 plugin_component）
    standalone = account_dir / "standalone.zip"
    with zipfile.ZipFile(standalone, "w") as zf:
        zf.writestr("capability.json", json.dumps(
            {"capability_id": "standalone22", "kind": "skill", "version": "1.0.0",
             "display_name": "独立"}).encode())
        zf.writestr("SKILL.md", "---\nname: standalone\ndescription: d\n---\nb")
    CapabilityInstaller(root, account_dir=account_dir).install(
        standalone, "standalone22", "organization")
    rejected = client.post(
        "/v1/capabilities/cleanup-orphans",
        json={"capability_ids": ["standalone22"], "confirmed": True})
    assert rejected.status_code == 422
    assert rejected.json()["detail"]["code"] == "CAPABILITY_CUSTOM_INVALID"


def test_orphans_exclude_user_enabled_component(
    env: tuple[Path, Path, CapabilityInstaller], tmp_path: Path
) -> None:
    root, account_dir, _ = env
    installer = CapabilityInstaller(root, account_dir=account_dir)
    PluginInstaller(installer).install_plugin(
        _plugin_archive(tmp_path / "p.zip"), PID, "organization")
    CapabilityStateStore(account_dir / "platform.db").set_enabled(GREET_CID, True)
    report = PluginInstaller(installer).uninstall_plugin(PID)
    assert GREET_CID in report.kept_components
    assert report.orphaned_components == (SRV_CID,)
    candidates = orphan_candidates(
        installer, CapabilityStateStore(account_dir / "platform.db"))
    assert [c["capability_id"] for c in candidates] == [SRV_CID]


def test_uninstall_endpoint_returns_disposition(
    env: tuple[Path, Path, CapabilityInstaller], tmp_path: Path
) -> None:
    root, account_dir, _ = env
    PluginInstaller(CapabilityInstaller(root, account_dir=account_dir)).install_plugin(
        _plugin_archive(tmp_path / "p.zip"), PID, "organization")
    app = FastAPI()
    app.include_router(build_installer_router(
        root, account_dir=account_dir,
        state=CapabilityStateStore(account_dir / "platform.db")))
    client = TestClient(app)
    resp = client.post(f"/v1/capabilities/{PID}/uninstall")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "uninstalled"
    assert set(body["orphaned_components"]) == {GREET_CID, SRV_CID}
    assert body["kept_components"] == []
    with sqlite3.connect(root / "install.db") as conn:
        status = conn.execute(
            "SELECT status FROM business_capability_install WHERE capability_id=?",
            (PID,)).fetchone()[0]
    assert status == "uninstalled"


def test_rollback_endpoint(
    env: tuple[Path, Path, CapabilityInstaller],
) -> None:
    root, account_dir, _ = env
    account_installer = CapabilityInstaller(root, scope="account", account_dir=account_dir)
    manager = CustomCapabilityManager(account_installer, signing_secret=b"t")
    payload = {"kind": "skill", "display_name": "回滚技能", "description": "d",
               "instructions": "# version one"}
    first = manager.create_custom(payload, "custom", confirmed=True, method="form")
    second = manager.create_custom(
        {**payload, "capability_id": first.capability_id}, "custom",
        confirmed=True, method="form")
    assert second.version != first.version

    app = FastAPI()
    app.include_router(build_custom_router(
        account_installer, signing_secret=b"t",
        state=CapabilityStateStore(account_dir / "platform.db")))
    client = TestClient(app)
    resp = client.post(
        f"/v1/capabilities/{first.capability_id}/rollback",
        json={"version": first.version})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["capability_id"] == first.capability_id
    with sqlite3.connect(account_dir / "platform.db") as conn:
        directory = conn.execute(
            "SELECT directory FROM business_capability_install WHERE capability_id=?",
            (first.capability_id,)).fetchone()[0]
    skill_text = (account_dir / str(directory) / "SKILL.md").read_text(encoding="utf-8")
    assert "version one" in skill_text

    missing = client.post(
        f"/v1/capabilities/{first.capability_id}/rollback",
        json={"version": "9.9.9"})
    assert missing.status_code == 422
