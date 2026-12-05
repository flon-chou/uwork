"""执行根工作区（§8.3）：产物 cwd＝execution_root，能力分区留账号内部根。"""

from __future__ import annotations

from pathlib import Path

import pytest

from uwork_kernel.space_workspace import ExecutionWorkspaceManager


async def test_workdir_is_execution_root_and_state_stays_internal(tmp_path: Path) -> None:
    account = tmp_path / "accounts" / "acc"
    account.mkdir(parents=True)
    space = tmp_path / "user-space"
    space.mkdir()
    manager = ExecutionWorkspaceManager(
        str(account), resolve_execution_root=lambda _sid: str(space)
    )
    workspace = await manager.get_workspace("acc", "agent1", "session1")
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
    roots = {"session-a": str(root_a), "session-b": str(root_b)}
    manager = ExecutionWorkspaceManager(
        str(account), resolve_execution_root=lambda sid: roots[sid]
    )
    try:
        first = await manager.get_workspace("acc", "agent1", "session-a")
        second = await manager.get_workspace("acc", "agent1", "session-b")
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
        str(account), resolve_execution_root=lambda _sid: pytest.fail("不应解析执行根")
    )
    try:
        workspace = await manager.get_workspace("acc", "agent1", "")
        assert workspace.workdir == str(account / "agents" / "agent1")
    finally:
        await manager.close_all()