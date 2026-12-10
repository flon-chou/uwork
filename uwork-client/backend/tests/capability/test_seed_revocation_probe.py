"""§3.2.1 `.seed` 播种撤销探针（钉版 AgentScope 2.0.12；隔离数据根；只用官方公开面）。

本文件是**探针取证**，不是产品验收：它记录官方公开撤销面在当前钉版下的实际覆盖范围，
判定「停用后旧副本是否仍可发现/可调用」。结论决定停用隔离分支（设计 §3.2.1）：

- ①–⑤ 全部满足 → 残留不可达，可按公开面实施停用撤销；
- 任一项仍可发现/可调用（含 `.seed` 复活）→ **停设计门**：不私删官方目录、不宣称
  「停用即不可装配/不可调用」，向上游提交复现与诉求。

本文件只断言**当前钉版实测行为**（特征化测试）：官方若修复 `.seed` 移除面，
`test_new_partition_revives_from_seed` 会失败，届时按新结论重走设计门。

2026-12-09 追加核证：公开面唯一能清掉 `.seed` 的入口是 `Workspace.reset()`，
但它连带删除 `.mcp`／`sessions/`／`data/`（offload 面），且 reset 与重建之间
任何一次 `list_skills` 都会把分区永久毒化为空（`_EQUIP_PARTITION_SHIM`：分区目录
已存在即视为「已装备」，种子缺失时只建空目录）。故 reset() 不构成安全公开组合。
"""

from __future__ import annotations

import base64
import os
from pathlib import Path

import pytest
from agentscope.app.workspace_manager import LocalWorkspaceManager
from agentscope.message import Base64Source, DataBlock

SKILL_A = "probe-skill-a"
SKILL_B = "probe-skill-b"


def _make_skill(root: Path, name: str) -> str:
    directory = root / name
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "SKILL.md").write_text(
        f"---\nname: {name}\ndescription: {name.upper().replace('-', '_')}_DESCRIPTION\n"
        f"---\n\n# {name}\n\nbody\n",
        encoding="utf-8",
    )
    return str(directory)


async def _names(workspace: object, agent_id: str | None) -> list[str]:
    skills = await workspace.list_skills(agent_id=agent_id)  # type: ignore[attr-defined]
    return sorted(skill.name for skill in skills)


@pytest.fixture()
def probe_env(tmp_path: Path) -> dict[str, str]:
    skills_root = tmp_path / "skills"
    dir_a = _make_skill(skills_root, SKILL_A)
    dir_b = _make_skill(skills_root, SKILL_B)
    basedir = tmp_path / "workspaces"
    basedir.mkdir()
    return {"a": dir_a, "b": dir_b, "basedir": str(basedir)}


async def test_public_revocation_covers_equipped_partitions(probe_env: dict[str, str]) -> None:
    """① 同一工作区实例：官方 remove_skill 逐分区撤销后，已装备分区不再含被停用能力。"""
    manager = LocalWorkspaceManager(
        basedir=probe_env["basedir"], skill_paths=[probe_env["a"], probe_env["b"]]
    )
    workspace = await manager.get_workspace("u1", "agent-1", "s1")
    assert await _names(workspace, None) == [SKILL_A, SKILL_B]
    assert await _names(workspace, "agent-1") == [SKILL_A, SKILL_B]

    for partition in (None, "agent-1"):
        await workspace.remove_skill(SKILL_A, agent_id=partition)

    assert await _names(workspace, None) == [SKILL_B]
    assert await _names(workspace, "agent-1") == [SKILL_B]
    await manager.close(workspace.workspace_id)


async def test_new_workspace_instance_does_not_revive(probe_env: dict[str, str]) -> None:
    """② 新工作区实例（新执行根）且装配输入不再含该项：不复活。"""
    manager = LocalWorkspaceManager(basedir=probe_env["basedir"], skill_paths=[probe_env["b"]])
    workspace = await manager.get_workspace("u1", "agent-9", "s2")
    assert await _names(workspace, None) == [SKILL_B]
    assert await _names(workspace, "agent-9") == [SKILL_B]
    await manager.close(workspace.workspace_id)


async def test_new_partition_revives_from_seed(probe_env: dict[str, str]) -> None:
    """③ 新建分区：`.seed` 无公开移除面 → 被停用能力在新分区复活（当前钉版实测）。"""
    manager = LocalWorkspaceManager(
        basedir=probe_env["basedir"], skill_paths=[probe_env["a"], probe_env["b"]]
    )
    workspace = await manager.get_workspace("u1", "agent-1", "s1")
    for partition in (None, "agent-1"):
        await workspace.remove_skill(SKILL_A, agent_id=partition)
    assert await _names(workspace, "agent-1") == [SKILL_B]

    # 新 agent_id 分区首次出现时由 `.seed` 装备 → 复活
    assert await _names(workspace, "agent-2") == [SKILL_A, SKILL_B]
    await manager.close(workspace.workspace_id)


async def test_rebuilt_manager_keeps_clean_partitions_but_revives_new(
    probe_env: dict[str, str],
) -> None:
    """④ 重建管理器（等同内核重启）：已装备分区保持撤销结果；新分区仍由 `.seed` 复活。"""
    manager = LocalWorkspaceManager(
        basedir=probe_env["basedir"], skill_paths=[probe_env["a"], probe_env["b"]]
    )
    workspace = await manager.get_workspace("u1", "agent-1", "s1")
    workspace_id = workspace.workspace_id
    for partition in (None, "agent-1"):
        await workspace.remove_skill(SKILL_A, agent_id=partition)
    await manager.close(workspace_id)

    rebuilt = LocalWorkspaceManager(basedir=probe_env["basedir"], skill_paths=[probe_env["b"]])
    revived = await rebuilt.get_workspace("u1", "agent-1", "s1", workspace_id=workspace_id)
    assert await _names(revived, None) == [SKILL_B]
    assert await _names(revived, "agent-1") == [SKILL_B]
    assert await _names(revived, "agent-2") == [SKILL_A, SKILL_B]  # 新分区复活
    await rebuilt.close(workspace_id)


async def test_seed_dir_has_no_public_removal_surface(probe_env: dict[str, str]) -> None:
    """`.seed` 模板目录在公开面上不可移除：只有分区级 remove_skill。"""
    manager = LocalWorkspaceManager(
        basedir=probe_env["basedir"], skill_paths=[probe_env["a"], probe_env["b"]]
    )
    workspace = await manager.get_workspace("u1", "agent-1", "s1")
    await workspace.remove_skill(SKILL_A, agent_id=None)
    await workspace.remove_skill(SKILL_A, agent_id="agent-1")

    seed_dir = os.path.join(workspace.workdir, "skills", ".seed")  # noqa: SLF001
    assert os.path.isdir(seed_dir)
    assert SKILL_A in os.listdir(seed_dir)  # 种子副本仍在 → 新分区装备源未撤销
    await manager.close(workspace.workspace_id)


async def test_reset_is_the_only_public_seed_removal_but_wipes_offload_and_mcp(
    probe_env: dict[str, str],
) -> None:
    """`reset()` 是公开面上唯一能清 `.seed` 的入口，但连带删除 offload 面与 `.mcp`。"""
    manager = LocalWorkspaceManager(
        basedir=probe_env["basedir"], skill_paths=[probe_env["a"], probe_env["b"]]
    )
    workspace = await manager.get_workspace("u1", "agent-1", "s1")
    workdir = Path(workspace.workdir)
    (workdir / "user-report.md").write_text("用户产物", encoding="utf-8")
    offloaded = await workspace.offload_data_block(
        DataBlock(
            name="shot.png",
            source=Base64Source(
                data=base64.b64encode(b"PNGDATA").decode(), media_type="image/png"
            ),
        )
    )
    assert str(offloaded.source.url).startswith("workspace:///data/")
    assert (workdir / "data").is_dir()

    await workspace.reset()

    # `.seed` 随 skills/ 整棵删除（公开面唯一移除路径）
    assert not (workdir / "skills").exists()
    # 连带面：offload 数据与 MCP 持久声明一并消失
    assert not (workdir / "data").exists()
    assert not (workdir / "sessions").exists()
    assert not (workdir / ".mcp").exists()
    # 执行根内用户产物不动
    assert (workdir / "user-report.md").exists()
    # reset 不清 is_alive → 同一实例再 initialize() 早退，不重播种
    assert workspace.is_alive is True
    await manager.close(workspace.workspace_id)


async def test_reset_then_rebuild_keeps_effective_set_only(probe_env: dict[str, str]) -> None:
    """`reset()` → `close()` → 按有效集重建：新分区不再复活（③④ 转绿）。"""
    manager = LocalWorkspaceManager(
        basedir=probe_env["basedir"], skill_paths=[probe_env["a"], probe_env["b"]]
    )
    workspace = await manager.get_workspace("u1", "agent-1", "s1")
    workspace_id = workspace.workspace_id
    await workspace.reset()
    await manager.close(workspace_id)

    rebuilt = LocalWorkspaceManager(basedir=probe_env["basedir"], skill_paths=[probe_env["b"]])
    fresh = await rebuilt.get_workspace("u1", "agent-1", "s1", workspace_id=workspace_id)
    assert await _names(fresh, None) == [SKILL_B]
    assert await _names(fresh, "agent-1") == [SKILL_B]
    assert await _names(fresh, "agent-2") == [SKILL_B]  # ③ 不再复活
    assert sorted(os.listdir(Path(fresh.workdir) / "skills" / ".seed")) == [
        ".index",
        SKILL_B,
    ]
    await rebuilt.close(workspace_id)


async def test_list_skills_between_reset_and_rebuild_poisons_partitions(
    probe_env: dict[str, str],
) -> None:
    """reset 与重建之间任何一次 list_skills 都会把分区永久毒化为空（有效技能一起消失）。"""
    manager = LocalWorkspaceManager(
        basedir=probe_env["basedir"], skill_paths=[probe_env["a"], probe_env["b"]]
    )
    workspace = await manager.get_workspace("u1", "agent-1", "s1")
    workspace_id = workspace.workspace_id
    await workspace.reset()
    # 种子已不存在 → 官方 shim 只建空分区目录，且「目录存在即视为已装备」
    assert await _names(workspace, None) == []
    assert await _names(workspace, "agent-1") == []
    await manager.close(workspace_id)

    rebuilt = LocalWorkspaceManager(basedir=probe_env["basedir"], skill_paths=[probe_env["b"]])
    poisoned = await rebuilt.get_workspace("u1", "agent-1", "s1", workspace_id=workspace_id)
    # 种子已按有效集重建，但既有空分区不会被补回 → 有效技能也一并丢失
    assert sorted(os.listdir(Path(poisoned.workdir) / "skills" / ".seed")) == [
        ".index",
        SKILL_B,
    ]
    assert await _names(poisoned, None) == []
    assert await _names(poisoned, "agent-1") == []
    await rebuilt.close(workspace_id)
