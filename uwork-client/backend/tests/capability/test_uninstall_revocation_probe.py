"""B2 特征化探针：停用 → 卸载 → 新 agent 分区，停用项是否仍进入模型可见面。

钉版 AgentScope 2.0.12；隔离数据根（tmp_path + UWORK_DATA_ROOT），不触碰用户开发库；
只用官方公开面 + 现成产品代码（不修改任何产品文件）。

结论（2026-12-09 实测）：
- 停用（安装实体仍在）→ `disabled_skill_digests()` 能算出指纹 → 本轮 Toolkit 过滤生效；
- 卸载（安装实体删除、状态行保留）→ 指纹算不出（`installed_capability` 返回 None）→
  过滤身份丢失；`.seed` 仍含该技能 → 新 agent 分区复活 → **进入模型可见面且可调用**；
- 反例：从未进过 `.seed` 的技能，卸载后新分区不复活。
"""

from __future__ import annotations

import shutil
from pathlib import Path

import pytest
from agentscope.app.workspace_manager import LocalWorkspaceManager
from agentscope.tool import Toolkit

from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.references import ReferenceDirectory
from uwork_kernel.capability.state import CapabilityStateStore
from uwork_kernel.platform.db import init_databases

CID_SEEDED = "b2seeded00001"
CID_NEVER = "b2never000001"
NAME_SEEDED = "b2-seeded-skill"
NAME_NEVER = "b2-never-skill"


def _write_skill(data_root: Path, cid: str, name: str) -> Path:
    directory = data_root / "capabilities" / "skills" / cid
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "SKILL.md").write_text(
        f"---\nname: {name}\ndescription: {name.upper()}_DESCRIPTION\n---\n\n# {name}\n\nbody\n",
        encoding="utf-8",
    )
    return directory


def _directory(assembly: AssemblyInput) -> ReferenceDirectory:
    return ReferenceDirectory(
        assembly,
        org_fetch=lambda token: {},
        token=lambda: "",
        secrets=lambda ref: "",
        stdio_injectable=False,
    )


async def _model_face(ws, directory: ReferenceDirectory, agent_id: str) -> dict[str, object]:
    """复刻 round.py::_assemble 无引用分支 + 官方 get_toolkit 的 basic 组来源。"""
    toolkit = Toolkit(
        tools=await ws.list_tools(),
        skills_or_loaders=await ws.list_skills(agent_id=agent_id),
        mcps=await ws.list_mcps(agent_id=agent_id, session_id="s1"),
    )
    base_basic = toolkit.tool_groups[0]
    filtered = await directory.filter_default_face(base_basic)
    rebuilt = toolkit if filtered is None else Toolkit(
        tools=list(base_basic.tools),
        skills_or_loaders=filtered[0],
        mcps=filtered[1],
        tool_groups=toolkit.tool_groups[1:],
    )
    instructions = await rebuilt.get_skill_instructions() or ""
    return {
        "rebuilt": filtered is not None,
        "digests": len(directory.disabled_skill_digests()),
        "skills": sorted(s.name for s in await rebuilt.tool_groups[0].list_skills()),
        "schemas": sorted(
            str(s.get("function", {}).get("name", s)) for s in await rebuilt.get_tool_schemas()
        ),
        "in_instructions": NAME_SEEDED in instructions,
    }


@pytest.fixture()
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, object]:
    data_root = tmp_path / "data_root"
    account_dir = data_root / "accounts" / "acc1"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    init_databases(account_dir)
    state = CapabilityStateStore(account_dir / "platform.db")
    assembly = AssemblyInput(data_root, account_dir, state=state)
    seeded = _write_skill(data_root, CID_SEEDED, NAME_SEEDED)
    never = _write_skill(data_root, CID_NEVER, NAME_NEVER)
    state.initialize_many([CID_SEEDED, CID_NEVER], source="install_default")
    return {
        "data_root": data_root,
        "state": state,
        "assembly": assembly,
        "directory": _directory(assembly),
        "seeded": seeded,
        "never": never,
    }


async def test_disable_with_installed_entity_is_filtered(env: dict[str, object]) -> None:
    """停用且安装实体仍在：指纹可算 → 本轮可发现面不含该项。"""
    manager = LocalWorkspaceManager(
        basedir=str(env["data_root"] / "workspaces"),  # type: ignore[operator]
        skill_paths=[str(env["seeded"])],
    )
    ws = await manager.get_workspace("u1", "agent-1", "s1")
    env["state"].set_enabled(CID_SEEDED, False)  # type: ignore[attr-defined]

    face = await _model_face(ws, env["directory"], "agent-1")  # type: ignore[arg-type]
    assert face["rebuilt"] is True
    assert face["digests"] == 1
    assert face["skills"] == []
    assert "Skill" not in face["schemas"]
    assert face["in_instructions"] is False
    await manager.close(ws.workspace_id)


async def test_uninstall_breaks_filter_identity_and_seed_revives(
    env: dict[str, object],
) -> None:
    """卸载后指纹算不出 + `.seed` 仍含该项 → 新 agent 分区复活并进入模型可见面。"""
    manager = LocalWorkspaceManager(
        basedir=str(env["data_root"] / "workspaces"),  # type: ignore[operator]
        skill_paths=[str(env["seeded"])],
    )
    ws = await manager.get_workspace("u1", "agent-1", "s1")
    workdir = Path(ws.workdir)
    env["state"].set_enabled(CID_SEEDED, False)  # type: ignore[attr-defined]
    # 卸载：删安装实体；状态行保留（api/installer.py:313 口径）
    shutil.rmtree(env["seeded"])  # type: ignore[arg-type]

    assert env["state"].disabled_ids() == {CID_SEEDED}  # type: ignore[attr-defined]
    assert env["directory"].disabled_skill_digests() == set()  # type: ignore[attr-defined]
    assert NAME_SEEDED in {p.name for p in (workdir / "skills" / ".seed").iterdir()}

    revived = sorted(s.name for s in await ws.list_skills(agent_id="agent-2"))
    assert revived == [NAME_SEEDED]

    face = await _model_face(ws, env["directory"], "agent-2")  # type: ignore[arg-type]
    assert face["rebuilt"] is False  # 无停用指纹 → 不重建 Toolkit
    assert face["digests"] == 0
    assert face["skills"] == [NAME_SEEDED]
    assert "Skill" in face["schemas"]  # 模型可调用
    assert face["in_instructions"] is True  # 技能指令注入系统提示
    await manager.close(ws.workspace_id)


async def test_seed_is_append_only_across_manager_rebuild(env: dict[str, object]) -> None:
    """重建管理器（等同内核重启）且装配面已不含该项：`.seed` 不清理，新分区仍复活。"""
    manager = LocalWorkspaceManager(
        basedir=str(env["data_root"] / "workspaces"),  # type: ignore[operator]
        skill_paths=[str(env["seeded"])],
    )
    ws = await manager.get_workspace("u1", "agent-1", "s1")
    workspace_id = ws.workspace_id
    env["state"].set_enabled(CID_SEEDED, False)  # type: ignore[attr-defined]
    shutil.rmtree(env["seeded"])  # type: ignore[arg-type]
    await manager.close(workspace_id)

    rebuilt = LocalWorkspaceManager(
        basedir=str(env["data_root"] / "workspaces"),  # type: ignore[operator]
        skill_paths=[],
    )
    ws2 = await rebuilt.get_workspace("u1", "agent-1", "s1", workspace_id=workspace_id)
    assert sorted(p.name for p in (Path(ws2.workdir) / "skills" / ".seed").iterdir()) == [
        ".index",
        NAME_SEEDED,
    ]
    assert sorted(s.name for s in await ws2.list_skills(agent_id="agent-3")) == [NAME_SEEDED]
    await rebuilt.close(workspace_id)


async def test_counterexample_skill_never_in_seed_does_not_revive(
    env: dict[str, object],
) -> None:
    """反例：从未进过 `.seed`（只经 add_skill 装进既有分区）→ 卸载后新分区不复活。"""
    manager = LocalWorkspaceManager(
        basedir=str(env["data_root"] / "workspaces"),  # type: ignore[operator]
        skill_paths=[str(env["seeded"])],
    )
    ws = await manager.get_workspace("u1", "agent-1", "s1")
    await ws.add_skill(str(env["never"]), agent_id="agent-1")
    workdir = Path(ws.workdir)
    assert NAME_NEVER not in {p.name for p in (workdir / "skills" / ".seed").iterdir()}

    env["state"].set_enabled(CID_NEVER, False)  # type: ignore[attr-defined]
    shutil.rmtree(env["never"])  # type: ignore[arg-type]

    assert sorted(s.name for s in await ws.list_skills(agent_id="agent-2")) == [NAME_SEEDED]
    assert NAME_NEVER not in sorted(s.name for s in await ws.list_skills(agent_id="agent-3"))
    await manager.close(ws.workspace_id)
