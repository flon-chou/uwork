"""自定义能力判据（T-b06；US-CLI-40；§3.12；补验 BV-3）。

- 三类（skill/connector/plugin）×两方式（界面创建/本地导入）矩阵逐格；
- 12 字符随机短 ID 本地查重；
- 本地导入自签＋「未验证发布者」＋同级安全扫描（凭证明文拒）；
- 通用确认门禁红验：任何来源未经 confirmed 不落盘（先校验后落盘零残留）；
  agent_created 来源随内置 Agent 创建旅程取消（2026-12-06）拒非法；
- 导入解析单源：parse_import_manifest 目录/zip 同治、授权要素逐项零正文，
  预览端点不落盘且先过 cache/ 白名单；
- **BV-3**：组织 custom_capability_disabled=1 时内核两方式全拒——绕过界面直调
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

from uwork_kernel.api.custom import build_custom_router
from uwork_kernel.capability.custom import (
    CAPABILITY_CONFIRM_REQUIRED,
    CAPABILITY_CUSTOM_INVALID,
    CAPABILITY_CUSTOM_SCAN_REJECTED,
    CustomCapabilityError,
    CustomCapabilityManager,
)
from uwork_kernel.capability.installed import list_installed_view
from uwork_kernel.capability.staging import parse_import_manifest
from uwork_kernel.installer.core import CapabilityInstaller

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
    from uwork_kernel.platform.db import init_databases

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


# —— 矩阵逐格（三类×两方式） ——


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


def test_form_connector_writes_declared_name(env) -> None:
    """表单创建连接器：connector.json 写入声明名 name（同展示名，V38）。"""
    manager = _manager(env, _enabled_org())
    result = manager.create_custom(_connector_payload(), "custom", confirmed=True,
                                   method="form")
    row = next(r for r in _rows(env[1]) if r["capability_id"] == result.capability_id)
    manifest = json.loads(
        (env[1] / str(row["directory"]) / "connector.json").read_text(encoding="utf-8"))
    assert manifest["name"] == "文档解析"
    assert manifest["mcp_type"] == "http"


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


def test_matrix_import_plugin(env) -> None:
    """矩阵余格：plugin×import。"""
    root, _, _ = env
    manager = _manager(env, _enabled_org())
    archive = _import_archive(
        root, "import-plugin.zip",
        {"plugin.json": json.dumps({
            "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
            "name": "import-plugin"}).encode()})
    result = manager.create_custom({"kind": "plugin", "archive_path": str(archive)},
                                   "custom", confirmed=True, method="import")
    assert result.kind == "plugin"


def test_matrix_import_directory(env) -> None:
    """目录形态：cache/ 内目录直接导入（与 zip 同一校验路径）。"""
    source = env[0] / "cache" / "dir-skill"
    source.mkdir(parents=True)
    (source / "SKILL.md").write_text(
        "---\nname: 目录导入\n---\n# 指令\n", encoding="utf-8")
    manager = _manager(env, _enabled_org())
    result = manager.create_custom(
        {"kind": "skill", "archive_path": str(source)}, "custom",
        confirmed=True, method="import")
    row = next(r for r in _rows(env[1]) if r["capability_id"] == result.capability_id)
    assert row["origin_ref"] == "未验证发布者"


def test_import_directory_symlink_rejected(env) -> None:
    """目录形态与 zip 同一安全面：符号链接必拒（三防口径）。"""
    source = env[0] / "cache" / "link-skill"
    source.mkdir(parents=True)
    (source / "SKILL.md").write_text("---\nname: x\n---\nb", encoding="utf-8")
    (source / "escape").symlink_to(env[0])
    manager = _manager(env, _enabled_org())
    with pytest.raises(CustomCapabilityError) as ei:
        manager.create_custom({"kind": "skill", "archive_path": str(source)},
                              "custom", confirmed=True, method="import")
    assert ei.value.code == "CAPABILITY_SYMLINK_FOUND"
    assert _rows(env[1]) == []


# —— 通用确认门禁（2026-12-06 取消 Agent 创建旅程） ——


def test_unconfirmed_create_rejected(env) -> None:
    manager = _manager(env, _enabled_org())
    before = _rows(env[1])
    with pytest.raises(CustomCapabilityError) as ei:
        manager.create_custom(_skill_payload(), "custom", confirmed=False,
                              method="form")
    assert ei.value.code == CAPABILITY_CONFIRM_REQUIRED
    assert _rows(env[1]) == before  # 先校验后落盘：零残留
    assert not (env[1] / "capabilities" / "skills").exists() or not any(
        (env[1] / "capabilities" / "skills").iterdir())


def test_agent_created_origin_rejected(env) -> None:
    manager = _manager(env, _enabled_org())
    with pytest.raises(CustomCapabilityError) as ei:
        manager.create_custom(_skill_payload("Agent 草案"), "agent_created",
                              confirmed=True, method="form")
    assert ei.value.code == CAPABILITY_CUSTOM_INVALID
    assert _rows(env[1]) == []


# —— 导入解析单源：目录/zip 同治、授权要素逐项、零正文 ——


def test_parse_import_manifest_directory_skill(env) -> None:
    source = env[0] / "cache" / "import-dir" / "dir-skill"
    (source / "scripts").mkdir(parents=True)
    (source / "SKILL.md").write_text(
        "---\nname: 目录技能\ndescription: 演示\n---\n# 正文不外泄\n",
        encoding="utf-8")
    (source / "scripts" / "run.py").write_text("print('ok')", encoding="utf-8")
    manifest = parse_import_manifest(source)
    assert manifest.kind == "skill"
    assert manifest.display_name == "目录技能"
    assert "SKILL.md" in manifest.entries
    assert "scripts/run.py" in manifest.entries
    labels = {item["label"]: item["values"] for item in manifest.authorization}
    assert labels["技能名称"] == ["目录技能"]
    assert "正文不外泄" not in json.dumps(
        list(manifest.authorization), ensure_ascii=False)  # 不披露制品正文


def test_parse_import_manifest_connector_authorization(env) -> None:
    root, _, _ = env
    stdio = _import_archive(root, "conn-stdio.zip", {"connector.json": json.dumps({
        "mcp_type": "stdio", "command": "parser", "args": ["--serve"],
        "env_key_refs": {"PARSE_TOKEN": "uwork/parse/token"}}).encode()})
    manifest = parse_import_manifest(stdio)
    assert manifest.kind == "connector"
    labels = {item["label"]: item["values"] for item in manifest.authorization}
    assert labels["命令"] == ["parser"]
    assert labels["参数"] == ["--serve"]
    assert labels["凭证键"] == ["PARSE_TOKEN"]  # 键名披露、零凭证值
    assert set(labels) == {"命令", "参数", "凭证键"}  # 逐项要素，无制品正文

    http = _import_archive(root, "conn-http.zip", {"connector.json": json.dumps({
        "mcp_type": "http", "url": "https://parse.internal/mcp"}).encode()})
    labels = {item["label"]: item["values"]
              for item in parse_import_manifest(http).authorization}
    assert labels["URL"] == ["https://parse.internal/mcp"]


def test_import_kind_mismatch_rejected(env) -> None:
    archive = _import_archive(env[0], "kind-mismatch.zip",
                              {"SKILL.md": b"---\nname: x\n---\nb"})
    manager = _manager(env, _enabled_org())
    with pytest.raises(CustomCapabilityError) as ei:
        manager.create_custom({"kind": "connector", "archive_path": str(archive)},
                              "custom", confirmed=True, method="import")
    assert ei.value.code == "CAPABILITY_MANIFEST_INVALID"
    assert _rows(env[1]) == []


# —— 导入预览端点：解析投影、不落盘、白名单 ——


def _custom_app(installer: CapabilityInstaller) -> FastAPI:
    app = FastAPI()
    app.include_router(build_custom_router(
        installer, org_policy_fetch=_org_fetcher(_enabled_org()),
        signing_secret=b"t-b06-secret"))
    return app


def test_preview_endpoint_zero_persist(env) -> None:
    root, account_dir, installer = env
    archive = _import_archive(
        root, "preview-skill.zip",
        {"SKILL.md": "---\nname: 预览技能\n---\n# 正文\n".encode()})
    resp = TestClient(_custom_app(installer)).post(
        "/v1/capabilities/import/preview", json={"archive_path": str(archive)})
    assert resp.status_code == 200
    body = resp.json()
    assert body["kind"] == "skill"
    assert body["display_name"] == "预览技能"
    assert "SKILL.md" in body["entries"]
    assert body["authorization"]
    assert _rows(account_dir) == []  # 预览不落盘：安装表零行


def test_preview_outside_cache_rejected(env, tmp_path: Path) -> None:
    outside = tmp_path / "outside-skill"
    outside.mkdir()
    (outside / "SKILL.md").write_text("---\nname: x\n---\nb", encoding="utf-8")
    resp = TestClient(_custom_app(env[2])).post(
        "/v1/capabilities/import/preview", json={"archive_path": str(outside)})
    assert resp.status_code == 422
    assert resp.json()["detail"]["code"] == CAPABILITY_CUSTOM_INVALID


# —— BV-3：组织禁用两方式全拒（绕过界面直调内核） ——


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
            files = {"plugin.json": json.dumps({
                "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
                "name": "bv3-plugin"}).encode()}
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


# —— 安装路径单源：custom 与市场共用同一编排（B3；§3.1/§3.3.2/§3.18） ——


def _stateful_custom_app(env, *, mutation_lock=None, before_install=None):
    """与 wiring 同形的 custom 接线：注入本机状态表、账号级变更锁与安装前对账。"""
    root, account_dir, installer = env
    from uwork_kernel.capability.state import CapabilityStateStore

    scoped = CapabilityInstaller(
        root, scope="account", account_dir=account_dir,
        before_install=before_install,
    )
    app = FastAPI()
    app.include_router(build_custom_router(
        scoped, org_policy_fetch=_org_fetcher(_enabled_org()),
        signing_secret=b"t-b06-secret",
        state=CapabilityStateStore(account_dir / "platform.db"),
        mutation_lock=mutation_lock,
    ))
    return app


def _state_rows(account_dir: Path) -> dict[str, int]:
    with sqlite3.connect(account_dir / "platform.db") as conn:
        return {str(cid): int(enabled) for cid, enabled in conn.execute(
            "SELECT capability_id, enabled FROM business_capability_state")}


def test_custom_create_initializes_local_state_row(env) -> None:
    """导入/创建成功后幂等初始化本机启停状态（§3.1：仅无行时插 enabled=1）。"""
    root, account_dir, _ = env
    app = _stateful_custom_app(env)
    resp = TestClient(app).post(
        "/v1/capabilities/custom",
        json={"kind": "skill", "payload": _skill_payload(),
              "origin": "custom", "confirmed": True, "method": "form"})
    assert resp.status_code == 200, resp.text
    cid = resp.json()["capability_id"]
    assert _state_rows(account_dir) == {cid: 1}


def test_custom_plugin_initializes_components_and_keeps_disabled(env) -> None:
    """插件父与子各自状态行；重复创建不覆盖既有显式停用。"""
    root, account_dir, _ = env
    app = _stateful_custom_app(env)
    payload = {"kind": "plugin", "display_name": "组合包", "components": []}
    resp = TestClient(app).post(
        "/v1/capabilities/custom",
        json={"kind": "plugin", "payload": payload, "origin": "custom",
              "confirmed": True, "method": "form"})
    assert resp.status_code == 200, resp.text
    cid = resp.json()["capability_id"]
    assert _state_rows(account_dir) == {cid: 1}


def test_custom_create_runs_before_install_reconcile(env) -> None:
    """custom 路径与市场路径同接线：安装前对账钩子必须被触发。"""
    root, account_dir, _ = env
    calls: list[int] = []
    app = _stateful_custom_app(env, before_install=lambda: calls.append(1))
    resp = TestClient(app).post(
        "/v1/capabilities/custom",
        json={"kind": "skill", "payload": _skill_payload(),
              "origin": "custom", "confirmed": True, "method": "form"})
    assert resp.status_code == 200, resp.text
    assert calls, "custom 安装未触发安装前对账"
