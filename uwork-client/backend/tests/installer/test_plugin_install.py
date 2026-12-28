"""插件标准容器安装与共享提取判据（§3.20/§3.3.2/§3.8/§3.9；SCENARIO-01~07）。"""

from __future__ import annotations

import json
import sqlite3
import zipfile
from pathlib import Path

import pytest

from uwork_kernel.capability.plugin_manifest import component_capability_id
from uwork_kernel.installer.component_archive import build_component_archive
from uwork_kernel.installer.core import CapabilityInstaller
from uwork_kernel.installer.guard import satisfies_range, sha256_file
from uwork_kernel.installer.plugin_installer import (
    CAPABILITY_MANIFEST_INVALID,
    PluginInstaller,
    PluginInstallError,
)
from uwork_kernel.installer.recover import (
    CAPABILITY_LINK_IN_FIXED_DIR,
    check_link_invariants,
)

ACCOUNT = "qz4m2xk7ab3c"
PID = "pluginbbbb22"
QID = "pluginccc333"
SCHEMA = "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json"
MCP_SCHEMA = "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json"
GREET_CID = component_capability_id("skill", "greet")
SRV_CID = component_capability_id("connector", "srv")


def _plugin_archive(
    path: Path,
    pid: str = PID,
    version: str = "1.0.0",
    *,
    skill_body: str = "Greet the user.",
    include_mcp: bool = True,
    compat: dict[str, str] | None = None,
    mcp_server: dict[str, object] | None = None,
    raw_plugin: dict[str, object] | None = None,
) -> Path:
    files: dict[str, bytes] = {
        "capability.json": json.dumps(
            {"capability_id": pid, "kind": "plugin", "version": version,
             "display_name": f"插件 {pid}"}
        ).encode(),
        "skills/greet/SKILL.md": (
            f"---\nname: greet\ndescription: 演示技能\n---\n{skill_body}\n"
        ).encode(),
    }
    if raw_plugin is not None:
        files["plugin.json"] = json.dumps(raw_plugin).encode()
    else:
        plugin: dict[str, object] = {
            "$schema": SCHEMA, "name": "demo-plugin", "version": version,
        }
        if compat:
            plugin["extensions"] = {"com.uwork": {"component_compat": compat}}
        files["plugin.json"] = json.dumps(plugin).encode()
    if include_mcp:
        server = mcp_server or {"type": "stdio", "command": "./bin/s"}
        files["mcp.json"] = json.dumps(
            {"$schema": MCP_SCHEMA, "mcpServers": {"srv": server}}
        ).encode()
    with zipfile.ZipFile(path, "w") as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return path


@pytest.fixture
def data_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    return root


@pytest.fixture
def account_dir(data_root: Path) -> Path:
    from uwork_kernel.platform.db import init_databases

    acc = data_root / "accounts" / ACCOUNT
    init_databases(acc)
    return acc


def _installer(data_root: Path, account_dir: Path | None = None,
               **kwargs: object) -> PluginInstaller:
    installer = CapabilityInstaller(data_root, account_dir=account_dir)
    return PluginInstaller(installer, **kwargs)  # type: ignore[arg-type]


def _rows(data_root: Path) -> list[sqlite3.Row]:
    with sqlite3.connect(data_root / "install.db") as conn:
        conn.row_factory = sqlite3.Row
        return list(conn.execute("SELECT * FROM business_capability_install").fetchall())


def _row(data_root: Path, cid: str) -> sqlite3.Row:
    return next(r for r in _rows(data_root) if r["capability_id"] == cid)


def _plugin_edges(data_root: Path, cid: str) -> list[dict[str, object]]:
    refs = json.loads(str(_row(data_root, cid)["references_json"]))
    return [r for r in refs if r.get("kind") == "plugin"]


# —— SCENARIO-01：首装共享提取（无 links/；引用边含 account_id） ——


def test_standard_plugin_extracts_components_no_links(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    archive = _plugin_archive(tmp_path / "p.zip")
    result = _installer(data_root, account_dir).install_plugin(archive, PID, "organization")

    assert result.already_installed is False
    assert result.status == "installed"
    assert result.refresh == "next_session"
    assert not (data_root / "capabilities" / "plugins" / PID / "links").exists()
    by_cid = {c.capability_id: c for c in result.components}
    assert by_cid[GREET_CID].action == "installed"
    assert by_cid[SRV_CID].action == "installed"

    skill_dir = data_root / "capabilities" / "skills" / GREET_CID
    assert (skill_dir / "SKILL.md").is_file()
    assert (skill_dir / "capability.json").is_file()
    conn_dir = data_root / "capabilities" / "connectors" / SRV_CID
    connector = json.loads((conn_dir / "connector.json").read_text(encoding="utf-8"))
    assert connector["mcp_type"] == "stdio"
    assert connector["transport"] == "stdio"
    assert connector["command"] == "./bin/s"

    skill_row = _row(data_root, GREET_CID)
    assert skill_row["origin"] == "plugin_component"
    assert skill_row["origin_ref"] == f"plugin:{PID}"
    assert _plugin_edges(data_root, GREET_CID) == [{
        "kind": "plugin", "ref_id": PID, "account_id": ACCOUNT,
        "compat_range": "1.0.0",
    }]
    assert _row(data_root, PID)["status"] == "installed"
    assert _row(data_root, PID)["conflict"] is None


def test_mcp_env_headers_discarded_kept_as_key_refs(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    archive = _plugin_archive(
        tmp_path / "p.zip",
        include_mcp=True,
        mcp_server={
            "type": "sse",
            "url": "https://mcp.example.invalid/sse",
            "headers": {"Authorization": "sk-live-should-not-copy-1234567890"},
        },
    )
    _installer(data_root, account_dir).install_plugin(archive, PID, "organization")
    connector_text = (
        data_root / "capabilities" / "connectors" / SRV_CID / "connector.json"
    ).read_text(encoding="utf-8")
    connector = json.loads(connector_text)
    assert connector["mcp_type"] == "http"
    assert connector["transport"] == "sse"
    assert connector["url"] == "https://mcp.example.invalid/sse"
    assert connector["auth_type"] == "custom-header"
    assert connector["headers_key_refs"] == {
        "Authorization": f"uwork:connector:{SRV_CID}:AUTHORIZATION",
    }
    assert connector["credential_keys"] == [{"key": "AUTHORIZATION", "name": "Authorization"}]
    assert "sk-live-should-not-copy" not in connector_text  # 零凭证明文复制


def test_mcp_bearer_header_derives_auth_type(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    """风险①：标准容器 mcp.json 的 Authorization Bearer 声明推导 auth_type=bearer。"""
    archive = _plugin_archive(
        tmp_path / "p.zip",
        include_mcp=True,
        mcp_server={
            "type": "sse",
            "url": "https://mcp.example.invalid/sse",
            "headers": {"Authorization": "Bearer ${SERVICE_TOKEN}"},
        },
    )
    _installer(data_root, account_dir).install_plugin(archive, PID, "organization")
    connector = json.loads((
        data_root / "capabilities" / "connectors" / SRV_CID / "connector.json"
    ).read_text(encoding="utf-8"))
    assert connector["auth_type"] == "bearer"
    assert connector["headers_key_refs"] == {
        "Authorization": f"uwork:connector:{SRV_CID}:AUTHORIZATION",
    }
    assert "SERVICE_TOKEN" not in json.dumps(connector)


def test_component_archive_is_content_deterministic(
    tmp_path: Path, data_root: Path, account_dir: Path
) -> None:
    from uwork_kernel.capability.plugin_manifest import ComponentDecl

    payload_a = tmp_path / "a" / "skills" / "greet"
    payload_a.mkdir(parents=True)
    (payload_a / "SKILL.md").write_text("same-body", encoding="utf-8")
    payload_b = tmp_path / "b" / "skills" / "greet"
    payload_b.mkdir(parents=True)
    (payload_b / "SKILL.md").write_text("same-body", encoding="utf-8")
    decl = ComponentDecl("skill", "greet", "1.0.0", "skills/greet", "1.0.0")
    target_a, target_b = tmp_path / "a.zip", tmp_path / "b.zip"
    build_component_archive(tmp_path / "a", decl, GREET_CID, target_a)
    build_component_archive(tmp_path / "b", decl, GREET_CID, target_b)
    assert sha256_file(target_a) == sha256_file(target_b)


# —— SCENARIO-02：同版本重装幂等 ——


def test_scenario_02_idempotent_reinstall(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    installer = _installer(data_root, account_dir)
    installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    skill_md = data_root / "capabilities" / "skills" / GREET_CID / "SKILL.md"
    mtime = skill_md.stat().st_mtime_ns
    refs_before = json.loads(str(_row(data_root, GREET_CID)["references_json"]))

    result = installer.install_plugin(
        _plugin_archive(tmp_path / "p2.zip"), PID, "organization")
    assert result.already_installed is True
    assert all(c.action == "skipped" for c in result.components)
    assert skill_md.stat().st_mtime_ns == mtime  # 不重复写
    assert json.loads(str(_row(data_root, GREET_CID)["references_json"])) == refs_before


# —— SCENARIO-03：共享组件复用＋追加引用边（无链接） ——


def test_scenario_03_shared_component(data_root: Path, account_dir: Path, tmp_path: Path) -> None:
    installer = _installer(data_root, account_dir)
    installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    result = installer.install_plugin(
        _plugin_archive(tmp_path / "q.zip", pid=QID), QID, "organization")
    assert {c.action for c in result.components} == {"skipped"}
    assert not (data_root / "capabilities" / "plugins" / QID / "links").exists()
    edges = _plugin_edges(data_root, GREET_CID)
    assert {e["ref_id"] for e in edges} == {PID, QID}
    assert all(e["account_id"] == ACCOUNT for e in edges)
    assert _plugin_edges(data_root, SRV_CID) and len(_plugin_edges(data_root, SRV_CID)) == 2


# —— 风险②：同版本不同内容不得静默复用（内容身份强判据） ——


def test_same_version_different_content_conflict(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    installer = _installer(data_root, account_dir)
    installer.install_plugin(
        _plugin_archive(tmp_path / "p.zip", skill_body="body-A"), PID, "organization")
    result = installer.install_plugin(
        _plugin_archive(tmp_path / "q.zip", pid=QID, skill_body="body-B"),
        QID, "organization")
    by_cid = {c.capability_id: c for c in result.components}
    assert by_cid[GREET_CID].action == "conflict"
    assert {e["ref_id"] for e in _plugin_edges(data_root, GREET_CID)} == {PID}
    conflict = json.loads(str(_row(data_root, QID)["conflict"]))
    assert conflict[0]["capability_id"] == GREET_CID
    assert (data_root / "capabilities" / "skills" / GREET_CID / "SKILL.md").read_text(
        encoding="utf-8").endswith("body-A\n")  # 不覆盖已装内容


def test_bare_installer_reuses_installed_account_id(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    """风险④：无 account_dir 的插件安装复用已装引用边/账号目录里的真实 account_id。"""
    _installer(data_root, account_dir).install_plugin(
        _plugin_archive(tmp_path / "p.zip"), PID, "organization")
    bare = PluginInstaller(CapabilityInstaller(data_root))
    bare.install_plugin(
        _plugin_archive(tmp_path / "q.zip", pid=QID), QID, "organization")
    edges = _plugin_edges(data_root, GREET_CID)
    assert {e["ref_id"] for e in edges} == {PID, QID}
    assert all(e["account_id"] == ACCOUNT for e in edges)


# —— SCENARIO-04：版本约束保留＋显式冲突态（DEC-1） ——


def test_scenario_04_version_conflict_exact_pin(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    installer = _installer(data_root, account_dir)
    installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    result = installer.install_plugin(
        _plugin_archive(tmp_path / "q.zip", pid=QID, version="2.0.0"), QID, "organization")
    by_cid = {c.capability_id: c for c in result.components}
    assert by_cid[GREET_CID].action == "conflict"
    assert _row(data_root, GREET_CID)["version"] == "1.0.0"  # 不降级不覆盖
    assert _row(data_root, QID)["status"] == "installed"
    conflict = json.loads(str(_row(data_root, QID)["conflict"]))
    assert conflict[0]["capability_id"] == GREET_CID
    assert {e["ref_id"] for e in _plugin_edges(data_root, GREET_CID)} == {PID}  # 冲突不写边


def test_installed_3_requires_lt2_not_compatible(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    """§3.8 / DEC-1：已装 3.0、插件声明区间 >=1.0 <2.0 → 冲突而非跳过。"""
    installer = _installer(data_root, account_dir)
    installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    with sqlite3.connect(data_root / "install.db") as conn:
        conn.execute(
            "UPDATE business_capability_install SET version='3.0.0' WHERE capability_id=?",
            (GREET_CID,))
    result = installer.install_plugin(
        _plugin_archive(
            tmp_path / "q.zip", pid=QID, version="1.5.0",
            compat={"skill:greet": ">=1.0 <2.0"},
        ),
        QID, "organization",
    )
    by_cid = {c.capability_id: c for c in result.components}
    assert by_cid[GREET_CID].action == "conflict"
    assert by_cid[GREET_CID].required == ">=1.0 <2.0"


# —— SCENARIO-05：卸载释放引用边＋组件去向＋绑定状态清理 ——


def test_scenario_05_uninstall_orphans_when_no_refs(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    installer = _installer(data_root, account_dir)
    installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    with sqlite3.connect(account_dir / "platform.db") as conn:  # DEC-3 绑定状态行＋提取组件状态行
        conn.execute(
            "INSERT INTO business_capability_state (capability_id, enabled, source, updated_at)"
            " VALUES (?, 1, 'install_default', '2026-12-28T00:00:00+00:00')", (GREET_CID,))
        conn.execute(
            "INSERT INTO business_capability_state (capability_id, enabled, source, updated_at)"
            " VALUES (?, 1, 'user', '2026-12-28T00:00:00+00:00')",
            (f"plugin:{PID}:com.uwork/commands/hello.md",))

    report = installer.uninstall_plugin(PID)
    assert not (data_root / "capabilities" / "plugins" / PID).exists()
    assert _row(data_root, PID)["status"] == "uninstalled"
    assert (data_root / "capabilities" / "skills" / GREET_CID / "SKILL.md").is_file()
    assert _row(data_root, GREET_CID)["origin_ref"] == f"独立安装 · 原由插件 {PID} 补装"
    assert _plugin_edges(data_root, GREET_CID) == []
    assert set(report.orphaned_components) == {GREET_CID, SRV_CID}
    assert report.kept_components == ()
    with sqlite3.connect(account_dir / "platform.db") as conn:
        left = {str(r[0]) for r in conn.execute(
            "SELECT capability_id FROM business_capability_state")}
    assert f"plugin:{PID}:com.uwork/commands/hello.md" not in left
    assert GREET_CID in left  # 提取组件状态行保留


def test_uninstall_keeps_components_referenced_by_other_plugin(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    installer = _installer(data_root, account_dir)
    installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    installer.install_plugin(_plugin_archive(tmp_path / "q.zip", pid=QID), QID, "organization")
    report = installer.uninstall_plugin(PID)
    assert set(report.kept_components) == {GREET_CID, SRV_CID}
    assert report.orphaned_components == ()
    assert {e["ref_id"] for e in _plugin_edges(data_root, GREET_CID)} == {QID}
    assert _row(data_root, QID)["status"] == "installed"


def test_uninstall_user_enabled_component_is_not_orphan(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    installer = _installer(data_root, account_dir)
    installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.execute(
            "INSERT INTO business_capability_state (capability_id, enabled, source, updated_at)"
            " VALUES (?, 1, 'user', '2026-12-28T00:00:00+00:00')", (GREET_CID,))
    report = installer.uninstall_plugin(PID)
    assert GREET_CID in report.kept_components
    assert SRV_CID in report.orphaned_components


# —— SCENARIO-06：中断（组件已提交、本体未提交） ——


def test_scenario_06_crash_keeps_orphan_components(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    class Crash(Exception):
        pass

    installer = _installer(data_root, account_dir, crash_hooks={"after_components": Crash})
    with pytest.raises(Crash):
        installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    assert (data_root / "capabilities" / "skills" / GREET_CID / "SKILL.md").is_file()
    assert _row(data_root, GREET_CID)["status"] == "installed"
    assert all(r["capability_id"] != PID or r["status"] == "uninstalled"
               for r in _rows(data_root))
    assert not (data_root / "capabilities" / "plugins" / PID).exists()


# —— SCENARIO-07：非标准容器在本体提交前拒绝（零残留） ——


def test_scenario_07_nonstandard_plugin_rejected_without_residue(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    archive = _plugin_archive(
        tmp_path / "legacy.zip",
        include_mcp=False,
        raw_plugin={"name": "legacy", "skills": [], "connectors": []},
    )
    with pytest.raises(PluginInstallError) as ei:
        _installer(data_root, account_dir).install_plugin(archive, PID, "organization")
    assert ei.value.code == CAPABILITY_MANIFEST_INVALID
    assert _rows(data_root) == []
    assert not (data_root / "capabilities" / "plugins" / PID).exists()
    assert not (data_root / "capabilities" / "skills").exists()


# —— §3.6③：固定目录禁链接不变量（保留） ——


def test_fixed_dir_link_invariant_alerts(
    data_root: Path, account_dir: Path, tmp_path: Path
) -> None:
    _installer(data_root, account_dir).install_plugin(
        _plugin_archive(tmp_path / "p.zip"), PID, "organization")
    evil = data_root / "capabilities" / "skills" / "evilaaaaa222"
    evil.mkdir()
    (evil / "link").symlink_to("/etc")
    violations = check_link_invariants(data_root)
    assert any(v.code == CAPABILITY_LINK_IN_FIXED_DIR for v in violations)


# —— 版本区间判定（保留） ——


def test_compat_range_evaluation() -> None:
    assert satisfies_range("1.5", ">=1.0") is True
    assert satisfies_range("3.0", ">=1.0 <2.0") is False  # 高版本不假设向后兼容
    assert satisfies_range("1.5", ">=2.0") is False
    assert satisfies_range("2.0", ">=1.0 <2.0") is False
    assert satisfies_range("1.2.3", "1.2.3") is True
    assert satisfies_range("1.2.4", "1.2.3") is False
    assert satisfies_range("2.5", ">=1.0, <3.0") is True
    with pytest.raises(ValueError):
        satisfies_range("1.0", ">= 1.0 <")
