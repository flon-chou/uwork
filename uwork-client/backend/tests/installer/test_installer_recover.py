"""中断恢复与幂等修复判据（T-b05；§3.7/§3.3.3；SCENARIO-06 收口）。

七分支逐条＋边界负例：
- r1 staging 中断 → 重入收敛（op failed 可重试）、staging 清理、无误报孤儿；
- r2 installing 且目标符合新摘要 → 重放 SQL 提交（三态：新版可用）；
- r3 目标缺失而备份符合旧摘要 → 恢复旧版＋failed（三态：旧版可用）；
- r4 旧新均不可信 → broken＋证据保留（三态：明确 broken）；
- r5 无主目录 → quarantine；quarantine 无 TTL 自动删除（负例：不删）；
- r6 已提交内容与清单不符 → broken＋告警；
- r7 固定目录内出现链接 → 不变量告警（§3.6③；插件链接机器已退役）；
- r8 已终态 staging 才可清理（非终态保留负例）；
- r9 卸载中断 → 重放完成；
- r10 安装前对账接线：端点先 reconcile 再安装（stale 操作不再阻塞）。
"""

from __future__ import annotations

import json
import shutil
import sqlite3
import zipfile
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.api.installer import build_installer_router
from uwork_kernel.installer.core import CapabilityInstaller
from uwork_kernel.installer.plugin_installer import PluginInstaller
from uwork_kernel.installer.recover import reconcile

CID = "skillaaaa222"
PID = "pluginbbbb22"


def _manifest(cid: str = CID, version: str = "1.0.0") -> bytes:
    return json.dumps({"capability_id": cid, "kind": "skill", "version": version,
                       "display_name": "演示"}).encode()


def _archive(path: Path, cid: str = CID, version: str = "1.0.0",
             body: bytes = b"demo-body") -> Path:
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("capability.json", _manifest(cid, version))
        zf.writestr("SKILL.md", body)
    return path


class Crash(Exception):
    pass


@pytest.fixture
def data_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    return root


def _ops(data_root: Path) -> list[sqlite3.Row]:
    with sqlite3.connect(data_root / "install.db") as conn:
        conn.row_factory = sqlite3.Row
        return list(conn.execute(
            "SELECT * FROM business_capability_install_operation").fetchall())


def _rows(data_root: Path) -> list[sqlite3.Row]:
    with sqlite3.connect(data_root / "install.db") as conn:
        conn.row_factory = sqlite3.Row
        return list(conn.execute(
            "SELECT * FROM business_capability_install").fetchall())


def _row(data_root: Path, cid: str) -> sqlite3.Row:
    return next(r for r in _rows(data_root) if r["capability_id"] == cid)


# —— r1：staging 中断重入 ——


def test_r1_staging_interrupt_marks_retryable(data_root: Path, tmp_path: Path) -> None:
    installer = CapabilityInstaller(data_root, crash_hooks={"after_stage": Crash})
    with pytest.raises(Crash):
        installer.install(_archive(tmp_path / "a.zip"), CID, "organization")
    staging = Path(_ops(data_root)[0]["staging_path"]).parent
    assert staging.exists()

    report = reconcile(data_root)
    ops = _ops(data_root)
    assert ops[0]["stage"] == "failed" and "中断" in (ops[0]["error"] or "")
    assert not staging.exists()  # 已终态→staging 回收
    assert _row(data_root, CID)["status"] == "uninstalled"  # 占位非可用
    assert report.quarantined == ()  # 不误认成无主目录


# —— r2：installing 且目标符合新摘要 → 重放 SQL 提交 ——


def test_r2_replay_commit_new_version(data_root: Path, tmp_path: Path) -> None:
    installer = CapabilityInstaller(data_root)
    installer.install(_archive(tmp_path / "v1.zip"), CID, "organization")
    updater = CapabilityInstaller(data_root, crash_hooks={"after_switch": Crash})
    with pytest.raises(Crash):
        updater.update(_archive(tmp_path / "v2.zip", version="2.0.0",
                                body=b"new-body"), CID, "organization")
    target = data_root / "capabilities" / "skills" / CID
    assert (target / "SKILL.md").read_bytes() == b"new-body"  # 切换已发生

    report = reconcile(data_root)
    assert _row(data_root, CID)["version"] == "2.0.0"  # SQL 重放
    assert _row(data_root, CID)["status"] == "installed"
    assert _ops(data_root)[-1]["stage"] == "committed"
    assert any(a.action == "replay_commit" for a in report.actions)
    # 备份回收（终态）
    assert not (data_root / "tmp").exists() or not any(
        p.name.startswith("install-") for p in (data_root / "tmp").iterdir())


# —— r3：目标缺失而备份符合旧摘要 → 恢复旧版 ——


def test_r3_restore_old_version(data_root: Path, tmp_path: Path) -> None:
    installer = CapabilityInstaller(data_root)
    installer.install(_archive(tmp_path / "v1.zip"), CID, "organization")
    updater = CapabilityInstaller(data_root, crash_hooks={"after_backup": Crash})
    with pytest.raises(Crash):
        updater.update(_archive(tmp_path / "v2.zip", version="2.0.0",
                                body=b"new-body"), CID, "organization")
    target = data_root / "capabilities" / "skills" / CID
    assert not target.exists()  # 旧版已移备份

    reconcile(data_root)
    assert (target / "SKILL.md").read_bytes() == b"demo-body"  # 旧版恢复
    assert _row(data_root, CID)["version"] == "1.0.0"
    assert _row(data_root, CID)["status"] == "installed"
    assert _ops(data_root)[-1]["stage"] == "failed"  # 记录 failed 与原因


# —— r4：旧新均不可信 → broken ——


def test_r4_both_untrusted_marks_broken(data_root: Path, tmp_path: Path) -> None:
    installer = CapabilityInstaller(data_root)
    installer.install(_archive(tmp_path / "v1.zip"), CID, "organization")
    updater = CapabilityInstaller(data_root, crash_hooks={"after_switch": Crash})
    with pytest.raises(Crash):
        updater.update(_archive(tmp_path / "v2.zip", version="2.0.0",
                                body=b"new-body"), CID, "organization")
    target = data_root / "capabilities" / "skills" / CID
    (target / "SKILL.md").write_bytes(b"corrupted")  # 双侧摘要均不符

    reconcile(data_root)
    assert _row(data_root, CID)["status"] == "broken"  # 明确 broken，不猜内容
    op = _ops(data_root)[-1]
    assert op["stage"] == "failed"
    assert target.exists()  # 证据保留（不移不删）


# —— r5：无主目录 → quarantine；负例：不自动删除 ——


def test_r5_orphan_quarantined_not_deleted(data_root: Path) -> None:
    orphan = data_root / "capabilities" / "skills" / "orphanaaaa222"
    orphan.mkdir(parents=True)
    (orphan / "SKILL.md").write_bytes(b"orphan")

    report = reconcile(data_root)
    qpath = data_root / "quarantine" / "skills-orphanaaaa222"
    assert not orphan.exists()
    assert (qpath / "SKILL.md").read_bytes() == b"orphan"
    assert str(qpath) in [str(p) for p in report.quarantined]
    # 负例：quarantine 无 TTL 自动删除——再次对账不动隔离区
    report2 = reconcile(data_root)
    assert (qpath / "SKILL.md").exists()
    assert report2.quarantined == ()


# —— r6：已提交内容与清单不符 → broken ——


def test_r6_content_mismatch_marks_broken(data_root: Path, tmp_path: Path) -> None:
    installer = CapabilityInstaller(data_root)
    installer.install(_archive(tmp_path / "a.zip"), CID, "organization")
    target = data_root / "capabilities" / "skills" / CID
    (target / "SKILL.md").write_bytes(b"tampered")

    report = reconcile(data_root)
    assert _row(data_root, CID)["status"] == "broken"
    assert any(a.action == "content_mismatch" for a in report.actions)


# —— r7：固定目录内出现链接 → 不变量告警（插件链接机器已退役） ——


def test_r7_fixed_dir_link_reports_invariant_violation(
    data_root: Path, tmp_path: Path
) -> None:
    plugins = PluginInstaller(CapabilityInstaller(data_root))
    with zipfile.ZipFile(tmp_path / "p.zip", "w") as zf:
        zf.writestr("capability.json", json.dumps(
            {"capability_id": PID, "kind": "plugin", "version": "1.0.0",
             "display_name": "P"}))
        zf.writestr("plugin.json", json.dumps({
            "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
            "name": "p"}))
    plugins.install_plugin(tmp_path / "p.zip", PID, "organization")
    assert not (data_root / "capabilities" / "plugins" / PID / "links").exists()
    core = CapabilityInstaller(data_root)
    core.install(_archive(tmp_path / "a.zip"), CID, "organization")
    evil = data_root / "capabilities" / "skills" / CID / "roguelink"
    evil.symlink_to("../../../../../outside")

    report = reconcile(data_root)
    assert any("固定目录" in v.message for v in report.link_violations)
    assert _row(data_root, PID)["status"] == "installed"  # 不置插件 broken


# —— r7b：插件本体已提交、组件引用边未登记 → 按标准容器重派生（半写态对账） ——


def test_recover_rederives_reference_edges(data_root: Path, tmp_path: Path) -> None:
    from uwork_kernel.capability.plugin_manifest import component_capability_id
    from uwork_kernel.platform.db import init_databases

    account = "qz4m2xk7ab3c"
    account_dir = data_root / "accounts" / account
    init_databases(account_dir)
    plugins = PluginInstaller(
        CapabilityInstaller(data_root, account_dir=account_dir),
        crash_hooks={"after_body": Crash},
    )
    with zipfile.ZipFile(tmp_path / "p.zip", "w") as zf:
        zf.writestr("capability.json", json.dumps(
            {"capability_id": PID, "kind": "plugin", "version": "1.0.0",
             "display_name": "P"}))
        zf.writestr("plugin.json", json.dumps({
            "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
            "name": "demo-plugin", "version": "1.0.0"}))
        zf.writestr("skills/greet/SKILL.md",
                    "---\nname: greet\ndescription: d\n---\nbody\n")
    with pytest.raises(Crash):
        plugins.install_plugin(tmp_path / "p.zip", PID, "organization")
    greet = component_capability_id("skill", "greet")
    assert json.loads(_row(data_root, greet)["references_json"]) == []  # 边缺失半写态
    assert _row(data_root, PID)["status"] == "installed"

    report = reconcile(data_root, account_dir)
    refs = json.loads(_row(data_root, greet)["references_json"])
    assert refs == [{"kind": "plugin", "ref_id": PID, "account_id": account,
                     "compat_range": "1.0.0"}]
    assert any(a.action == "rederive_reference" for a in report.actions)
    report2 = reconcile(data_root, account_dir)
    assert not any(a.action == "rederive_reference" for a in report2.actions)
    assert json.loads(_row(data_root, greet)["references_json"]) == refs


def test_reconcile_bare_account_id_consistent(data_root: Path, tmp_path: Path) -> None:
    """风险④：裸调 reconcile（无 account_dir）重派生引用边的 account_id 与真实安装账号一致。"""
    from uwork_kernel.capability.plugin_manifest import component_capability_id
    from uwork_kernel.platform.db import init_databases

    account = "qz4m2xk7ab3c"
    account_dir = data_root / "accounts" / account
    init_databases(account_dir)
    plugins = PluginInstaller(
        CapabilityInstaller(data_root, account_dir=account_dir),
        crash_hooks={"after_body": Crash},
    )
    with zipfile.ZipFile(tmp_path / "p.zip", "w") as zf:
        zf.writestr("capability.json", json.dumps(
            {"capability_id": PID, "kind": "plugin", "version": "1.0.0",
             "display_name": "P"}))
        zf.writestr("plugin.json", json.dumps({
            "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
            "name": "demo-plugin", "version": "1.0.0"}))
        zf.writestr("skills/greet/SKILL.md",
                    "---\nname: greet\ndescription: d\n---\nbody\n")
    with pytest.raises(Crash):
        plugins.install_plugin(tmp_path / "p.zip", PID, "organization")
    greet = component_capability_id("skill", "greet")
    assert json.loads(_row(data_root, greet)["references_json"]) == []

    report = reconcile(data_root)  # 裸调：不传 account_dir
    refs = json.loads(_row(data_root, greet)["references_json"])
    assert refs == [{"kind": "plugin", "ref_id": PID, "account_id": account,
                     "compat_range": "1.0.0"}]
    assert all(str(r.get("account_id") or "") != "" for r in refs)
    assert any(a.action == "rederive_reference" for a in report.actions)

    reconcile(data_root)  # 幂等：不重复追加
    assert json.loads(_row(data_root, greet)["references_json"]) == refs


# —— r8：已终态 staging 才可清理（非终态负例在 r1 覆盖保留前态） ——


def test_r8_terminal_staging_cleaned(data_root: Path, tmp_path: Path) -> None:
    installer = CapabilityInstaller(data_root)
    installer.install(_archive(tmp_path / "a.zip"), CID, "organization")
    stale = data_root / "tmp" / "install-staleop0001"
    stale.mkdir(parents=True)
    (stale / "payload.txt").write_bytes(b"x")

    report = reconcile(data_root)
    assert not stale.exists()  # 无操作表引用＋已终态 → 可清理
    assert str(stale) in [str(p) for p in report.cleaned]


# —— r9：卸载中断重放 ——


def test_r9_uninstall_replay(data_root: Path, tmp_path: Path) -> None:
    installer = CapabilityInstaller(data_root)
    installer.install(_archive(tmp_path / "a.zip"), CID, "organization")
    target = data_root / "capabilities" / "skills" / CID
    with sqlite3.connect(data_root / "install.db") as conn:  # 模拟卸载中断
        install_id = _row(data_root, CID)["id"]
        conn.execute(
            "INSERT INTO business_capability_install_operation"
            " (id, install_id, scope, capability_id, operation_type, stage,"
            "  target_version, target_archive_sha256, target_path, staging_path,"
            "  created_at, updated_at)"
            " VALUES ('uninstallop01', ?, 'device', ?, 'uninstall', 'staging',"
            "  '1.0.0', ?, ?, ?, ?, ?)",
            (install_id, CID, "0" * 64, str(target), str(data_root / "tmp" / "x"),
             "2026-01-01T00:00:00+00:00", "2026-01-01T00:00:00+00:00"))
    shutil.rmtree(target)  # 已移备份位等价：目标缺失

    report = reconcile(data_root)
    assert _row(data_root, CID)["status"] == "uninstalled"
    assert any(a.action == "replay_uninstall" for a in report.actions)


# —— r10：安装前对账接线（端点先 reconcile 再安装） ——


def test_r10_endpoint_reconciles_before_install(
    data_root: Path, tmp_path: Path
) -> None:
    cache = data_root / "cache" / "browser-downloads"
    cache.mkdir(parents=True)
    archive = _archive(cache / "a.zip")
    from uwork_kernel.platform.db import init_install_db

    init_install_db(data_root)
    with sqlite3.connect(data_root / "install.db") as conn:  # stale 非终态操作
        conn.execute(
            "INSERT INTO business_capability_install"
            " (id, capability_id, kind, version, origin, scope, status, directory,"
            "  archive_sha256, installed_at)"
            " VALUES ('stale00000001', ?, 'skill', '0.9.0', 'marketplace', 'device',"
            "  'uninstalled', '', ?, ?)",
            (CID, "1" * 64, "2026-01-01T00:00:00+00:00"))
        conn.execute(
            "INSERT INTO business_capability_install_operation"
            " (id, install_id, scope, capability_id, operation_type, stage,"
            "  target_version, target_archive_sha256, target_path, staging_path,"
            "  created_at, updated_at)"
            " VALUES ('staleop000002', 'stale00000001', 'device', ?, 'install',"
            "  'verifying', '0.9.0', ?, ?, ?, ?, ?)",
            (CID, "1" * 64, str(data_root / "capabilities" / "skills" / CID),
             str(data_root / "tmp" / "install-staleop0002" / "payload"),
             "2026-01-01T00:00:00+00:00", "2026-01-01T00:00:00+00:00"))

    app = FastAPI()
    app.include_router(build_installer_router(data_root))
    resp = TestClient(app).post(
        "/v1/capabilities/install",
        json={"capability_id": CID, "archive_path": str(archive),
              "origin": "organization"},  # H-2：marketplace 缺签即拒（r10 只判对账）
    )
    assert resp.status_code == 200, resp.text  # 先对账收敛 stale 操作再安装
    assert resp.json()["version"] == "1.0.0"
