"""插件安装 remediations：市场插件组件验签修正＋对账冲突组件不写假边。"""

from __future__ import annotations

import json
import sqlite3
import zipfile
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from uwork_kernel.capability.plugin_manifest import component_capability_id
from uwork_kernel.installer.core import CapabilityInstaller
from uwork_kernel.installer.guard import sha256_file
from uwork_kernel.installer.plugin_installer import PluginInstaller
from uwork_kernel.installer.recover import reconcile
from uwork_kernel.platform.db import init_databases

ACCOUNT = "qz4m2xk7ab3c"
PID = "pluginbbbb22"
QID = "pluginccc333"
SCHEMA = "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json"
MCP_SCHEMA = "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json"
GREET_CID = component_capability_id("skill", "greet")
SRV_CID = component_capability_id("connector", "srv")

_SIGNING = Ed25519PrivateKey.generate()
_PUB = _SIGNING.public_key().public_bytes_raw()


def _signed(archive: Path) -> bytes:
    return _SIGNING.sign(bytes.fromhex(sha256_file(archive)))


def _archive(
    path: Path,
    *,
    pid: str = PID,
    version: str = "1.0.0",
    compat: dict[str, str] | None = None,
    include_mcp: bool = True,
) -> Path:
    plugin: dict[str, object] = {
        "$schema": SCHEMA, "name": "demo-plugin", "version": version,
    }
    if compat:
        plugin["extensions"] = {"com.uwork": {"component_compat": compat}}
    files: dict[str, bytes] = {
        "capability.json": json.dumps({
            "capability_id": pid, "kind": "plugin", "version": version,
            "display_name": f"插件 {pid}",
        }).encode(),
        "plugin.json": json.dumps(plugin).encode(),
        "skills/greet/SKILL.md": (
            f"---\nname: greet\ndescription: 演示技能\n---\nbody {version}\n"
        ).encode(),
    }
    if include_mcp:
        files["mcp.json"] = json.dumps({
            "$schema": MCP_SCHEMA,
            "mcpServers": {"srv": {"type": "stdio", "command": "./bin/s"}},
        }).encode()
    with zipfile.ZipFile(path, "w") as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return path


def _account_dir(data_root: Path) -> Path:
    account_dir = data_root / "accounts" / ACCOUNT
    init_databases(account_dir)
    return account_dir


@pytest.fixture
def data_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    return root


@pytest.fixture
def account_dir(data_root: Path) -> Path:
    return _account_dir(data_root)


def _refs(data_root: Path, cid: str) -> list[dict[str, object]]:
    with sqlite3.connect(data_root / "install.db") as conn:
        row = conn.execute(
            "SELECT references_json FROM business_capability_install"
            " WHERE capability_id=?", (cid,)).fetchone()
    return json.loads(str(row[0]))


def test_marketplace_plugin_with_components_installs(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    archive = _archive(tmp_path / "p.zip")
    installer = PluginInstaller(CapabilityInstaller(
        data_root, account_dir=account_dir, platform_public_key=_PUB))
    result = installer.install_plugin(
        archive, PID, "marketplace", signature=_signed(archive))
    assert result.status == "installed"
    actions = {c.capability_id: c.action for c in result.components}
    assert actions == {GREET_CID: "installed", SRV_CID: "installed"}
    assert {e["ref_id"] for e in _refs(data_root, GREET_CID)} == {PID}
    assert {e["ref_id"] for e in _refs(data_root, SRV_CID)} == {PID}


def test_marketplace_plugin_without_signature_still_rejected(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    archive = _archive(tmp_path / "p.zip")
    installer = PluginInstaller(CapabilityInstaller(
        data_root, account_dir=account_dir, platform_public_key=_PUB))
    try:
        installer.install_plugin(archive, PID, "marketplace")
    except Exception as exc:  # noqa: BLE001
        assert getattr(exc, "code", None) == "CAPABILITY_SIGNATURE_REQUIRED"
    else:
        raise AssertionError("marketplace 缺签必须拒绝")


def test_reconcile_skips_conflict_components(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    installer = PluginInstaller(CapabilityInstaller(
        data_root, account_dir=account_dir))
    installer.install_plugin(_archive(tmp_path / "p.zip"), PID, "organization")
    result = installer.install_plugin(
        _archive(tmp_path / "q.zip", pid=QID, version="2.0.0"), QID, "organization")
    assert any(c.capability_id == GREET_CID and c.action == "conflict"
               for c in result.components)
    assert {e["ref_id"] for e in _refs(data_root, GREET_CID)} == {PID}
    report = reconcile(data_root, account_dir)
    assert {e["ref_id"] for e in _refs(data_root, GREET_CID)} == {PID}
    assert not any(
        a.action == "rederive_reference" and a.capability_id == GREET_CID
        for a in report.actions)


def test_reconcile_skips_unsatisfied_component_version(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    installer = PluginInstaller(CapabilityInstaller(
        data_root, account_dir=account_dir))
    installer.install_plugin(_archive(tmp_path / "p.zip"), PID, "organization")
    installer.install_plugin(
        _archive(tmp_path / "q.zip", pid=QID, version="1.5.0",
                 compat={"skill:greet": ">=2.0 <3.0"}),
        QID, "organization")
    with sqlite3.connect(data_root / "install.db") as conn:
        conn.execute(
            "UPDATE business_capability_install SET conflict=NULL WHERE capability_id=?",
            (QID,))
        conn.commit()
    report = reconcile(data_root, account_dir)
    assert {e["ref_id"] for e in _refs(data_root, GREET_CID)} == {PID}
    assert not any(
        a.action == "rederive_reference" and a.capability_id == GREET_CID
        for a in report.actions)


def test_reconcile_ignores_custom_versions_backup(
    data_root: Path, account_dir: Path
) -> None:
    """N0：自定义导入/编辑写入 .uwork-versions 备份后，对账复验不误标 broken。"""
    from uwork_kernel.capability.custom import CustomCapabilityManager

    installer = CapabilityInstaller(
        data_root, scope="account", account_dir=account_dir,
        before_install=lambda: None)
    manager = CustomCapabilityManager(installer, signing_secret=b"n0-secret")
    skill = manager.create_custom(
        {"kind": "skill", "display_name": "自定义技能", "description": "演示",
         "instructions": "# 指令\n正文"}, "custom", confirmed=True, method="form")
    connector = manager.create_custom(
        {"kind": "connector", "display_name": "自定义连接器",
         "mcp_type": "http", "url": "https://parse.internal/mcp"},
        "custom", confirmed=True, method="form")
    for created in (skill, connector):
        versions = (
            account_dir / "capabilities"
            / ("skills" if created.kind == "skill" else "connectors")
            / created.capability_id / ".uwork-versions")
        assert (versions / f"{created.version}.zip").is_file()

    report = reconcile(data_root, account_dir)
    assert skill.capability_id not in report.broken
    assert connector.capability_id not in report.broken
    with sqlite3.connect(account_dir / "platform.db") as conn:
        rows = dict(conn.execute(
            "SELECT capability_id, status FROM business_capability_install"
            " WHERE scope='account'").fetchall())
    assert rows[skill.capability_id] == "installed"
    assert rows[connector.capability_id] == "installed"


def test_account_startup_reconcile_runs(
    data_root: Path, account_dir: Path, tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """P2c：账号运行时启动即对账（漂移内容标 broken；自定义版本备份不误伤）。"""
    from uwork_kernel.assembly.app import build_app
    from uwork_kernel.capability.custom import CustomCapabilityManager

    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    installer = CapabilityInstaller(
        data_root, scope="account", account_dir=account_dir,
        before_install=lambda: None)
    manager = CustomCapabilityManager(installer, signing_secret=b"startup-secret")
    custom = manager.create_custom(
        {"kind": "skill", "display_name": "启动对账", "description": "演示",
         "instructions": "# 指令\n正文"}, "custom", confirmed=True, method="form")
    drift_id = "skillbroken2"
    drift = tmp_path / "drift-skill.zip"
    with zipfile.ZipFile(drift, "w") as zf:
        zf.writestr("capability.json", json.dumps({
            "capability_id": drift_id, "kind": "skill", "version": "1.0.0",
            "display_name": "漂移技能"}))
        zf.writestr("SKILL.md", "---\nname: drift\ndescription: d\n---\nbody\n")
    installer.install(drift, drift_id, "custom")
    (account_dir / "capabilities" / "skills" / drift_id / "SKILL.md").write_text(
        "tampered", encoding="utf-8")

    build_app(
        data_root, secret=b"startup-secret-0123456789abcdef",
        server_url="http://127.0.0.1:1", account_id=ACCOUNT)

    with sqlite3.connect(account_dir / "platform.db") as conn:
        statuses = dict(conn.execute(
            "SELECT capability_id, status FROM business_capability_install"
            " WHERE scope='account'").fetchall())
    assert statuses[custom.capability_id] == "installed"
    assert statuses[drift_id] == "broken"
