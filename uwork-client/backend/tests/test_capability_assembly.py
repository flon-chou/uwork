"""启停与装配判据（T-b04；US-CLI-37/39；§3.2.1/§3.11.1；EVIDENCE-11 红验；BV-4）。

- 交集装配：启用单源 ∩ 物理安装 ∩ 组织策略 → 逐能力目录 skill_paths（不传全根）；
- 装配前校验：启用清单含未安装项 → CAPABILITY_NOT_INSTALLED（不回退云端代理）；
- EVIDENCE-11：停用＝种子/运行副本双阶段撤销（default＋各 agent 分区逐个
  remove_skill；负例对照＝只过滤下次输入时旧副本仍可调用）；
- BV-4：策略外启用内核层拒绝（绕过界面直调内核）；
- 启停端点：写云端单源（GET→改→PUT 全量数组）＋本地缓存（§3.11.1 契约）。
"""

from __future__ import annotations

import asyncio
import json
import sqlite3
import zipfile
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.capability_assembly import (
    CAPABILITY_NOT_INSTALLED,
    CAPABILITY_POLICY_DENIED,
    PREFERENCE_SYNC_FAILED,
    AssemblyInput,
    build_enable_disable_router,
    revoke_skill_copies,
    skill_name_of,
)
from uwork_kernel.installer_api import build_installer_router
from uwork_kernel.installer_core import CapabilityInstaller

ACCOUNT = "qz4m2xk7ab3c"
SKILL_A = "skillaaaa222"
SKILL_B = "skillbbbb333"


def _skill_md(name: str) -> bytes:
    return f"---\nname: {name}\ndescription: 演示\n---\n# {name}\n".encode()


def _install_skill(data_root: Path, cid: str, name: str, installer: CapabilityInstaller,
                   tmp: Path) -> None:
    archive = tmp / f"{cid}.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("capability.json", json.dumps(
            {"capability_id": cid, "kind": "skill", "version": "1.0.0",
             "display_name": name}).encode())
        zf.writestr("SKILL.md", _skill_md(name))
    installer.install(archive, cid, "organization")


@pytest.fixture
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    account_dir = root / "accounts" / ACCOUNT
    from uwork_kernel.db import init_databases

    init_databases(account_dir)
    installer = CapabilityInstaller(root)
    _install_skill(root, SKILL_A, "skill-a", installer, tmp_path)
    _install_skill(root, SKILL_B, "skill-b", installer, tmp_path)
    return root, account_dir, installer


def _set_enabled(account_dir: Path, enabled: list[str]) -> None:
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.execute(
            "INSERT OR REPLACE INTO system_preference_cache"
            " (account_id, payload_json, pref_version, fetched_at)"
            " VALUES (?, ?, 1, ?)",
            (ACCOUNT, json.dumps({"model": {}, "capability": {
                "pref_version": 1, "enabled_capability_ids": enabled}}),
             "2026-01-01T00:00:00+00:00"))


# —— 交集装配与装配前校验 ——


def test_build_intersects_enabled_installed_policy(env) -> None:
    root, account_dir, _ = env
    _set_enabled(account_dir, [SKILL_A])
    assembly = AssemblyInput(root, account_dir)
    dirs = assembly.build()
    assert [d.name for d in dirs] == [SKILL_A]  # 逐能力目录（不传全根）
    assert (dirs[0] / "SKILL.md").is_file()


def test_build_policy_intersection(env) -> None:
    root, account_dir, _ = env
    _set_enabled(account_dir, [SKILL_A, SKILL_B])
    assembly = AssemblyInput(root, account_dir,
                             allowed_capability_ids={SKILL_A})  # 组织白名单
    assert [d.name for d in assembly.build()] == [SKILL_A]


def test_verify_enabled_uninstalled_rejected_no_fallback(env) -> None:
    root, account_dir, _ = env
    _set_enabled(account_dir, [SKILL_A, "skillcccc444"])  # c 未安装
    assembly = AssemblyInput(root, account_dir)
    with pytest.raises(Exception) as ei:  # 装配前校验：CAPABILITY_NOT_INSTALLED
        assembly.build_or_raise()
    assert getattr(ei.value, "code", "") == CAPABILITY_NOT_INSTALLED
    # 不回退：build 视图仍可用（供管理面展示），但装配校验整轮拒绝
    assert isinstance(assembly.build(), list)


# —— EVIDENCE-11：双阶段副本撤销 ——


def _equip_workspace(env, workdir: Path, agents: list[str]) -> None:
    from agentscope.workspace import LocalWorkspace

    root, _, _ = env
    async def equip() -> None:
        ws = LocalWorkspace(workdir=str(workdir))  # 单实例：分区索引内存一致
        for cid in (SKILL_A, SKILL_B):
            await ws.add_skill(str(root / "capabilities" / "skills" / cid))
            for agent in agents:
                await ws.add_skill(
                    str(root / "capabilities" / "skills" / cid), agent_id=agent)
    asyncio.run(equip())


def _partition_skills(workdir: Path, agent: str | None = None) -> list[str]:
    from agentscope.workspace import LocalWorkspace

    ws = LocalWorkspace(workdir=str(workdir))
    return sorted(
        s.name for s in asyncio.run(ws.list_skills(agent_id=agent)))


def test_evidence11_negative_control_filter_only_leaves_copies(env) -> None:
    """负例对照（红验基线）：只过滤下次输入，旧副本仍可调用。"""
    root, account_dir, _ = env
    workdir = account_dir / "agent1"
    workdir.mkdir(parents=True)
    _equip_workspace(env, workdir, ["agent2"])
    _set_enabled(account_dir, [SKILL_B])  # 停用 A＝只改启用单源
    assembly = AssemblyInput(root, account_dir)
    assert [d.name for d in assembly.build()] == [SKILL_B]  # 下次输入已过滤
    # 但旧副本（default＋agent 分区）仍可调用——这正是需要撤销的阶段
    assert "skill-a" in _partition_skills(workdir)
    assert "skill-a" in _partition_skills(workdir, "agent2")


def test_evidence11_revoke_removes_both_stages(env) -> None:
    """撤销后变红：default＋各 agent 分区逐个 remove_skill，旧副本不可再调用。"""
    root, _, _ = env
    workdir = env[1] / "agent1"
    workdir.mkdir(parents=True)
    _equip_workspace(env, workdir, ["agent2"])
    assert "skill-a" in _partition_skills(workdir)
    assert "skill-a" in _partition_skills(workdir, "agent2")

    revoke_skill_copies(root / "capabilities" / "skills" / SKILL_A, [workdir])
    assert "skill-a" not in _partition_skills(workdir)          # default 分区
    assert "skill-a" not in _partition_skills(workdir, "agent2")  # agent 分区
    assert "skill-b" in _partition_skills(workdir)              # 其余不受影响
    assert "skill-b" in _partition_skills(workdir, "agent2")


def test_skill_name_of_reads_frontmatter(env) -> None:
    root, _, _ = env
    # 官方 LocalSkillLoader 为协程面（瘦身轮替换自研正则），断言面不变
    assert asyncio.run(skill_name_of(root / "capabilities" / "skills" / SKILL_A)) == "skill-a"


# —— 启停端点（§3.18；§3.11.1 契约） ——


class FakeCloud:
    def __init__(self, allowed: set[str] | None) -> None:
        self.enabled: list[str] = []
        self.allowed = allowed
        self.puts: list[list[str]] = []

    def get_prefs(self, token: str) -> dict:
        return {"pref_version": 3, "enabled_capability_ids": list(self.enabled)}

    def put_prefs(self, token: str, payload: dict) -> dict:
        self.puts.append(list(payload["enabled_capability_ids"]))
        self.enabled = list(payload["enabled_capability_ids"])
        return {"pref_version": 4, "enabled_capability_ids": self.enabled}

    def org(self, token: str) -> dict | None:
        if self.allowed is None:
            return None
        return {"organization": {"id": "o", "name": "O", "status": "active"},
                "custom_capability_disabled": 0,
                "allowed_capability_ids": sorted(self.allowed)}


def _client(env, cloud: FakeCloud) -> TestClient:
    root, account_dir, _ = env
    app = FastAPI()
    app.include_router(build_enable_disable_router(
        AssemblyInput(root, account_dir),
        pref_get=cloud.get_prefs, pref_put=cloud.put_prefs, org_fetch=cloud.org))
    return TestClient(app)


def test_enable_disable_roundtrip(env) -> None:
    root, account_dir, _ = env
    cloud = FakeCloud(allowed=None)
    client = _client(env, cloud)

    resp = client.post(f"/v1/capabilities/{SKILL_A}/enable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 200, resp.text
    assert cloud.puts == [[SKILL_A]]  # 全量数组后写胜出
    # 本地缓存同步（§3.11.1：云端保存成功后事务外刷新缓存）
    with sqlite3.connect(account_dir / "platform.db") as conn:
        payload = json.loads(conn.execute(
            "SELECT payload_json FROM system_preference_cache WHERE account_id=?",
            (ACCOUNT,)).fetchone()[0])
    assert payload["capability"]["enabled_capability_ids"] == [SKILL_A]
    assert AssemblyInput(root, account_dir).build()  # 装配面即时反映

    resp = client.post(f"/v1/capabilities/{SKILL_A}/disable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 200
    assert cloud.puts[-1] == []
    workdir = account_dir / "agent9"
    workdir.mkdir()
    _equip_workspace(env, workdir, [])
    revoke_skill_copies(root / "capabilities" / "skills" / SKILL_A, [workdir])


def test_capabilities_list_carries_enabled_flag(env) -> None:
    root, account_dir, _ = env
    _set_enabled(account_dir, [SKILL_A, SKILL_B])
    cloud = FakeCloud(allowed=None)
    cloud.enabled = [SKILL_A, SKILL_B]
    assembly = AssemblyInput(root, account_dir)
    app = FastAPI()
    app.include_router(build_installer_router(root, enabled_ids=assembly.enabled_ids))
    app.include_router(build_enable_disable_router(
        assembly, pref_get=cloud.get_prefs, pref_put=cloud.put_prefs, org_fetch=cloud.org))
    client = TestClient(app)

    disabled = client.post(
        f"/v1/capabilities/{SKILL_A}/disable", headers={"x-uwork-cloud-token": "t"}
    )
    assert disabled.status_code == 200, disabled.text
    listed = client.get("/v1/capabilities")
    assert listed.status_code == 200, listed.text
    rows = {row["capability_id"]: row for row in listed.json()["capabilities"]}
    assert rows[SKILL_A]["enabled"] is False
    assert rows[SKILL_B]["enabled"] is True


def test_bv4_policy_outside_enable_rejected_at_kernel(env) -> None:
    """BV-4 内核层：策略外启用绕过界面直调内核被拒（三层拒绝第③层）。"""
    cloud = FakeCloud(allowed={SKILL_A})  # 白名单外＝SKILL_B
    client = _client(env, cloud)
    resp = client.post(f"/v1/capabilities/{SKILL_B}/enable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 403
    assert resp.json()["detail"]["code"] == CAPABILITY_POLICY_DENIED
    assert cloud.puts == []  # 未触达云端写


def test_sync_failure_reports_preference_sync_failed(env) -> None:
    def broken_get(token: str) -> dict:
        raise OSError("network down")

    root, account_dir, _ = env
    app = FastAPI()
    app.include_router(build_enable_disable_router(
        AssemblyInput(root, account_dir), pref_get=broken_get))
    client = TestClient(app)
    resp = client.post(f"/v1/capabilities/{SKILL_A}/enable",
                       headers={"x-uwork-cloud-token": "t"})
    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == PREFERENCE_SYNC_FAILED
