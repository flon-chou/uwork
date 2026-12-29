"""自持技能目录判据（US-CLI-37；§3.2.1）。

安装事实写真实安装器与本地 schema（ADR-022），不手搓平行契约夹具。
核心不变量：模型可见技能只由有效集决定，磁盘残留不参与判定。
"""

from __future__ import annotations

import asyncio
import json
import shutil
import sqlite3
import zipfile
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.builtin_skills import BUILTIN_ORIGIN, builtin_skill_sources
from uwork_kernel.capability.references import ReferenceDirectory, ReferenceError
from uwork_kernel.capability.skill_store import SkillStore
from uwork_kernel.capability.state import CapabilityStateStore
from uwork_kernel.installer.core import CapabilityInstaller
from uwork_kernel.platform import runtime_paths
from uwork_kernel.platform.db import init_databases
from uwork_kernel.space.execution_root import ExecutionWorkspaceManager

ACCOUNT = "qz4m2xk7ab3c"
SKILL_A = "skillaaaa222"
SKILL_B = "skillbbbb333"


def _skill_md(name: str) -> bytes:
    return f"---\nname: {name}\ndescription: 演示\n---\n# {name}\n正文\n".encode()


@pytest.fixture
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    account_dir = root / "accounts" / ACCOUNT
    init_databases(account_dir)
    return SimpleNamespace(
        root=root,
        account_dir=account_dir,
        state=CapabilityStateStore(account_dir / "platform.db"),
        installer=CapabilityInstaller(root),
        tmp=tmp_path,
        calls=[],
    )


def _install(env: SimpleNamespace, cid: str, name: str, *, version: str = "1.0.0",
             aux: str = "v1") -> None:
    archive = env.tmp / f"{cid}-{version}.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("capability.json", json.dumps(
            {"capability_id": cid, "kind": "skill", "version": version,
             "display_name": name}).encode())
        zf.writestr("SKILL.md", _skill_md(name))
        zf.writestr("references/a.md", aux)
    env.installer.install(archive, cid, "organization")


def _store(env: SimpleNamespace, org: Any = None, *,
           space_id: str | None = None) -> SkillStore:
    def org_fetch(token: str) -> Any:
        env.calls.append(token)
        return org

    directory = ReferenceDirectory(
        AssemblyInput(env.root, env.account_dir, state=env.state, space_id=space_id),
        org_fetch=org_fetch, token=lambda: "t",
        secrets=lambda ref: "", stdio_injectable=False)
    return SkillStore(runtime_paths.account_skills_dir(ACCOUNT), directory)


def _archive_sha(env: SimpleNamespace, cid: str) -> str:
    with sqlite3.connect(env.root / "install.db") as conn:
        row = conn.execute(
            "SELECT archive_sha256 FROM business_capability_install WHERE capability_id=?",
            (cid,)).fetchone()
    return str(row[0])


def _store_root() -> Path:
    return runtime_paths.account_skills_dir(ACCOUNT)


def _installed(entries: list[Any]) -> list[Any]:
    """已安装技能条目（排除随内核分发的内置技能，§3.12.4）。"""
    return [entry for entry in entries if entry.origin != BUILTIN_ORIGIN]


def _bundled_skill_names() -> list[str]:
    """随包分发的内置技能名（按资产枚举推导，新增内置技能不必改判据）。"""
    return sorted(source.name for source in builtin_skill_sources())


def _root_names() -> list[str]:
    return sorted(path.name for path in _store_root().iterdir())


async def test_enabled_skill_is_materialized_under_store_root(env: SimpleNamespace) -> None:
    _install(env, SKILL_A, "skill-a")
    entries = await _store(env).entries()

    assert [e.capability_id for e in _installed(entries)] == [SKILL_A]
    assert any(e.origin == BUILTIN_ORIGIN for e in entries)
    entry = _installed(entries)[0]
    assert entry.runtime_name == "skill-a"
    # 按内容寻址：条目名＝能力 ID＋安装记录的制品摘要前 12 位
    assert entry.path.name == f"{SKILL_A}-{_archive_sha(env, SKILL_A)[:12]}"
    assert entry.path.parent == _store_root()
    assert entry.skill.dir == str(entry.path)
    assert entry.skill.markdown.strip() == "# skill-a\n正文"
    assert (entry.path / "references" / "a.md").read_text() == "v1"
    # 安装清单与版本留档不属于技能内容，不进物化条目
    assert not (entry.path / "uwork-install.json").exists()
    assert not (entry.path / "capability.json").exists()


async def test_repeated_resolution_is_idempotent(env: SimpleNamespace) -> None:
    _install(env, SKILL_A, "skill-a")
    store = _store(env)
    first = await store.entries()
    second = await store.entries()
    assert [e.path for e in second] == [e.path for e in first]
    assert _root_names() == sorted(e.path.name for e in first)


async def test_disabled_skill_leaves_effective_set_and_store(env: SimpleNamespace) -> None:
    _install(env, SKILL_A, "skill-a")
    store = _store(env)
    entries = await store.entries()
    installed_path = _installed(entries)[0].path
    assert installed_path.is_dir()

    env.state.set_enabled(SKILL_A, False)
    after = await store.entries()
    assert _installed(after) == []
    assert not installed_path.exists()
    assert _root_names() == sorted(e.path.name for e in after)


async def test_disabled_then_uninstalled_skill_is_gone(env: SimpleNamespace) -> None:
    """B2：停用后再卸载，状态行保留但该技能不再进入有效集，物化条目一并删除。"""
    _install(env, SKILL_A, "skill-a")
    store = _store(env)
    assert await store.entries()

    env.state.set_enabled(SKILL_A, False)
    env.installer.uninstall(SKILL_A)
    assert env.state.disabled_ids() == {SKILL_A}
    after = await store.entries()
    assert _installed(after) == []
    assert _root_names() == sorted(e.path.name for e in after)


async def test_upgrade_replaces_entry_and_drops_old_content(env: SimpleNamespace) -> None:
    _install(env, SKILL_A, "skill-a", version="1.0.0", aux="v1")
    store = _store(env)
    old = _installed(await store.entries())[0].path

    _install(env, SKILL_A, "skill-a", version="2.0.0", aux="v2")
    entries = await store.entries()
    new = _installed(entries)[0]

    assert new.path != old
    assert not old.exists()
    assert (new.path / "references" / "a.md").read_text() == "v2"
    assert _root_names() == sorted(e.path.name for e in entries)


async def test_duplicate_skill_names_fall_back_to_capability_ids(env: SimpleNamespace) -> None:
    _install(env, SKILL_A, "same")
    _install(env, SKILL_B, "same")
    entries = _installed(await _store(env).entries())
    assert [(e.capability_id, e.runtime_name) for e in entries] == [
        (SKILL_A, f"cap_{SKILL_A}"), (SKILL_B, f"cap_{SKILL_B}")]


async def test_raw_name_occupying_a_fallback_name_also_falls_back(
    env: SimpleNamespace,
) -> None:
    """原名恰为其他能力的回退名时同样改用能力 ID，保证进入 Toolkit 的运行名唯一。"""
    skill_c = "skillcccc444"
    _install(env, SKILL_A, f"cap_{SKILL_B}")  # 占用 SKILL_B 的回退名
    _install(env, SKILL_B, "dup")
    _install(env, skill_c, "dup")
    entries = _installed(await _store(env).entries())
    assert [e.runtime_name for e in entries] == [
        f"cap_{SKILL_A}", f"cap_{SKILL_B}", f"cap_{skill_c}"]


async def test_policy_outside_skill_is_not_effective(env: SimpleNamespace) -> None:
    """组织空间门：白名单外技能在组织空间不可见；个人空间不受治理策略约束。"""
    _install(env, SKILL_A, "skill-a")
    org = {"organization": {"id": "o", "status": "active"},
           "allowed_capability_ids": []}
    personal = await _store(env, org).entries()
    assert [e.capability_id for e in _installed(personal)] == [SKILL_A]
    with sqlite3.connect(env.account_dir / "platform.db") as conn:
        conn.execute(
            "INSERT INTO business_space (id, owner_type, owner_id, name, kind,"
            " default_session_id, status, folder_limit, cloud_version, synced_at,"
            " created_at, updated_at) VALUES ('orgspace0001', 'organization', 'o',"
            " '组织空间', 'normal', NULL, 'active', 16, 1,"
            " '2026-12-28T00:00:00+00:00', '2026-12-28T00:00:00+00:00',"
            " '2026-12-28T00:00:00+00:00')")
        conn.commit()
    assert await _store(env, org, space_id="orgspace0001").entries() == []


async def test_without_installed_skills_policy_is_not_read(env: SimpleNamespace) -> None:
    store = _store(env, {"organization": {"status": "active"}})
    entries = await store.entries()
    assert sorted(e.skill.name for e in entries) == _bundled_skill_names()
    assert env.calls == []


async def test_foreign_entries_in_store_root_are_removed_and_never_visible(
    env: SimpleNamespace,
) -> None:
    _install(env, SKILL_A, "skill-a")
    legacy = _store_root() / "legacy"
    legacy.mkdir(parents=True)
    (legacy / "SKILL.md").write_text("---\nname: legacy\ndescription: 旧\n---\n旧")
    (_store_root() / "junk.txt").write_text("x")

    entries = await _store(env).entries()
    assert [e.runtime_name for e in _installed(entries)] == ["skill-a"]
    assert _root_names() == sorted(e.path.name for e in entries)


async def test_broken_skill_entity_is_skipped_without_blocking_others(
    env: SimpleNamespace,
) -> None:
    _install(env, SKILL_A, "skill-a")
    _install(env, SKILL_B, "skill-b")
    (env.root / "capabilities" / "skills" / SKILL_A / "SKILL.md").unlink()

    entries = await _store(env).entries()
    assert [e.capability_id for e in _installed(entries)] == [SKILL_B]


async def test_policy_read_failure_fails_closed(env: SimpleNamespace) -> None:
    _install(env, SKILL_A, "skill-a")

    def failing(token: str) -> Any:
        raise OSError("network down")

    directory = ReferenceDirectory(
        AssemblyInput(env.root, env.account_dir, state=env.state),
        org_fetch=failing, token=lambda: "t",
        secrets=lambda ref: "", stdio_injectable=False)
    with pytest.raises(ReferenceError) as exc:
        await SkillStore(_store_root(), directory).entries()
    assert exc.value.code == "CAPABILITY_REFERENCE_UNAVAILABLE"


def _legacy_seed(env: SimpleNamespace, agent: str = "agent1") -> Path:
    """旧官方种子残留（现状模型产物）：官方实现会据此装备新分区。"""
    legacy = env.account_dir / "agents" / agent / "skills" / ".seed" / "legacy"
    legacy.mkdir(parents=True)
    (legacy / "SKILL.md").write_text("---\nname: legacy\ndescription: 旧\n---\n旧")
    return legacy


async def test_workspace_lists_effective_set_and_ignores_legacy_seed(
    env: SimpleNamespace,
) -> None:
    from agentscope.workspace import LocalWorkspace

    _install(env, SKILL_A, "skill-a")
    _legacy_seed(env)
    manager = ExecutionWorkspaceManager(
        str(env.account_dir), resolve_execution_root=lambda sid: str(env.tmp / sid),
        skills=_store(env))
    workspace = await manager.get_workspace(ACCOUNT, "agent1", "session1")
    try:
        expected = sorted([*_bundled_skill_names(), "skill-a"])
        assert sorted(s.name for s in await workspace.list_skills(
            agent_id="agent1")) == expected
        assert sorted(s.name for s in await workspace.list_skills(
            agent_id="never-seen")) == expected
        assert sorted(s.name for s in await workspace.list_skills()) == expected
        # 覆写是隔离的承重点：官方实现仍会从旧种子复活
        assert [s.name for s in await LocalWorkspace.list_skills(
            workspace, agent_id="never-seen")] == ["legacy"]
    finally:
        await manager.close_all()


async def test_workspace_hides_disabled_then_uninstalled_skill_for_unseen_agent(
    env: SimpleNamespace,
) -> None:
    _install(env, SKILL_A, "skill-a")
    _legacy_seed(env)
    manager = ExecutionWorkspaceManager(
        str(env.account_dir), resolve_execution_root=lambda sid: str(env.tmp / sid),
        skills=_store(env))
    workspace = await manager.get_workspace(ACCOUNT, "agent1", "session1")
    try:
        assert await workspace.list_skills(agent_id="agent1")
        env.state.set_enabled(SKILL_A, False)
        env.installer.uninstall(SKILL_A)
        assert sorted(s.name for s in await workspace.list_skills(
            agent_id="never-seen")) == _bundled_skill_names()
    finally:
        await manager.close_all()


async def test_corrupted_entry_is_rebuilt_from_install_entity(env: SimpleNamespace) -> None:
    """物化条目损坏（正文缺失）时本轮跳过并删除条目，下一轮从安装实体重建。"""
    _install(env, SKILL_A, "skill-a")
    store = _store(env)
    entry = _installed(await store.entries())[0]
    (entry.path / "SKILL.md").unlink()

    after = await store.entries()
    assert _installed(after) == []
    assert not entry.path.exists()

    rebuilt = _installed(await store.entries())[0]
    assert rebuilt.path == entry.path
    assert rebuilt.skill.markdown.strip() == "# skill-a\n正文"


async def test_new_store_instance_reuses_materialized_entries(env: SimpleNamespace) -> None:
    """内核重启（新目录实例）：已有条目直接复用，不重拷。"""
    _install(env, SKILL_A, "skill-a")
    first_entries = await _store(env).entries()
    first = _installed(first_entries)[0]
    second = _installed(await _store(env).entries())[0]
    assert second.path == first.path
    assert _root_names() == sorted(e.path.name for e in first_entries)


async def test_accounts_have_independent_effective_sets(env: SimpleNamespace) -> None:
    """设备级安装实体共享；各账号按自己的本机启停状态得到各自的有效集。"""
    _install(env, SKILL_A, "skill-a")
    other = "qz4m2xk7ab4c"
    other_dir = env.root / "accounts" / other
    init_databases(other_dir)
    other_state = CapabilityStateStore(other_dir / "platform.db")
    other_directory = ReferenceDirectory(
        AssemblyInput(env.root, other_dir, state=other_state),
        org_fetch=lambda token: {}, token=lambda: "t",
        secrets=lambda ref: "", stdio_injectable=False)
    other_store = SkillStore(runtime_paths.account_skills_dir(other), other_directory)

    assert [e.capability_id for e in _installed(
        await _store(env).entries())] == [SKILL_A]
    assert [e.capability_id for e in _installed(
        await other_store.entries())] == [SKILL_A]

    other_state.set_enabled(SKILL_A, False)
    assert _installed(await other_store.entries()) == []
    assert [e.capability_id for e in _installed(
        await _store(env).entries())] == [SKILL_A]


async def test_concurrent_resolution_is_serialized(env: SimpleNamespace) -> None:
    _install(env, SKILL_A, "skill-a")
    _install(env, SKILL_B, "skill-b")
    store = _store(env)
    first, second = await asyncio.gather(store.entries(), store.entries())
    assert [e.path for e in first] == [e.path for e in second]
    assert not [p for p in _store_root().iterdir() if p.name.startswith(".staging-")]


async def test_materialization_failure_skips_one_skill_and_recovers(
    env: SimpleNamespace, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """单个技能物化失败不阻断其他技能；下一轮自动补齐。"""
    _install(env, SKILL_A, "skill-a")
    _install(env, SKILL_B, "skill-b")
    store = _store(env)
    real_copytree = shutil.copytree

    def flaky(*args, **kwargs):
        source = args[0] if args else kwargs["src"]
        if Path(source).name == SKILL_A:
            raise OSError("source vanished")
        return real_copytree(*args, **kwargs)

    monkeypatch.setattr("uwork_kernel.capability.skill_store.shutil.copytree", flaky)
    assert [e.capability_id for e in _installed(
        await store.entries())] == [SKILL_B]

    monkeypatch.setattr("uwork_kernel.capability.skill_store.shutil.copytree", real_copytree)
    assert [e.capability_id for e in _installed(
        await store.entries())] == [SKILL_A, SKILL_B]
