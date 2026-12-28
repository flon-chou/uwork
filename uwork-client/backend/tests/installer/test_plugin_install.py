"""插件安装七步与软链接判据（T-b02；US-CLI-41；§3.3.2/§3.4/§3.5/§3.6/§3.8/§3.13）。

- SCENARIO-01~07 逐条自动化（§3.13 表）；
- 组件判定口径＝ID＋兼容区间（§3.8）：「已装 3.0、要求 >=1.0 <2.0」不得判兼容；
- §3.6 三条不变量红验：target 越界拒/未登记链接告警/固定目录内出现链接告警；
- 中断（组件已提交、本体未提交）保留待确认孤儿组件（§3.3.3）。
"""

from __future__ import annotations

import json
import sqlite3
import zipfile
from pathlib import Path

import pytest

from uwork_kernel.installer.core import CapabilityInstaller
from uwork_kernel.installer.guard import satisfies_range
from uwork_kernel.installer.links import (
    CAPABILITY_MANIFEST_INVALID,
    PluginInstaller,
    PluginInstallError,
)
from uwork_kernel.installer.recover import (
    CAPABILITY_LINK_ESCAPE,
    CAPABILITY_LINK_UNREGISTERED,
    check_link_invariants,
)

PID = "pluginbbbb22"
S1 = "skillaaaa222"
C1 = "connaaaaa222"
QID = "pluginccc333"


def _component_files(cid: str, kind: str, version: str, body: str = "demo") -> dict[str, bytes]:
    entry = "SKILL.md" if kind == "skill" else "connector.json"
    return {
        f"{kind}s/{cid}/capability.json": json.dumps(
            {"capability_id": cid, "kind": kind, "version": version,
             "display_name": f"{kind}-{cid}"}
        ).encode(),
        f"{kind}s/{cid}/{entry}": body.encode(),
        f"{kind}s/{cid}/payload.txt": f"{cid}-{version}".encode(),
    }


def _plugin_archive(
    path: Path,
    pid: str = PID,
    version: str = "1.0.0",
    components: list[dict[str, str]] | None = None,
) -> Path:
    """构造插件制品：capability.json(kind=plugin)＋plugin.json 组件清单＋组件载荷。"""
    components = components if components is not None else [
        {"capability_id": S1, "kind": "skill", "version": "1.0.0",
         "compat_range": ">=1.0", "path": f"skills/{S1}"},
        {"capability_id": C1, "kind": "connector", "version": "1.0.0",
         "compat_range": ">=1.0", "path": f"connectors/{C1}"},
    ]
    skills = [c for c in components if c["kind"] == "skill"]
    connectors = [c for c in components if c["kind"] == "connector"]
    files: dict[str, bytes] = {
        "capability.json": json.dumps(
            {"capability_id": pid, "kind": "plugin", "version": version,
             "display_name": f"插件 {pid}"}
        ).encode(),
        "plugin.json": json.dumps({"skills": skills, "connectors": connectors}).encode(),
        "plugin.py": b"# entry",
    }
    for comp in components:
        files.update(_component_files(comp["capability_id"], comp["kind"], comp["version"]))
    with zipfile.ZipFile(path, "w") as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return path


def test_plugin_manifest_validates_optional_declared_name(tmp_path: Path) -> None:
    """plugin.json 可选 name（V38）：存在须字符串/非空/≤128，畸形拒；缺失合法。"""
    payload = tmp_path / "payload"
    payload.mkdir()
    for bad in (123, "", "   ", "x" * 129):
        (payload / "plugin.json").write_text(
            json.dumps({"skills": [], "connectors": [], "name": bad}), encoding="utf-8")
        with pytest.raises(PluginInstallError) as ei:
            PluginInstaller.declared_components(payload)
        assert ei.value.code == CAPABILITY_MANIFEST_INVALID

    (payload / "plugin.json").write_text(
        json.dumps({"skills": [], "connectors": [], "name": "my-plugin"}), encoding="utf-8")
    assert PluginInstaller.declared_components(payload) == []

    (payload / "plugin.json").write_text(
        json.dumps({"skills": [], "connectors": []}), encoding="utf-8")
    assert PluginInstaller.declared_components(payload) == []


@pytest.fixture
def data_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    return root


def _installer(data_root: Path) -> PluginInstaller:
    return PluginInstaller(CapabilityInstaller(data_root))


def _rows(data_root: Path) -> list[sqlite3.Row]:
    with sqlite3.connect(data_root / "install.db") as conn:
        conn.row_factory = sqlite3.Row
        return list(
            conn.execute("SELECT * FROM business_capability_install").fetchall()
        )


def _row(data_root: Path, cid: str) -> sqlite3.Row:
    return next(r for r in _rows(data_root) if r["capability_id"] == cid)


# —— SCENARIO-01：首装（组件均未装→补装＋链接） ——


def test_scenario_01_first_install(data_root: Path, tmp_path: Path) -> None:
    archive = _plugin_archive(tmp_path / "p.zip")
    result = _installer(data_root).install_plugin(archive, PID, "organization")

    assert result.already_installed is False
    by_cid = {c.capability_id: c for c in result.components}
    assert by_cid[S1].action == "installed"
    assert by_cid[C1].action == "installed"
    # 组件实体入固定目录；来源=插件 P 补装（origin＋origin_ref）
    s1_dir = data_root / "capabilities" / "skills" / S1
    assert (s1_dir / "SKILL.md").is_file()
    s1_row = _row(data_root, S1)
    assert s1_row["origin"] == "plugin_component"
    assert s1_row["origin_ref"] == f"plugin:{PID}"
    # P 本体入 plugins/；links 含 s1、c1 相对链接（方案 A）
    links = data_root / "capabilities" / "plugins" / PID / "links"
    assert (links / S1).is_symlink()
    assert (links / C1).is_symlink()
    assert (links / S1).resolve() == s1_dir.resolve()
    # 插件行：组件清单＋链接清单落库
    p_row = _row(data_root, PID)
    assert p_row["kind"] == "plugin" and p_row["status"] == "installed"
    assert {item["component_id"] for item in json.loads(p_row["links_json"])} == {S1, C1}
    refs = json.loads(s1_row["references_json"])
    assert any(r["kind"] == "plugin" and r["ref_id"] == PID for r in refs)
    # 刷新提示：下一会话生效（§3.3.2 第 7 步）
    assert result.refresh == "next_session"


# —— SCENARIO-02：同版本重装幂等 ——


def test_scenario_02_idempotent_reinstall(data_root: Path, tmp_path: Path) -> None:
    installer = _installer(data_root)
    installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    s1_dir = data_root / "capabilities" / "skills" / S1
    marker_before = (s1_dir / "payload.txt").read_bytes()
    mtime = (s1_dir / "payload.txt").stat().st_mtime_ns

    result = installer.install_plugin(
        _plugin_archive(tmp_path / "p2.zip"), PID, "organization"
    )
    assert result.already_installed is True
    assert all(c.action == "skipped" for c in result.components)
    assert (s1_dir / "payload.txt").read_bytes() == marker_before
    assert (s1_dir / "payload.txt").stat().st_mtime_ns == mtime  # 不重复写


# —— SCENARIO-03：组件已装且兼容→跳过＋共享链接 ——


def test_scenario_03_shared_component(data_root: Path, tmp_path: Path) -> None:
    installer = _installer(data_root)
    installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")

    result = installer.install_plugin(
        _plugin_archive(tmp_path / "q.zip", pid=QID), QID, "organization"
    )
    by_cid = {c.capability_id: c for c in result.components}
    assert by_cid[S1].action == "skipped"  # 已由 P 补装（版本兼容）
    # Q/links 增加对既有 s1 实体的链接
    q_links = data_root / "capabilities" / "plugins" / QID / "links" / S1
    assert q_links.is_symlink()
    assert q_links.resolve() == (data_root / "capabilities" / "skills" / S1).resolve()
    # 安装记录标注共享：s1 行引用含 Q
    refs = json.loads(_row(data_root, S1)["references_json"])
    assert {r["ref_id"] for r in refs if r["kind"] == "plugin"} == {PID, QID}


# —— SCENARIO-04：版本冲突不降级不覆盖 ——


def test_scenario_04_version_conflict(data_root: Path, tmp_path: Path) -> None:
    installer = _installer(data_root)
    installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")

    result = installer.install_plugin(
        _plugin_archive(
            tmp_path / "q.zip", pid=QID,
            components=[{"capability_id": S1, "kind": "skill", "version": "2.1.0",
                         "compat_range": ">=2.0", "path": f"skills/{S1}"}],
        ),
        QID, "organization",
    )
    # 本机 1.5 场景用降版制品复现：先手工落 1.5 再要求 >=2.0
    by_cid = {c.capability_id: c for c in result.components}
    assert by_cid[S1].action == "conflict"
    # 不降级不覆盖：本地仍是 1.0.0，安装完成
    assert _row(data_root, S1)["version"] == "1.0.0"
    assert _row(data_root, QID)["status"] == "installed"
    conflict = json.loads(_row(data_root, QID)["conflict"])
    assert conflict and conflict[0]["capability_id"] == S1
    # 冲突绑定不建链接（本地版本不满足声明区间）
    assert not (data_root / "capabilities" / "plugins" / QID / "links" / S1).exists()


# —— SCENARIO-05：卸载只删插件目录，补装组件保留改标 ——


def test_scenario_05_uninstall_keeps_components(data_root: Path, tmp_path: Path) -> None:
    installer = _installer(data_root)
    installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    installer.install_plugin(_plugin_archive(tmp_path / "q.zip", pid=QID), QID, "organization")

    report = installer.uninstall_plugin(PID)
    assert not (data_root / "capabilities" / "plugins" / PID).exists()  # 只删插件目录
    assert _row(data_root, PID)["status"] == "uninstalled"
    # s1、c1 保留，来源改「独立安装 · 原由 P 补装」
    assert (data_root / "capabilities" / "skills" / S1 / "SKILL.md").is_file()
    assert _row(data_root, S1)["origin_ref"] == f"独立安装 · 原由插件 {PID} 补装"
    assert _row(data_root, C1)["origin_ref"] == f"独立安装 · 原由插件 {PID} 补装"
    # Q 不受影响（引用固定目录实体），其引用登记解除 P 侧后仍指向实体
    assert _row(data_root, QID)["status"] == "installed"
    refs = json.loads(_row(data_root, S1)["references_json"])
    assert {r["ref_id"] for r in refs if r["kind"] == "plugin"} == {QID}
    assert set(report.kept_components) == {S1, C1}


# —— SCENARIO-06：中断（staging 后进程被杀）——组件保留待确认孤儿 ——


def test_scenario_06_crash_keeps_orphan_components(data_root: Path, tmp_path: Path) -> None:
    class Crash(Exception):
        pass

    installer = PluginInstaller(
        CapabilityInstaller(data_root), crash_hooks={"after_components": Crash}
    )
    with pytest.raises(Crash):
        installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    # 已提交组件保留（待确认孤儿，不误删）；插件本体未提交不可装配
    assert (data_root / "capabilities" / "skills" / S1 / "SKILL.md").is_file()
    assert _row(data_root, S1)["status"] == "installed"
    assert all(r["capability_id"] != PID or r["status"] == "uninstalled"
               for r in _rows(data_root))  # 无活跃插件行
    assert not (data_root / "capabilities" / "plugins" / PID).exists()


# —— SCENARIO-07：链接降级（junction 不可用→复制＋links.json） ——


def test_scenario_07_link_fallback_copy(data_root: Path, tmp_path: Path) -> None:
    installer = PluginInstaller(
        CapabilityInstaller(data_root), link_mode="copy"
    )
    result = installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    links_dir = data_root / "capabilities" / "plugins" / PID / "links"
    assert (links_dir / S1).is_dir()  # 复制副本
    assert (links_dir / S1 / "SKILL.md").is_file()
    manifest = json.loads((links_dir / "links.json").read_text(encoding="utf-8"))
    assert manifest[S1]["type"] == "copy"
    assert {lk.type for lk in result.links} == {"copy"}
    assert result.degraded is True  # 界面提示「链接降级为复制」


# —— §3.8 兼容区间判定 ——


def test_compat_range_evaluation() -> None:
    assert satisfies_range("1.5", ">=1.0") is True
    assert satisfies_range("3.0", ">=1.0 <2.0") is False  # 高版本不假设向后兼容
    assert satisfies_range("1.5", ">=2.0") is False
    assert satisfies_range("2.0", ">=1.0 <2.0") is False
    assert satisfies_range("1.2.3", "1.2.3") is True
    assert satisfies_range("1.2.4", "1.2.3") is False
    assert satisfies_range("2.5", ">=1.0, <3.0") is True
    with pytest.raises(ValueError):
        satisfies_range("1.0", ">= 1.0 <")  # 非法区间


def test_installed_3_requires_lt2_not_compatible(data_root: Path, tmp_path: Path) -> None:
    """§3.8 验收：已装 3.0、插件要求 >=1.0 <2.0 → 冲突而非兼容跳过。"""
    installer = _installer(data_root)
    installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    # 本地 s1=3.0：直接更新行版本模拟
    with sqlite3.connect(data_root / "install.db") as conn:
        conn.execute(
            "UPDATE business_capability_install SET version='3.0.0'"
            " WHERE capability_id=?", (S1,))
    result = installer.install_plugin(
        _plugin_archive(
            tmp_path / "q.zip", pid=QID,
            components=[{"capability_id": S1, "kind": "skill", "version": "1.5.0",
                         "compat_range": ">=1.0 <2.0", "path": f"skills/{S1}"}],
        ),
        QID, "organization",
    )
    assert result.components[0].action == "conflict"


# —— §3.6 三条不变量（启动自检红验） ——


def test_invariant_unregistered_link_alerts(data_root: Path, tmp_path: Path) -> None:
    installer = _installer(data_root)
    installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    # 注入未登记链接（模拟篡改）
    rogue = data_root / "capabilities" / "plugins" / PID / "links" / "rogue"
    rogue.symlink_to("../../../../../outside")
    violations = check_link_invariants(data_root)
    assert any(v.code == CAPABILITY_LINK_UNREGISTERED for v in violations)


def test_invariant_link_escape_rejected(data_root: Path, tmp_path: Path) -> None:
    installer = _installer(data_root)
    installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    # 登记一个越界 target（links_json 篡改模拟）→ 自检告警拒绝
    with sqlite3.connect(data_root / "install.db") as conn:
        row = conn.execute(
            "SELECT links_json FROM business_capability_install WHERE capability_id=?",
            (PID,)).fetchone()
        links = json.loads(row[0])
        links[0]["target"] = "../../../../../outside"
        conn.execute(
            "UPDATE business_capability_install SET links_json=? WHERE capability_id=?",
            (json.dumps(links), PID))
    violations = check_link_invariants(data_root)
    assert any(v.code == CAPABILITY_LINK_ESCAPE for v in violations)


def test_invariant_fixed_dir_link_alerts(data_root: Path, tmp_path: Path) -> None:
    installer = _installer(data_root)
    installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    # 固定目录内出现链接 → 纯净性不变量告警
    evil = data_root / "capabilities" / "skills" / "evilaaaaa222"
    evil.mkdir()
    (evil / "link").symlink_to("/etc")
    violations = check_link_invariants(data_root)
    assert any("固定目录" in v.message for v in violations)


def test_link_creation_failure_raises(data_root: Path, tmp_path: Path,
                                      monkeypatch: pytest.MonkeyPatch) -> None:
    """macOS/Linux symlink 创建失败 → 显式 CAPABILITY_LINK_FAILED，不静默降级。"""
    def _fail(*args: object, **kwargs: object) -> None:
        raise OSError("no permission")

    monkeypatch.setattr("uwork_kernel.installer.links.os.symlink", _fail)
    installer = _installer(data_root)
    with pytest.raises(PluginInstallError) as ei:
        installer.install_plugin(_plugin_archive(tmp_path / "p.zip"), PID, "organization")
    assert ei.value.code == "CAPABILITY_LINK_FAILED"
