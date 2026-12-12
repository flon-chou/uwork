"""执行根工作区（§8.3）：产物 cwd＝execution_root，能力分区留账号内部根。"""

from __future__ import annotations

from pathlib import Path

import pytest

from uwork_kernel.platform.prompt_architecture import runtime_snapshot
from uwork_kernel.space.execution_root import (
    ExecutionWorkspaceManager,
    SpaceExecutionWorkspace,
    purge_official_skill_partitions,
)


async def test_workdir_is_execution_root_and_state_stays_internal(tmp_path: Path) -> None:
    account = tmp_path / "accounts" / "acc"
    account.mkdir(parents=True)
    space = tmp_path / "user-space"
    space.mkdir()
    manager = ExecutionWorkspaceManager(
        str(account), resolve_execution_root=lambda _wid: str(space)
    )
    workspace = await manager.get_workspace("acc", "agent1", "session1", "ws-1")
    try:
        assert workspace.workdir == str(space)
        assert await workspace.get_backend().getcwd() == str(space)
        assert workspace._skills_dir == str(account / "agents" / "agent1" / "skills")
        assert workspace._sessions_dir == str(account / "agents" / "agent1" / "sessions")
        assert workspace._mcp_file == str(account / "agents" / "agent1" / ".mcp")
        assert (account / "agents" / "agent1" / "skills" / ".seed").is_dir()
        assert not (space / "skills").exists()  # 用户执行根不被能力分区污染
    finally:
        await manager.close_all()


async def test_sessions_with_different_roots_do_not_share_workspace(
    tmp_path: Path,
) -> None:
    account = tmp_path / "accounts" / "acc"
    account.mkdir(parents=True)
    root_a = tmp_path / "root-a"
    root_b = tmp_path / "root-b"
    root_a.mkdir()
    root_b.mkdir()
    roots = {"ws-a": str(root_a), "ws-b": str(root_b)}
    manager = ExecutionWorkspaceManager(
        str(account), resolve_execution_root=lambda wid: roots[wid]
    )
    try:
        first = await manager.get_workspace("acc", "agent1", "session-a", "ws-a")
        second = await manager.get_workspace("acc", "agent1", "session-b", "ws-b")
        assert first is not second
        assert first.workdir == str(root_a)
        assert second.workdir == str(root_b)
    finally:
        await manager.close_all()


async def test_management_scope_without_session_uses_internal_root(
    tmp_path: Path,
) -> None:
    account = tmp_path / "accounts" / "acc"
    account.mkdir(parents=True)
    manager = ExecutionWorkspaceManager(
        str(account), resolve_execution_root=lambda _wid: pytest.fail("不应解析执行根")
    )
    try:
        workspace = await manager.get_workspace("acc", "agent1", "")
        assert workspace.workdir == str(account / "agents" / "agent1")
    finally:
        await manager.close_all()

async def test_reset_clears_internal_state_but_keeps_user_root(tmp_path: Path) -> None:
    account = tmp_path / "accounts" / "acc"
    account.mkdir(parents=True)
    space = tmp_path / "user-space"
    space.mkdir()
    (space / "user-file.txt").write_text("keep", encoding="utf-8")
    manager = ExecutionWorkspaceManager(
        str(account), resolve_execution_root=lambda _wid: str(space)
    )
    try:
        ws = await manager.get_workspace("acc", "agent1", "s1", "ws-1")
        assert (account / "agents" / "agent1" / "skills").is_dir()
        await ws.reset()
        assert (space / "user-file.txt").read_text(encoding="utf-8") == "keep"
        assert not (account / "agents" / "agent1" / "skills").exists()
    finally:
        await manager.close_all()


async def test_session_instructions_true_layout_and_boundary(tmp_path: Path) -> None:
    workspace = SpaceExecutionWorkspace(
        workdir=str(tmp_path / "exec"), state_root=str(tmp_path / "state")
    )
    text = await workspace.get_instructions()
    assert "reusable skills" not in text
    assert str(tmp_path / "exec") in text
    assert "导入" in text
    assert workspace._skills_dir.startswith(str(tmp_path / "state"))


def test_runtime_snapshot_no_cwd_duplication() -> None:
    text = runtime_snapshot(
        permission_mode="default", working_directories=["/x"], billable=True
    )
    assert "产物工作目录" not in text


async def test_close_evicts_all_execution_roots_of_workspace_id(tmp_path: Path) -> None:
    """同一实例重绑执行根后旧缓存仍在：close 按实例清掉全部执行根实例。"""
    account = tmp_path / "accounts" / "acc"
    account.mkdir(parents=True)
    roots = [str(tmp_path / "r1"), str(tmp_path / "r2")]
    for path in roots:
        Path(path).mkdir()
    remaining = list(roots)
    manager = ExecutionWorkspaceManager(
        str(account), resolve_execution_root=lambda _wid: remaining.pop(0)
    )
    try:
        await manager.get_workspace("acc", "agent1", "s1", workspace_id="shared-ws")
        await manager.get_workspace("acc", "agent1", "s1", workspace_id="shared-ws")
        assert len(manager._cache) == 2
        await manager.close("shared-ws")
        assert manager._cache == {}
    finally:
        await manager.close_all()


async def test_worker_inherits_leader_workspace_instance(tmp_path: Path) -> None:
    account = tmp_path / "accounts" / "acc"
    account.mkdir(parents=True)
    leader_root = tmp_path / "leader-root"
    leader_root.mkdir()
    seen: list[str] = []

    def resolve(workspace_id: str) -> str | None:
        seen.append(workspace_id)
        return str(leader_root) if workspace_id == "uwdraft_leader" else None

    manager = ExecutionWorkspaceManager(str(account), resolve_execution_root=resolve)
    try:
        worker = await manager.get_workspace(
            "acc", "agent-worker", "session-worker", "uwdraft_leader"
        )
        assert worker.workdir == str(leader_root)
        assert seen == ["uwdraft_leader"]
    finally:
        await manager.close_all()


async def test_official_instance_without_binding_uses_agent_default(tmp_path: Path) -> None:
    account = tmp_path / "accounts" / "acc"
    account.mkdir(parents=True)
    manager = ExecutionWorkspaceManager(
        str(account), resolve_execution_root=lambda _wid: None
    )
    try:
        workspace = await manager.get_workspace(
            "acc", "agent-x", "session-x", "official-minted"
        )
        assert workspace.workdir == str(account / "agents" / "agent-x")
    finally:
        await manager.close_all()


def test_purge_official_skill_partitions_removes_legacy_dirs(tmp_path: Path) -> None:
    account = tmp_path / "account"
    for agent in ("a1", "a2"):
        skills = account / "agents" / agent / "skills"
        (skills / ".seed" / "x").mkdir(parents=True)
        (skills / agent).mkdir()
        (account / "agents" / agent / ".mcp").write_text("{}", encoding="utf-8")
        (account / "agents" / agent / "sessions").mkdir()
    (account / "agents" / "a3" / "sessions").mkdir(parents=True)  # 无技能分区的 agent 不受影响

    purge_official_skill_partitions(account)

    assert not any((account / "agents" / a / "skills").exists() for a in ("a1", "a2", "a3"))
    assert (account / "agents" / "a1" / ".mcp").is_file()
    assert (account / "agents" / "a1" / "sessions").is_dir()
    purge_official_skill_partitions(account)  # 幂等：无技能分区时无副作用
    assert (account / "agents" / "a1" / ".mcp").is_file()
