"""S4 创建器端到端（§3.12.4/§3.20.6）：内置创建器可见→工作空间标准容器草稿→
按正常导入暂存（cache/import-staging）→import/preview 披露→create_custom confirmed 导入→
共享提取组件可解析；负例：未确认拒、组织空间禁用自定义时创建器不进有效集且显式引用被拒。
"""

from __future__ import annotations

import asyncio
import json
import shutil
import sqlite3
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.api.custom import build_custom_router
from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.builtin_skills import (
    BUILTIN_ORIGIN,
    builtin_skill_id,
    builtin_skill_sources,
)
from uwork_kernel.capability.plugin_manifest import (
    MCP_SCHEMA_1_1_0,
    PLUGIN_SCHEMA_1_1_0,
    component_capability_id,
    parse_plugin_manifest,
)
from uwork_kernel.capability.references import (
    CapabilityPart,
    ReferenceDirectory,
    ReferenceError,
)
from uwork_kernel.capability.skill_store import SkillStore
from uwork_kernel.capability.state import CapabilityStateStore
from uwork_kernel.installer.core import CapabilityInstaller
from uwork_kernel.platform import runtime_paths
from uwork_kernel.platform.db import init_databases

ACCOUNT = "qz4m2xk7ab3c"
ORG_SPACE = "orgspace0001"


@pytest.fixture
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    account_dir = root / "accounts" / ACCOUNT
    init_databases(account_dir)
    installer = CapabilityInstaller(
        root, scope="account", account_dir=account_dir,
        before_install=lambda: None,
    )
    app = FastAPI()
    app.include_router(build_custom_router(installer, signing_secret=b"s4-e2e-secret"))
    return root, account_dir, installer, TestClient(app)


def _write_draft(workspace: Path) -> Path:
    """模拟创建器在工作空间起草的标准容器（plugin.json＋skills/＋mcp.json）。"""
    draft = workspace / "meeting-assistant"
    skill_dir = draft / "skills" / "meeting-minutes"
    (skill_dir / "references").mkdir(parents=True, exist_ok=True)
    (draft / "plugin.json").write_text(json.dumps({
        "$schema": PLUGIN_SCHEMA_1_1_0,
        "name": "meeting-assistant",
        "displayName": "会议纪要助手",
        "version": "1.0.0",
        "description": "整理会议纪要并提炼待办",
    }, ensure_ascii=False), encoding="utf-8")
    (skill_dir / "SKILL.md").write_text(
        "---\nname: meeting-minutes\ndescription: 整理会议纪要并提炼待办\n---\n"
        "# 会议纪要整理\n按模板输出纪要。\n", encoding="utf-8")
    (skill_dir / "references" / "template.md").write_text("# 模板\n", encoding="utf-8")
    (draft / "mcp.json").write_text(json.dumps({
        "$schema": MCP_SCHEMA_1_1_0,
        "mcpServers": {
            "meeting-notes": {
                "type": "streamable-http",
                "url": "https://mcp.example.com/mcp",
                "headers": {"Authorization": "Bearer "},
            },
        },
    }), encoding="utf-8")
    (draft / "README.md").write_text("# 会议纪要助手\n", encoding="utf-8")
    return draft


def _stage_into_cache(root: Path, draft: Path) -> Path:
    """正常导入主进程侧行为：复制入数据根 cache/import-staging/（内核白名单区）。"""
    target = root / "cache" / "import-staging" / "tok" / draft.name
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(draft, target)
    return target


def _rows(account_dir: Path) -> list[sqlite3.Row]:
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.row_factory = sqlite3.Row
        return list(conn.execute(
            "SELECT * FROM business_capability_install WHERE scope='account'"
        ).fetchall())


def _seed_space(db: Path, space_id: str) -> None:
    with sqlite3.connect(db) as conn:
        conn.execute(
            "INSERT INTO business_space (id, owner_type, owner_id, name, kind,"
            " default_session_id, status, folder_limit, cloud_version, synced_at,"
            " created_at, updated_at) VALUES (?, 'organization', 'o', ?, 'normal',"
            " NULL, 'active', 16, 1, '2026-12-28T00:00:00+00:00',"
            " '2026-12-28T00:00:00+00:00', '2026-12-28T00:00:00+00:00')",
            (space_id, f"space-{space_id}"))
        conn.commit()


def test_creator_draft_import_e2e_confirmed_and_components(env) -> None:
    root, account_dir, installer, client = env
    # 1) 内置创建器在默认有效集（Bundled 资产）
    creator = next(s for s in builtin_skill_sources() if s.name == "plugin-creator")
    assert creator.origin == BUILTIN_ORIGIN
    assert creator.directory.is_dir()

    # 2) 工作空间起草标准容器 → 正常导入暂存 cache/import-staging/
    staged = _stage_into_cache(root, _write_draft(root / "workspace"))
    assert staged.is_dir()

    # 3) 预览：kind=plugin、standard 方言、逐项披露组件绑定（零正文）
    preview = client.post("/v1/capabilities/import/preview",
                          json={"archive_path": str(staged)})
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert body["kind"] == "plugin"
    assert body["dialect"] == "standard"
    assert body["display_name"] == "会议纪要助手"
    bindings = next(item["values"] for item in body["authorization"]
                    if item["label"] == "组件绑定")
    assert {"skill:meeting-minutes", "connector:meeting-notes"} <= set(bindings)
    assert _rows(account_dir) == []  # 预览不落盘

    # 4) 未确认拒（通用确认门禁红线），零落盘
    denied = client.post("/v1/capabilities/custom", json={
        "kind": "plugin",
        "payload": {"archive_path": str(staged)},
        "origin": "custom",
        "confirmed": False,
        "method": "import",
    })
    assert denied.status_code == 409
    assert denied.json()["detail"]["code"] == "CAPABILITY_CONFIRM_REQUIRED"
    assert _rows(account_dir) == []

    # 5) 确认导入 → 插件本体＋共享提取组件落固定目录
    imported = client.post("/v1/capabilities/custom", json={
        "kind": "plugin",
        "payload": {"archive_path": str(staged)},
        "origin": "custom",
        "confirmed": True,
        "method": "import",
    })
    assert imported.status_code == 200, imported.text
    result = imported.json()
    plugin_cid = result["capability_id"]
    rows = {row["capability_id"]: row for row in _rows(account_dir)}
    plugin_dir = account_dir / str(rows[plugin_cid]["directory"])
    manifest = parse_plugin_manifest(plugin_dir)
    assert manifest.name == "meeting-assistant"
    plugin_json = json.loads((plugin_dir / "plugin.json").read_text(encoding="utf-8"))
    assert plugin_json["$schema"] == PLUGIN_SCHEMA_1_1_0
    mcp = json.loads((plugin_dir / "mcp.json").read_text(encoding="utf-8"))
    assert mcp["mcpServers"]["meeting-notes"]["headers"] == {"Authorization": "Bearer "}

    skill_cid = component_capability_id("skill", "meeting-minutes")
    conn_cid = component_capability_id("connector", "meeting-notes")
    assert rows[skill_cid]["origin"] == "plugin_component"
    assert rows[conn_cid]["origin"] == "plugin_component"
    assert (account_dir / "capabilities/skills" / skill_cid / "SKILL.md").is_file()
    connector_dir = account_dir / "capabilities/connectors" / conn_cid
    connector = json.loads((connector_dir / "connector.json").read_text(encoding="utf-8"))
    assert connector.get("env_key_refs", {}) == {}
    assert connector["headers_key_refs"] == {
        "Authorization": f"uwork:connector:{conn_cid}:AUTHORIZATION"}
    assert connector["auth_type"] == "bearer"
    assert "Bearer" not in json.dumps(connector)

    # 6) 组件可用：引用目录可选（连接器已授权假设）＋自持技能目录含提取技能与内置创建器
    state = CapabilityStateStore(account_dir / "platform.db")
    directory = ReferenceDirectory(
        AssemblyInput(root, account_dir, state=state),
        org_fetch=lambda token: {}, token=lambda: "t",
        secrets=lambda ref: "configured", stdio_injectable=True)
    entries = directory.resolve({})
    assert entries[skill_cid].view["selectable"] is True
    assert entries[conn_cid].view["selectable"] is True
    assert entries[plugin_cid].view["selectable"] is True
    assert set(entries[plugin_cid].components) == {skill_cid, conn_cid}

    async def skill_names() -> list[str]:
        store = SkillStore(runtime_paths.account_skills_dir(ACCOUNT), directory)
        return sorted(entry.skill.name for entry in await store.entries())

    bundled = [source.name for source in builtin_skill_sources()]
    assert asyncio.run(skill_names()) == sorted([*bundled, "meeting-minutes"])


def test_org_disabled_creator_hidden_and_reference_policy_denied(env) -> None:
    """组织空间 custom_capability_disabled → 创建器不进有效集且显式引用拒 POLICY_DENIED。"""
    root, account_dir, _, _ = env
    _seed_space(account_dir / "platform.db", ORG_SPACE)
    policy = {"organization": {"id": "o", "status": "active"},
              "custom_capability_disabled": 1}
    state = CapabilityStateStore(account_dir / "platform.db")
    directory = ReferenceDirectory(
        AssemblyInput(root, account_dir, state=state),
        org_fetch=lambda token: policy, token=lambda: "t",
        secrets=lambda ref: "", stdio_injectable=False)
    creator_id = builtin_skill_id("plugin-creator")
    directory.resolve(policy, space_id=ORG_SPACE)
    assert creator_id in directory.policy_excluded

    async def entries_for(space_id: str | None) -> list[str]:
        store = SkillStore(runtime_paths.account_skills_dir(ACCOUNT), directory)
        return sorted(entry.skill.name for entry in await store.entries(space_id=space_id))

    assert "plugin-creator" not in asyncio.run(entries_for(ORG_SPACE))
    assert "plugin-creator" in asyncio.run(entries_for(None))

    with pytest.raises(ReferenceError) as exc:
        asyncio.run(directory.validate(
            [CapabilityPart(type="capability", capability_id=creator_id, kind="skill")],
            space_id=ORG_SPACE))
    assert exc.value.code == "CAPABILITY_POLICY_DENIED"
