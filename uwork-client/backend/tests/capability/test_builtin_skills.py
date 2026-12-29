"""内置技能 seeding 判据（US-CLI-216~219；§3.12.4）。

内置技能随内核资产分发，经 SkillStore 有效集进入模型可见面（origin=builtin），
不写安装记录、不占固定目录；组织空间按组织空间批准判据置灰（策略排除）。
"""

from __future__ import annotations

import asyncio
import json
import re
import sqlite3
import zipfile
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.builtin_skills import (
    BUILTIN_ORIGIN,
    BUILTIN_SKILLS_DIR,
    builtin_content_digest,
    builtin_skill_id,
    builtin_skill_sources,
)
from uwork_kernel.capability.references import ReferenceDirectory, ReferenceError
from uwork_kernel.capability.skill_store import SkillStore
from uwork_kernel.capability.state import CapabilityStateStore
from uwork_kernel.installer.core import CapabilityInstaller
from uwork_kernel.platform import runtime_paths
from uwork_kernel.platform.db import init_databases

ACCOUNT = "qz4m2xk7ab3c"
SKILL_A = "skillaaaa222"
ORG_SPACE = "orgspace0001"
PERSONAL_SPACE = "perspace0001"


def _skill_md(name: str, description: str = "演示", body: str = "正文") -> str:
    return f"---\nname: {name}\ndescription: {description}\n---\n# {name}\n{body}\n"


def _builtin_root(tmp_path: Path, *, name: str = "plugin-creator",
                  body: str = "六步引导") -> Path:
    root = tmp_path / "builtin-assets"
    directory = root / name
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "SKILL.md").write_text(_skill_md(name, body=body), encoding="utf-8")
    return root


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


def _seed_space(db: Path, space_id: str, *, owner_type: str = "account",
                owner_id: str = ACCOUNT) -> None:
    with sqlite3.connect(db) as conn:
        conn.execute(
            "INSERT INTO business_space (id, owner_type, owner_id, name, kind,"
            " default_session_id, status, folder_limit, cloud_version, synced_at,"
            " created_at, updated_at) VALUES (?, ?, ?, ?, 'normal', NULL, 'active', 16,"
            " ?, ?, '2026-12-28T00:00:00+00:00', '2026-12-28T00:00:00+00:00')",
            (space_id, owner_type, owner_id, f"space-{space_id}",
             1 if owner_type == "organization" else None,
             "2026-12-28T00:00:00+00:00" if owner_type == "organization" else None))
        conn.commit()


def _store(env: SimpleNamespace, org: Any = None, *,
           space_id: str | None = None, builtin_root: Path | None = None) -> SkillStore:
    def org_fetch(token: str) -> Any:
        env.calls.append(token)
        return org

    directory = ReferenceDirectory(
        AssemblyInput(env.root, env.account_dir, state=env.state, space_id=space_id),
        org_fetch=org_fetch, token=lambda: "t",
        secrets=lambda ref: "", stdio_injectable=False)
    return SkillStore(
        runtime_paths.account_skills_dir(ACCOUNT), directory, builtin_root=builtin_root)


def _install_skill(env: SimpleNamespace, cid: str, name: str, *, version: str = "1.0.0") -> None:
    archive = env.tmp / f"{cid}-{version}.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("capability.json", json.dumps(
            {"capability_id": cid, "kind": "skill", "version": version,
             "display_name": name}).encode())
        zf.writestr("SKILL.md", _skill_md(name))
    env.installer.install(archive, cid, "organization")


def _install_rows(account_dir: Path) -> list[Any]:
    with sqlite3.connect(account_dir / "platform.db") as conn:
        return list(conn.execute(
            "SELECT * FROM business_capability_install WHERE scope='account'"
        ).fetchall())


async def test_builtin_creator_skill_in_effective_set(
    env: SimpleNamespace,
) -> None:
    """seeding 后 plugin-creator 进有效集，list_skills 可见且 origin=builtin。"""
    assets = _builtin_root(env.tmp)
    store = _store(env, builtin_root=assets)
    entries = await store.entries()
    names = [entry.skill.name for entry in entries]
    assert "plugin-creator" in names
    entry = next(item for item in entries if item.skill.name == "plugin-creator")
    assert entry.origin == BUILTIN_ORIGIN
    assert entry.capability_id == builtin_skill_id("plugin-creator")
    assert re.fullmatch(r"[a-z2-7]{12}", entry.capability_id)
    assert entry.runtime_name == "plugin-creator"
    # 经同一物化路径进账号技能目录（SkillViewer 可读全文与 dir）
    assert entry.path.parent == runtime_paths.account_skills_dir(ACCOUNT)
    assert entry.path.name == (
        f"{entry.capability_id}-{builtin_content_digest(assets / 'plugin-creator')[:12]}")
    assert entry.skill.dir == str(entry.path)
    assert "六步引导" in entry.skill.markdown
    listed = await store.list_skills()
    assert any(skill.name == "plugin-creator" for skill in listed)
    # 无安装记录、不占固定目录（内置技能不是已安装能力）
    assert not (env.root / "capabilities" / "skills").exists()
    assert _install_rows(env.account_dir) == []


async def test_builtin_skill_present_without_installed_and_policy_not_read(
    env: SimpleNamespace,
) -> None:
    """无已安装技能且非组织空间：内置技能可见，组织策略不读取。"""
    assets = _builtin_root(env.tmp)
    store = _store(env, {"organization": {"status": "active"}},
                   builtin_root=assets)
    entries = await store.entries()
    assert [entry.skill.name for entry in entries] == ["plugin-creator"]
    assert env.calls == []


async def test_builtin_skill_org_disabled_hidden(env: SimpleNamespace) -> None:
    """组织空间 custom_capability_disabled=1 → 内置创建器不进有效集；个人空间仍可见。"""
    assets = _builtin_root(env.tmp)
    _seed_space(env.account_dir / "platform.db", ORG_SPACE,
                owner_type="organization", owner_id="o")
    policy = {"organization": {"id": "o", "status": "active"},
              "custom_capability_disabled": 1}
    org_store = _store(env, policy, space_id=ORG_SPACE, builtin_root=assets)
    assert await org_store.entries() == []
    personal_store = _store(env, policy, builtin_root=assets)
    assert [entry.skill.name for entry in await personal_store.entries()] == [
        "plugin-creator"]


async def test_personal_space_ignores_org_disabled(env: SimpleNamespace) -> None:
    """个人空间（owner_type=account）不套治理类组织策略：内置技能仍可见。"""
    assets = _builtin_root(env.tmp)
    _seed_space(env.account_dir / "platform.db", PERSONAL_SPACE)
    policy = {"organization": {"id": "o", "status": "active"},
              "custom_capability_disabled": 1}
    store = _store(env, policy, space_id=PERSONAL_SPACE, builtin_root=assets)
    assert [entry.skill.name for entry in await store.entries()] == ["plugin-creator"]


async def test_builtin_skill_org_whitelist_gate(env: SimpleNamespace) -> None:
    """组织空间白名单未批准内置技能 → 不进有效集；批准后可进。"""
    assets = _builtin_root(env.tmp)
    _seed_space(env.account_dir / "platform.db", ORG_SPACE,
                owner_type="organization", owner_id="o")
    cid = builtin_skill_id("plugin-creator")
    denied = {"organization": {"id": "o", "status": "active"},
              "allowed_capability_ids": ["bbbbbbbbbbbb"]}
    assert await _store(env, denied, space_id=ORG_SPACE,
                        builtin_root=assets).entries() == []
    allowed = {"organization": {"id": "o", "status": "active"},
               "allowed_capability_ids": [cid]}
    entries = await _store(env, allowed, space_id=ORG_SPACE,
                           builtin_root=assets).entries()
    assert [entry.skill.name for entry in entries] == ["plugin-creator"]


async def test_builtin_skill_org_policy_failure_fails_closed(
    env: SimpleNamespace,
) -> None:
    """组织空间策略读取失败按装配失败 fail-closed（无已安装技能也须读取）。"""
    assets = _builtin_root(env.tmp)
    _seed_space(env.account_dir / "platform.db", ORG_SPACE,
                owner_type="organization", owner_id="o")

    def failing(token: str) -> Any:
        raise OSError("network down")

    directory = ReferenceDirectory(
        AssemblyInput(env.root, env.account_dir, state=env.state, space_id=ORG_SPACE),
        org_fetch=failing, token=lambda: "t",
        secrets=lambda ref: "", stdio_injectable=False)
    with pytest.raises(ReferenceError) as exc:
        await SkillStore(
            runtime_paths.account_skills_dir(ACCOUNT), directory,
            builtin_root=assets).entries(space_id=ORG_SPACE)
    assert exc.value.code == "CAPABILITY_REFERENCE_UNAVAILABLE"


async def test_builtin_asset_update_replaces_entry(env: SimpleNamespace) -> None:
    """内置资产内容变化 → 新内容摘要条目；旧条目删除。"""
    assets = _builtin_root(env.tmp, body="v1")
    store = _store(env, builtin_root=assets)
    old = (await store.entries())[0]
    (assets / "plugin-creator" / "SKILL.md").write_text(
        _skill_md("plugin-creator", body="v2"), encoding="utf-8")
    new = (await store.entries())[0]
    assert new.path != old.path
    assert not old.path.exists()
    assert "v2" in new.skill.markdown


async def test_builtin_name_conflict_falls_back_to_ids(env: SimpleNamespace) -> None:
    """内置技能与已安装技能同名时双方回退 cap_<能力ID>，运行名唯一。"""
    assets = _builtin_root(env.tmp)
    _install_skill(env, SKILL_A, "plugin-creator")
    entries = await _store(env, builtin_root=assets).entries()
    assert len(entries) == 2
    assert all(entry.runtime_name == f"cap_{entry.capability_id}" for entry in entries)


def test_builtin_skill_sources_handle_missing_root(tmp_path: Path) -> None:
    assert builtin_skill_sources(tmp_path / "missing") == []
    # 模块常量指向内核资产目录（Task 3 落 plugin-creator 内容）
    assert BUILTIN_SKILLS_DIR.parts[-2:] == ("assets", "skills")
    assert isinstance(builtin_skill_sources(), list)


def test_builtin_sources_have_origin_builtin(tmp_path: Path) -> None:
    sources = builtin_skill_sources(_builtin_root(tmp_path))
    assert [source.name for source in sources] == ["plugin-creator"]
    for source in sources:
        assert source.origin == BUILTIN_ORIGIN
        assert source.directory.is_dir()


def test_entries_concurrent_with_builtin(env: SimpleNamespace) -> None:
    assets = _builtin_root(env.tmp)
    store = _store(env, builtin_root=assets)
    first, second = asyncio.run(_gather_entries(store))
    assert [entry.path for entry in first] == [entry.path for entry in second]
    assert any(entry.origin == BUILTIN_ORIGIN for entry in first)


async def _gather_entries(store: SkillStore) -> tuple[list[Any], list[Any]]:
    return await asyncio.gather(store.entries(), store.entries())


def test_bundled_plugin_creator_asset_loadable() -> None:
    """内置 plugin-creator 资产随包分发：frontmatter 合法、正文可被 SkillStore 加载。"""
    import yaml
    from agentscope.skill import LocalSkillLoader

    sources = builtin_skill_sources()
    assert [source.name for source in sources] == [
        "automation-creator", "plugin-creator"]
    source = next(item for item in sources if item.name == "plugin-creator")
    text = (source.directory / "SKILL.md").read_text(encoding="utf-8")
    assert text.startswith("---\n")
    front = yaml.safe_load(text[3:text.find("\n---", 3)])
    assert front["name"] == "plugin-creator"
    assert isinstance(front["description"], str) and front["description"].strip()
    for keyword in ("创建", "新建", "定制", "修改", "插件", "技能", "连接器"):
        assert keyword in front["description"]
    for step in ("第 1 步", "第 2 步", "第 3 步", "第 4 步", "第 5 步", "第 6 步"):
        assert step in text
    for reference in ("references/standard-container.md", "references/examples.md"):
        assert (source.directory / reference).is_file()
    skills = asyncio.run(LocalSkillLoader(str(source.directory)).list_skills())
    assert len(skills) == 1
    assert skills[0].name == "plugin-creator"
    assert skills[0].dir == str(source.directory)
    assert "确认导入" in skills[0].markdown
    assert "plugin.json" in skills[0].markdown


def test_plugin_creator_skill_viewer_exposes_full_text() -> None:
    """官方 Toolkit 可发现并全文读取创建器技能（SkillViewer 返回完整 SKILL.md）。"""
    from agentscope.skill import LocalSkillLoader
    from agentscope.tool import Toolkit

    source = next(
        item for item in builtin_skill_sources() if item.name == "plugin-creator")
    skill = asyncio.run(LocalSkillLoader(str(source.directory)).list_skills())[0]
    toolkit = Toolkit(skills_or_loaders=[skill])

    async def inspect() -> tuple[str, list[str]]:
        instructions = await toolkit.get_skill_instructions() or ""
        schemas = await toolkit.get_tool_schemas()
        names = [item.get("function", {}).get("name") for item in schemas]
        return instructions, names

    instructions, tool_names = asyncio.run(inspect())
    assert "<name>plugin-creator</name>" in instructions
    assert f"<dir>{source.directory}</dir>" in instructions
    assert "Skill" in tool_names
    assert len(skill.markdown) > 1000
    assert "第 1 步：了解角色与场景" in skill.markdown
    assert "第 6 步：导入与演进引导" in skill.markdown


async def test_default_store_includes_bundled_creator(env: SimpleNamespace) -> None:
    """默认资产根（非注入）：SkillStore 有效集含内置 plugin-creator。"""
    entries = await _store(env).entries()
    creator = [entry for entry in entries if entry.skill.name == "plugin-creator"]
    assert len(creator) == 1
    assert creator[0].origin == BUILTIN_ORIGIN
    assert creator[0].capability_id == builtin_skill_id("plugin-creator")


def test_org_policy_excluded_projection_with_bundled_creator(
    env: SimpleNamespace,
) -> None:
    """引用目录置灰投影：组织空间禁用自定义时内置创建器记入策略排除集。"""
    _seed_space(env.account_dir / "platform.db", ORG_SPACE,
                owner_type="organization", owner_id="o")
    _seed_space(env.account_dir / "platform.db", PERSONAL_SPACE)
    policy = {"organization": {"id": "o", "status": "active"},
              "custom_capability_disabled": 1}
    directory = ReferenceDirectory(
        AssemblyInput(env.root, env.account_dir, state=env.state),
        org_fetch=lambda token: policy, token=lambda: "t",
        secrets=lambda ref: "", stdio_injectable=False)
    directory.resolve(policy, space_id=ORG_SPACE)
    assert builtin_skill_id("plugin-creator") in directory.policy_excluded
    directory.resolve(policy, space_id=PERSONAL_SPACE)
    assert directory.policy_excluded == set()
