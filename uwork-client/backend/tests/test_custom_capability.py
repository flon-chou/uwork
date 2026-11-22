"""自定义能力判据（T-b06；US-CLI-40；§3.12；补验 BV-3）。

- 三类（skill/connector/plugin）×三方式（界面创建/本地导入/Agent 草案）矩阵逐格；
- 12 字符随机短 ID 本地查重；
- 本地导入自签＋「未验证发布者」＋同级安全扫描（凭证明文拒）；
- 红线红验：Agent 创建未经确认不落盘（先校验后落盘零残留）；
- **BV-3**：组织 custom_capability_disabled=1 时内核三方式全拒——绕过界面直调
  内核被拒负例（内核经控制面核验 /me/organization，不信任调用方自报）；
- 编辑产生新版本旧版可回滚；删除引用影响面可见。
"""

from __future__ import annotations

import json
import sqlite3
import zipfile
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.custom_capability import (
    CAPABILITY_AGENT_CONFIRM_REQUIRED,
    CAPABILITY_CUSTOM_INVALID,
    CAPABILITY_CUSTOM_SCAN_REJECTED,
    CustomCapabilityError,
    CustomCapabilityManager,
)
from uwork_kernel.installer_api import build_custom_router, list_installed_view
from uwork_kernel.installer_core import CapabilityInstaller

ACCOUNT = "qz4m2xk7ab3c"


def _org_fetcher(payload: dict | None):
    def fetch(token: str) -> dict | None:
        return payload

    return fetch


def _disabled_org() -> dict:
    return {"organization": {"id": "orgaaaaa2222", "name": "O", "status": "active"},
            "role": "member", "custom_capability_disabled": 1}


def _enabled_org() -> dict:
    return {"organization": {"id": "orgaaaaa2222", "name": "O", "status": "active"},
            "role": "member", "custom_capability_disabled": 0}


@pytest.fixture
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    account_dir = root / "accounts" / ACCOUNT
    from uwork_kernel.db import init_databases

    init_databases(account_dir)
    installer = CapabilityInstaller(
        root, scope="account", account_dir=account_dir,
        before_install=lambda: None,  # 对账钩子在管理器层接线，避免测试互扰
    )
    return root, account_dir, installer


def _manager(env, org: dict | None = None) -> CustomCapabilityManager:
    root, account_dir, installer = env
    return CustomCapabilityManager(
        installer, org_policy_fetch=_org_fetcher(org), signing_secret=b"t-b06-secret")


def _skill_payload(name: str = "我的技能") -> dict:
    return {"kind": "skill", "display_name": name, "description": "演示",
            "instructions": "# 指令\n按步骤整理文档。"}


def _connector_payload() -> dict:
    return {"kind": "connector", "display_name": "文档解析",
            "mcp_type": "http", "url": "https://parse.internal/mcp",
            "permissions": ["document.read"]}


def _import_archive(root: Path, name: str, files: dict[str, bytes]) -> Path:
    cache = root / "cache" / "browser-downloads"
    cache.mkdir(parents=True, exist_ok=True)
    path = cache / name
    with zipfile.ZipFile(path, "w") as zf:
        for fname, data in files.items():
            zf.writestr(fname, data)
    return path


def _rows(account_dir: Path) -> list[sqlite3.Row]:
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.row_factory = sqlite3.Row
        return list(conn.execute(
            "SELECT * FROM business_capability_install WHERE scope='account'"
        ).fetchall())


# —— 矩阵 9 格 ——


@pytest.mark.parametrize("kind,payload_builder", [
    ("skill", _skill_payload),
    ("connector", _connector_payload),
    ("plugin", lambda: {"kind": "plugin", "display_name": "组合包",
                        "components": [], "resources": {"entry.txt": b"r"}}),
])
def test_matrix_form_create(env, kind, payload_builder) -> None:
    manager = _manager(env, _enabled_org())
    result = manager.create_custom(payload_builder(), "custom", confirmed=True,
                                   method="form")
    assert result.kind == kind
    assert len(result.capability_id) == 12
    row = next(r for r in _rows(env[1]) if r["capability_id"] == result.capability_id)
    assert row["origin"] == "custom" and row["status"] == "installed"
    assert row["scope"] == "account"


def test_matrix_import_selfsigned(env) -> None:
    root, account_dir, installer = env
    manager = _manager(env, _enabled_org())
    archive = _import_archive(
        root, "import-skill.zip",
        {"SKILL.md": b"---\nname: legacy\n---\n# legacy\n"})
    result = manager.create_custom(
        {"kind": "skill", "archive_path": str(archive)}, "custom",
        confirmed=True, method="import")
    row = next(r for r in _rows(account_dir) if r["capability_id"] == result.capability_id)
    assert row["origin_ref"] == "未验证发布者"  # 自签＋标记（§3.12.1）
    manifest = json.loads(
        (env[1] / str(row["directory"]) / "uwork-install.json").read_text(
            encoding="utf-8"))
    assert manifest.get("self_signature")  # 自签值随目录清单留存


def test_matrix_import_connector(env) -> None:
    root, _, _ = env
    manager = _manager(env, _enabled_org())
    archive = _import_archive(
        root, "import-conn.zip",
        {"connector.json": json.dumps(
            {"mcp_type": "stdio", "command": "parser",
             "args": ["--serve"], "key_ref": "uwork/parse/token"}).encode()})
    result = manager.create_custom(
        {"kind": "connector", "archive_path": str(archive)}, "custom",
        confirmed=True, method="import")
    assert result.kind == "connector"


def test_matrix_agent_confirmed_creates(env) -> None:
    manager = _manager(env, _enabled_org())
    result = manager.create_custom(_skill_payload("Agent 草案"), "agent_created",
                                   confirmed=True, method="form")
    row = next(r for r in _rows(env[1]) if r["capability_id"] == result.capability_id)
    assert row["origin"] == "agent_created"


def test_matrix_agent_plugin_and_import_variants(env) -> None:
    """矩阵余格：plugin×import、agent×import、agent×plugin（组合草案）。"""
    root, _, _ = env
    manager = _manager(env, _enabled_org())
    archive = _import_archive(
        root, "import-plugin.zip",
        {"plugin.json": json.dumps({"skills": [], "connectors": []}).encode()})
    r1 = manager.create_custom({"kind": "plugin", "archive_path": str(archive)},
                               "custom", confirmed=True, method="import")
    assert r1.kind == "plugin"
    r2 = manager.create_custom(
        {"kind": "plugin", "display_name": "Agent 组合", "components": []},
        "agent_created", confirmed=True, method="form")
    assert r2.kind == "plugin"
    skill_zip = _import_archive(
        root, "agent-skill.zip", {"SKILL.md": b"---\nname: a\n---\nbody"})
    r3 = manager.create_custom(
        {"kind": "skill", "archive_path": str(skill_zip)},
        "agent_created", confirmed=True, method="import")
    assert r3.kind == "skill"


# —— 红线红验：Agent 未确认不落盘 ——


def test_agent_unconfirmed_never_writes(env) -> None:
    manager = _manager(env, _enabled_org())
    before = _rows(env[1])
    with pytest.raises(CustomCapabilityError) as ei:
        manager.create_custom(_skill_payload(), "agent_created", confirmed=False,
                              method="form")
    assert ei.value.code == CAPABILITY_AGENT_CONFIRM_REQUIRED
    assert _rows(env[1]) == before  # 先校验后落盘：零残留
    assert not (env[1] / "capabilities" / "skills").exists() or not any(
        (env[1] / "capabilities" / "skills").iterdir())


# —— BV-3：组织禁用三方式全拒（绕过界面直调内核） ——


@pytest.mark.parametrize("method,payload_kind", [
    ("form", "skill"), ("form", "connector"), ("form", "plugin"),
    ("import", "skill"), ("import", "connector"), ("import", "plugin"),
])
def test_bv3_org_disabled_rejects_all_methods(env, method, payload_kind) -> None:
    root, _, _ = env
    manager = _manager(env, _disabled_org())
    if method == "form":
        payload = (_skill_payload() if payload_kind == "skill"
                   else _connector_payload() if payload_kind == "connector"
                   else {"kind": "plugin", "display_name": "P", "components": []})
    else:
        if payload_kind == "skill":
            files = {"SKILL.md": b"---\nname: x\n---\nb"}
        elif payload_kind == "connector":
            files = {"connector.json": json.dumps({"mcp_type": "stdio",
                                                   "command": "c"}).encode()}
        else:
            files = {"plugin.json": json.dumps({"skills": [], "connectors": []}).encode()}
        payload = {"kind": payload_kind,
                   "archive_path": str(_import_archive(
                       root, f"bv3-{payload_kind}.zip", files))}
    with pytest.raises(CustomCapabilityError) as ei:
        manager.create_custom(payload, "custom", confirmed=True, method=method)
    assert ei.value.code == "CAPABILITY_POLICY_DENIED"
    assert _rows(env[1]) == []  # 拒绝路径零落盘


def test_bv3_kernel_enforcement_via_endpoint(env) -> None:
    """负例：绕过界面直调内核 POST /v1/capabilities/custom 仍被内核层拒绝。"""
    root, account_dir, installer = env
    app = FastAPI()
    app.include_router(build_custom_router(
        installer, org_policy_fetch=_org_fetcher(_disabled_org()),
        signing_secret=b"t-b06-secret"))
    resp = TestClient(app).post(
        "/v1/capabilities/custom",
        json={"kind": "skill", "payload": _skill_payload(),
              "origin": "custom", "confirmed": True, "method": "form"},
        headers={"x-uwork-cloud-token": "bearer-any"})
    assert resp.status_code == 403
    assert resp.json()["detail"]["code"] == "CAPABILITY_POLICY_DENIED"
    assert _rows(account_dir) == []


# —— 载荷校验与安全扫描 ——


def test_invalid_payload_rejected(env) -> None:
    manager = _manager(env, _enabled_org())
    with pytest.raises(CustomCapabilityError) as ei:
        manager.create_custom({"kind": "skill", "display_name": ""}, "custom",
                              confirmed=True, method="form")
    assert ei.value.code == CAPABILITY_CUSTOM_INVALID


def test_import_secret_material_rejected(env) -> None:
    root, _, _ = env
    manager = _manager(env, _enabled_org())
    archive = _import_archive(
        root, "leak.zip",
        {"SKILL.md": b"---\nname: leak\n---\nuse api_key=sk-live-abcdef1234567890"})
    with pytest.raises(CustomCapabilityError) as ei:
        manager.create_custom({"kind": "skill", "archive_path": str(archive)},
                              "custom", confirmed=True, method="import")
    assert ei.value.code == CAPABILITY_CUSTOM_SCAN_REJECTED


def test_import_outside_cache_rejected(env, tmp_path: Path) -> None:
    root, _, _ = env
    outside = tmp_path / "outside.zip"
    with zipfile.ZipFile(outside, "w") as zf:
        zf.writestr("SKILL.md", b"x")
    manager = _manager(env, _enabled_org())
    with pytest.raises(CustomCapabilityError) as ei:
        manager.create_custom({"kind": "skill", "archive_path": str(outside)},
                              "custom", confirmed=True, method="import")
    assert ei.value.code == CAPABILITY_CUSTOM_INVALID


# —— 短 ID 查重 ——


def test_short_id_dedup(env) -> None:
    manager = _manager(env, _enabled_org())
    ids = set()
    for i in range(3):
        result = manager.create_custom(_skill_payload(f"技能{i}"), "custom",
                                       confirmed=True, method="form")
        assert result.capability_id not in ids
        ids.add(result.capability_id)
    assert len(ids) == 3


# —— 编辑/回滚/删除影响面 ——


def test_edit_versions_and_rollback(env) -> None:
    manager = _manager(env, _enabled_org())
    first = manager.create_custom(_skill_payload("v1"), "custom", confirmed=True,
                                  method="form")
    cid = first.capability_id
    second = manager.create_custom(
        {**_skill_payload("v2"), "capability_id": cid}, "custom",
        confirmed=True, method="form")
    assert second.capability_id == cid
    assert second.version != first.version  # 版本自增
    row = next(r for r in _rows(env[1]) if r["capability_id"] == cid)
    skill = env[1] / str(row["directory"]) / "SKILL.md"
    assert "v2" in skill.read_text(encoding="utf-8")

    rolled = manager.rollback(cid, first.version)
    assert rolled.version != second.version
    skill = env[1] / str(
        next(r for r in _rows(env[1]) if r["capability_id"] == cid)["directory"]
    ) / "SKILL.md"
    assert "v1" in skill.read_text(encoding="utf-8")  # 旧版内容回滚


def test_delete_impact_via_references(env) -> None:
    manager = _manager(env, _enabled_org())
    created = manager.create_custom(_skill_payload(), "custom", confirmed=True,
                                    method="form")
    cid = created.capability_id
    # 伪造插件引用（§3.9 引用契约）→ 影响面可见
    with sqlite3.connect(env[1] / "platform.db") as conn:
        conn.execute(
            "UPDATE business_capability_install SET references_json=?"
            " WHERE capability_id=? AND scope='account'",
            (json.dumps([{"kind": "plugin", "ref_id": "pluginaa2222",
                          "compat_range": ">=1.0"}]), cid))
    view = list_installed_view(env[2])
    entry = next(c for c in view if c["capability_id"] == cid)
    assert any(r["kind"] == "plugin" for r in entry["references"])  # 影响面提示数据源
    env[2].uninstall(cid)
    assert all(c["capability_id"] != cid for c in list_installed_view(env[2]))
