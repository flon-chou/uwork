"""§3.2.1 连接器/MCP 残留探针（钉版 AgentScope 2.0.12；隔离数据根；只用官方公开面）。

本文件是**探针取证**，不是产品验收：记录连接器面在当前钉版下「停用后旧副本是否仍可发现」
的真实覆盖范围。实测结论（2026-12-09）：

- 连接器**没有**与技能 `.seed` 等价的模板复活路径：持久面只有 `.mcp` 的逐
  (agent_id, session_id) 声明，可枚举、可逐个 `remove_mcp`；`default_mcps` 只在构造期给定。
- 只过滤 `default_mcps` **不够**：已分叉 (agent, session) 的 `.mcp` 声明会继续返回被停用连接器。
- 完整公开组合＝过滤 `default_mcps` ＋ 对 `.mcp` 每个 (agent, session) 逐个 `remove_mcp`
  → 新会话、已分叉会话、重建管理器后均不复活。
- `purge_session` 会忘掉声明并回落 `default_mcps`；`default_mcps` 未过滤即复活。
- `remove_mcp` 在管理实例上生效**不跨实例**：共享同一 `.mcp` 的存活会话实例仍按内存
  `_mcp_specs` 返回被撤销连接器，直到该实例被驱逐重建。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from agentscope.app.workspace_manager import LocalWorkspaceManager
from agentscope.mcp import HttpMCPConfig, MCPClient

CONN_A = "conn-a"
CONN_B = "conn-b"


def _mcp(name: str) -> MCPClient:
    """无状态 HTTP 客户端：`list_mcps` 不发起网络请求，探针可离线跑。"""
    return MCPClient(
        name=name,
        is_stateful=False,
        mcp_config=HttpMCPConfig(url=f"https://example.invalid/{name}/mcp"),
    )


async def _names(workspace: object, agent_id: str, session_id: str) -> list[str]:
    clients = await workspace.list_mcps(  # type: ignore[attr-defined]
        agent_id=agent_id, session_id=session_id
    )
    return sorted(client.name for client in clients)


def _declared(workdir: Path) -> dict[str, dict[str, list[str]]]:
    path = workdir / ".mcp"
    if not path.is_file():
        return {}
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    return {
        agent: {session: [e.get("name") for e in entries] for session, entries in sessions.items()}
        for agent, sessions in (data.get("mcps") or {}).items()
    }


@pytest.fixture()
def basedir(tmp_path: Path) -> str:
    root = tmp_path / "workspaces"
    root.mkdir()
    return str(root)


async def test_connector_has_no_seed_equivalent_template(basedir: str) -> None:
    """清空声明且 `default_mcps=[]` 后，含全新会话在内无任何连接器复活。"""
    manager = LocalWorkspaceManager(basedir=basedir, default_mcps=[_mcp(CONN_A), _mcp(CONN_B)])
    workspace = await manager.get_workspace("u1", "agent-1", "s1")
    workspace_id = workspace.workspace_id
    await workspace.remove_mcp(CONN_A, agent_id="agent-1", session_id="s1")
    await workspace.remove_mcp(CONN_B, agent_id="agent-1", session_id="s1")
    await manager.close(workspace_id)

    empty = LocalWorkspaceManager(basedir=basedir, default_mcps=[])
    fresh = await empty.get_workspace("u1", "agent-1", "s1", workspace_id=workspace_id)
    assert await _names(fresh, "agent-1", "s1") == []
    assert await _names(fresh, "agent-1", "s2") == []
    assert await _names(fresh, "agent-1", "s9") == []  # 全新会话也不复活
    await empty.close(workspace_id)


async def test_filtering_default_mcps_alone_leaves_diverged_session_reachable(
    basedir: str,
) -> None:
    """只过滤 `default_mcps`：已分叉 (agent, session) 的 `.mcp` 声明仍返回被停用连接器。"""
    manager = LocalWorkspaceManager(basedir=basedir, default_mcps=[_mcp(CONN_A), _mcp(CONN_B)])
    workspace = await manager.get_workspace("u1", "agent-1", "s1")
    workspace_id = workspace.workspace_id
    # 造出已分叉声明（历史装配/凭证刷新留下的分叉）
    await workspace.remove_mcp(CONN_B, agent_id="agent-1", session_id="s2")
    await manager.close(workspace_id)

    filtered = LocalWorkspaceManager(basedir=basedir, default_mcps=[_mcp(CONN_B)])
    reopened = await filtered.get_workspace("u1", "agent-1", "s1", workspace_id=workspace_id)
    assert await _names(reopened, "agent-1", "s1") == [CONN_B]  # 未分叉：干净
    assert await _names(reopened, "agent-1", "s2") == [CONN_A]  # 已分叉：残留可达
    assert await _names(reopened, "agent-1", "s3") == [CONN_B]  # 新会话：干净
    await filtered.close(workspace_id)


async def test_full_public_revocation_makes_connector_unreachable(basedir: str) -> None:
    """完整公开组合：过滤 `default_mcps` ＋ 逐 (agent, session) `remove_mcp` → 残留不可达。"""
    manager = LocalWorkspaceManager(basedir=basedir, default_mcps=[_mcp(CONN_A), _mcp(CONN_B)])
    workspace = await manager.get_workspace("u1", "agent-1", "s1")
    workspace_id = workspace.workspace_id
    workdir = Path(workspace.workdir)
    await workspace.remove_mcp(CONN_B, agent_id="agent-1", session_id="s2")
    await manager.close(workspace_id)

    filtered = LocalWorkspaceManager(basedir=basedir, default_mcps=[_mcp(CONN_B)])
    reopened = await filtered.get_workspace("u1", "agent-1", "s1", workspace_id=workspace_id)
    for agent_id, sessions in _declared(workdir).items():
        for session_id, names in sessions.items():
            if CONN_A in names:
                await reopened.remove_mcp(
                    CONN_A, agent_id=agent_id or None, session_id=session_id or None
                )
    assert await _names(reopened, "agent-1", "s1") == [CONN_B]
    assert await _names(reopened, "agent-1", "s2") == []
    assert await _names(reopened, "agent-1", "s3") == [CONN_B]
    await filtered.close(workspace_id)

    rebuilt = LocalWorkspaceManager(basedir=basedir, default_mcps=[_mcp(CONN_B)])
    after_restart = await rebuilt.get_workspace("u1", "agent-1", "s1", workspace_id=workspace_id)
    assert await _names(after_restart, "agent-1", "s1") == [CONN_B]
    assert await _names(after_restart, "agent-1", "s2") == []
    assert await _names(after_restart, "agent-1", "s9") == [CONN_B]
    await rebuilt.close(workspace_id)


async def test_purge_session_falls_back_to_default_mcps(basedir: str) -> None:
    """`purge_session` 忘掉声明后回落 `default_mcps`：未过滤即复活。"""
    manager = LocalWorkspaceManager(basedir=basedir, default_mcps=[_mcp(CONN_A), _mcp(CONN_B)])
    workspace = await manager.get_workspace("u1", "agent-1", "s1")
    workspace_id = workspace.workspace_id
    await workspace.remove_mcp(CONN_B, agent_id="agent-1", session_id="s2")
    await workspace.purge_session(agent_id="agent-1", session_id="s2")
    assert await _names(workspace, "agent-1", "s2") == [CONN_A, CONN_B]  # 回落未过滤默认面
    await manager.close(workspace_id)


async def test_remove_mcp_does_not_propagate_across_live_instances(basedir: str) -> None:
    """共享同一 `.mcp` 的存活会话实例不随管理实例的 `remove_mcp` 更新（内存 `_mcp_specs`）。"""
    manager = LocalWorkspaceManager(basedir=basedir, default_mcps=[_mcp(CONN_A), _mcp(CONN_B)])
    mgmt = await manager.get_workspace("u1", "agent-1", "", workspace_id="wid-mgmt")
    sess = await manager.get_workspace("u1", "agent-1", "s1", workspace_id="wid-sess")
    assert mgmt is not sess
    assert mgmt.workdir == sess.workdir

    await mgmt.remove_mcp(CONN_A, agent_id="agent-1", session_id="s1")
    assert await _names(mgmt, "agent-1", "s1") == [CONN_B]
    assert await _names(sess, "agent-1", "s1") == [CONN_A, CONN_B]  # 存活实例仍可达

    await manager.close("wid-sess")
    rebuilt = await manager.get_workspace("u1", "agent-1", "s1", workspace_id="wid-sess")
    assert await _names(rebuilt, "agent-1", "s1") == [CONN_B]  # 驱逐重建后才干净
    await manager.close_all()
