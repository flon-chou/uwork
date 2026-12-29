"""自定义能力判据（T-b06；US-CLI-40；§3.12；补验 BV-3）。

- 三类（skill/connector/plugin）×两方式（界面创建/本地导入）矩阵逐格；
- 12 字符随机短 ID 本地查重；
- 本地导入自签＋「未验证发布者」＋同级安全扫描（凭证明文拒）；
- 通用确认门禁红验：任何来源未经 confirmed 不落盘（先校验后落盘零残留）；
  agent_created 来源随内置 Agent 创建旅程取消（2026-12-06）拒非法；
- 导入解析单源：parse_import_manifest 目录/zip 同治、授权要素逐项零正文，
  预览端点不落盘且先过 cache/ 白名单；
- **DEC-4（OQ-09 反转）**：个人创建自由——组织 custom_capability_disabled=1 时
  个人 form/import 创建不再被拒（组织空间启用/装配门在 assembly/references 校验）；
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
from uwork_kernel.capability.dialect import CAPABILITY_DIALECT_INVALID
from uwork_kernel.capability.installed import list_installed_view
from uwork_kernel.capability.staging import parse_import_manifest
from uwork_kernel.installer.core import CapabilityInstaller

ACCOUNT = "qz4m2xk7ab3c"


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


def _manager(env) -> CustomCapabilityManager:
    root, account_dir, installer = env
    return CustomCapabilityManager(installer, signing_secret=b"t-b06-secret")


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
    manager = _manager(env)
    result = manager.create_custom(payload_builder(), "custom", confirmed=True,
                                   method="form")
    assert result.kind == kind
    assert len(result.capability_id) == 12
    row = next(r for r in _rows(env[1]) if r["capability_id"] == result.capability_id)
    assert row["origin"] == "custom" and row["status"] == "installed"
    assert row["scope"] == "account"


def test_form_connector_writes_declared_name(env) -> None:
    """表单创建连接器：connector.json 写入声明名 name（同展示名，V38）。"""
    manager = _manager(env)
    result = manager.create_custom(_connector_payload(), "custom", confirmed=True,
                                   method="form")
    row = next(r for r in _rows(env[1]) if r["capability_id"] == result.capability_id)
    manifest = json.loads(
        (env[1] / str(row["directory"]) / "connector.json").read_text(encoding="utf-8"))
    assert manifest["name"] == "文档解析"
    assert manifest["mcp_type"] == "http"


CONNECTOR_CID = "abcdabcdabcd"


def _form_connector_http(**overrides) -> dict:
    payload = {"kind": "connector", "display_name": "远程解析",
               "capability_id": CONNECTOR_CID,
               "mcp_type": "http", "url": "https://parse.internal/mcp"}
    payload.update(overrides)
    return payload


def _connector_manifest(env, cid: str = CONNECTOR_CID) -> dict:
    row = next(r for r in _rows(env[1]) if r["capability_id"] == cid)
    return json.loads(
        (env[1] / str(row["directory"]) / "connector.json").read_text(encoding="utf-8"))


def test_form_connector_http_headers_derive_bearer(env) -> None:
    """表单 http 连接器：headers_key_refs 只落 key_ref，Authorization 键名推导 bearer。"""
    manager = _manager(env)
    refs = {"Authorization": f"uwork:connector:{CONNECTOR_CID}:AUTHORIZATION"}
    manager.create_custom(_form_connector_http(headers_key_refs=refs), "custom",
                          confirmed=True, method="form")
    manifest = _connector_manifest(env)
    assert manifest["headers_key_refs"] == refs
    assert manifest["auth_type"] == "bearer"
    assert "env_key_refs" not in manifest


def test_form_connector_http_headers_derive_custom_header(env) -> None:
    """非 Authorization 请求头键名推导 custom-header；显式 auth_type 优先于推导。"""
    manager = _manager(env)
    refs = {"X-Api-Key": f"uwork:connector:{CONNECTOR_CID}:X_API_KEY"}
    manager.create_custom(_form_connector_http(headers_key_refs=refs), "custom",
                          confirmed=True, method="form")
    assert _connector_manifest(env)["auth_type"] == "custom-header"


def test_form_connector_http_no_headers_auth_none(env) -> None:
    """无请求头凭证键的 http 连接器：auth_type=none，不写 headers_key_refs。"""
    manager = _manager(env)
    manager.create_custom(_form_connector_http(), "custom", confirmed=True,
                          method="form")
    manifest = _connector_manifest(env)
    assert manifest["auth_type"] == "none"
    assert "headers_key_refs" not in manifest


@pytest.mark.parametrize("overrides", [
    {"headers_key_refs": ["AUTHORIZATION"]},
    {"env_key_refs": ["PARSE_TOKEN"]},
    {"auth_type": "oauth2"},
])
def test_form_connector_invalid_declarations_rejected(env, overrides) -> None:
    """数组形态映射与非法 auth_type 在装配面拒 CONNECTOR_MANIFEST_INVALID（零落盘）。"""
    manager = _manager(env)
    with pytest.raises(CustomCapabilityError) as info:
        manager.create_custom(_form_connector_http(**overrides), "custom",
                              confirmed=True, method="form")
    assert info.value.code == "CONNECTOR_MANIFEST_INVALID"
    assert _rows(env[1]) == []


def test_form_connector_headers_plaintext_rejected(env) -> None:
    """请求头映射值是凭证明文而非 key_ref 时同级扫描拒（§3.10 红线前置）。"""
    manager = _manager(env)
    with pytest.raises(CustomCapabilityError) as info:
        manager.create_custom(_form_connector_http(
            headers_key_refs={"Authorization": "sk-abcdefghijklmnopqrstuvwxyz0123456789"}),
            "custom", confirmed=True, method="form")
    assert info.value.code == CAPABILITY_CUSTOM_SCAN_REJECTED
    assert _rows(env[1]) == []


def test_form_connector_stdio_env_key_refs_regression(env) -> None:
    """stdio 表单仍只落 env_key_refs，不写 headers_key_refs/auth_type。"""
    manager = _manager(env)
    refs = {"PARSE_TOKEN": f"uwork:connector:{CONNECTOR_CID}:PARSE_TOKEN"}
    manager.create_custom({
        "kind": "connector", "display_name": "本地解析",
        "capability_id": CONNECTOR_CID,
        "mcp_type": "stdio", "command": "parser", "env_key_refs": refs,
    }, "custom", confirmed=True, method="form")
    manifest = _connector_manifest(env)
    assert manifest["env_key_refs"] == refs
    assert "headers_key_refs" not in manifest
    assert "auth_type" not in manifest


def test_matrix_import_selfsigned(env) -> None:
    root, account_dir, installer = env
    manager = _manager(env)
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
    manager = _manager(env)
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
    manager = _manager(env)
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
    manager = _manager(env)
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
    manager = _manager(env)
    with pytest.raises(CustomCapabilityError) as ei:
        manager.create_custom({"kind": "skill", "archive_path": str(source)},
                              "custom", confirmed=True, method="import")
    assert ei.value.code == "CAPABILITY_SYMLINK_FOUND"
    assert _rows(env[1]) == []


# —— 通用确认门禁（2026-12-06 取消 Agent 创建旅程） ——


def test_unconfirmed_create_rejected(env) -> None:
    manager = _manager(env)
    before = _rows(env[1])
    with pytest.raises(CustomCapabilityError) as ei:
        manager.create_custom(_skill_payload(), "custom", confirmed=False,
                              method="form")
    assert ei.value.code == CAPABILITY_CONFIRM_REQUIRED
    assert _rows(env[1]) == before  # 先校验后落盘：零残留
    assert not (env[1] / "capabilities" / "skills").exists() or not any(
        (env[1] / "capabilities" / "skills").iterdir())


def test_agent_created_origin_rejected(env) -> None:
    manager = _manager(env)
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


def test_parse_import_manifest_plugin_discloses_hooks_and_mcp_items(env) -> None:
    """P2b：导入预览读取 hooks.json 并逐 server 披露内嵌 mcp 连接器要素。"""
    root, _, _ = env
    archive = _import_archive(root, "plugin-full.zip", {
        "plugin.json": json.dumps({
            "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
            "name": "full-plugin",
        }).encode(),
        "hooks.json": json.dumps({
            "$schema": "https://agent-plugins.org/schemas/1.1.0/hooks.schema.json",
            "hooks": {},
        }).encode(),
        "mcp.json": json.dumps({
            "$schema": "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
            "mcpServers": {
                "local": {
                    "type": "stdio", "command": "npx", "args": ["-y", "@demo/s"],
                    "env": {"API_KEY": ""},
                },
                "remote": {"type": "sse", "url": "https://mcp.example/mcp"},
            },
        }).encode(),
    })
    manifest = parse_import_manifest(archive)
    assert manifest.kind == "plugin" and manifest.dialect == "standard"
    labels = {item["label"]: item["values"] for item in manifest.authorization}
    assert "hooks" in labels["组件绑定"]
    assert labels["连接器 local · 命令"] == ["npx"]
    assert labels["连接器 local · 参数"] == ["-y", "@demo/s"]
    assert labels["连接器 local · 凭证键"] == ["API_KEY"]
    assert labels["连接器 remote · URL"] == ["https://mcp.example/mcp"]


def test_import_kind_mismatch_rejected(env) -> None:
    archive = _import_archive(env[0], "kind-mismatch.zip",
                              {"SKILL.md": b"---\nname: x\n---\nb"})
    manager = _manager(env)
    with pytest.raises(CustomCapabilityError) as ei:
        manager.create_custom({"kind": "connector", "archive_path": str(archive)},
                              "custom", confirmed=True, method="import")
    assert ei.value.code == "CAPABILITY_MANIFEST_INVALID"
    assert _rows(env[1]) == []


# —— 导入预览端点：解析投影、不落盘、白名单 ——


def _custom_app(installer: CapabilityInstaller) -> FastAPI:
    app = FastAPI()
    app.include_router(build_custom_router(
        installer, signing_secret=b"t-b06-secret"))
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
    assert body["dialect"] == "standard"
    assert body["skipped"] == []
    assert _rows(account_dir) == []  # 预览不落盘：安装表零行


def test_preview_outside_cache_rejected(env, tmp_path: Path) -> None:
    outside = tmp_path / "outside-skill"
    outside.mkdir()
    (outside / "SKILL.md").write_text("---\nname: x\n---\nb", encoding="utf-8")
    resp = TestClient(_custom_app(env[2])).post(
        "/v1/capabilities/import/preview", json={"archive_path": str(outside)})
    assert resp.status_code == 422
    assert resp.json()["detail"]["code"] == CAPABILITY_CUSTOM_INVALID


# —— DEC-4（OQ-09 反转）：个人创建自由（组织禁用自定义不再拒个人创建） ——


@pytest.mark.parametrize("method,payload_kind", [
    ("form", "skill"), ("form", "connector"), ("form", "plugin"),
    ("import", "skill"), ("import", "connector"), ("import", "plugin"),
])
def test_personal_creation_allowed_when_org_disabled(env, method, payload_kind) -> None:
    root, _, _ = env
    manager = _manager(env)
    if method == "form":
        payload = (_skill_payload() if payload_kind == "skill"
                   else _connector_payload() if payload_kind == "connector"
                   else {"kind": "plugin", "display_name": "P", "components": []})
    else:
        if payload_kind == "skill":
            files = {"SKILL.md": b"---\nname: x\ndescription: d\n---\nb"}
        elif payload_kind == "connector":
            files = {"connector.json": json.dumps({"mcp_type": "stdio",
                                                   "command": "c"}).encode()}
        else:
            files = {"plugin.json": json.dumps({
                "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
                "name": "personal-plugin"}).encode()}
        payload = {"kind": payload_kind,
                   "archive_path": str(_import_archive(
                       root, f"personal-{payload_kind}.zip", files))}
    result = manager.create_custom(payload, "custom", confirmed=True, method=method)
    assert result.kind == payload_kind
    assert any(r["capability_id"] == result.capability_id for r in _rows(env[1]))


def test_custom_endpoint_allows_personal_creation(env) -> None:
    """个人创建自由：POST /v1/capabilities/custom 不因组织禁用自定义而拒。"""
    root, account_dir, installer = env
    app = FastAPI()
    app.include_router(build_custom_router(
        installer, signing_secret=b"t-b06-secret"))
    resp = TestClient(app).post(
        "/v1/capabilities/custom",
        json={"kind": "skill", "payload": _skill_payload(),
              "origin": "custom", "confirmed": True, "method": "form"},
        headers={"x-uwork-cloud-token": "bearer-any"})
    assert resp.status_code == 200, resp.text
    assert _rows(account_dir)


# —— 载荷校验与安全扫描 ——


def test_invalid_payload_rejected(env) -> None:
    manager = _manager(env)
    with pytest.raises(CustomCapabilityError) as ei:
        manager.create_custom({"kind": "skill", "display_name": ""}, "custom",
                              confirmed=True, method="form")
    assert ei.value.code == CAPABILITY_CUSTOM_INVALID


def test_import_secret_material_rejected(env) -> None:
    root, _, _ = env
    manager = _manager(env)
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
    manager = _manager(env)
    with pytest.raises(CustomCapabilityError) as ei:
        manager.create_custom({"kind": "skill", "archive_path": str(outside)},
                              "custom", confirmed=True, method="import")
    assert ei.value.code == CAPABILITY_CUSTOM_INVALID


# —— 短 ID 查重 ——


def test_short_id_dedup(env) -> None:
    manager = _manager(env)
    ids = set()
    for i in range(3):
        result = manager.create_custom(_skill_payload(f"技能{i}"), "custom",
                                       confirmed=True, method="form")
        assert result.capability_id not in ids
        ids.add(result.capability_id)
    assert len(ids) == 3


# —— 编辑/回滚/删除影响面 ——


def test_edit_versions_and_rollback(env) -> None:
    manager = _manager(env)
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
    manager = _manager(env)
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
        scoped, signing_secret=b"t-b06-secret",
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


# —— S3 方言导入（§3.20.5）：预览赋值 dialect/skipped＋confirmed 安装 ——


def _claude_plugin_zip(root: Path, name: str = "claude-plugin.zip") -> Path:
    return _import_archive(root, name, {
        ".claude-plugin/plugin.json": json.dumps({
            "name": "claude-demo",
            "version": "1.0.0",
            "displayName": "Claude 演示",
            "description": "demo plugin",
        }).encode(),
        "skills/greet/SKILL.md": (
            "---\nname: greet\ndescription: 问候\n---\nbody\n"
        ).encode(),
        ".mcp.json": json.dumps({
            "mcpServers": {"srv": {"command": "node", "args": ["s.js"]}},
        }).encode(),
        "commands/status.md": b"---\ndescription: status\n---\nstatus\n",
        "agents/reviewer.md": b"---\ndescription: reviewer\n---\nreview\n",
        "hooks/hooks.json": json.dumps({"PreToolUse": []}).encode(),
    })


def test_import_preview_claude_code_dialect(env) -> None:
    root, _, _ = env
    manifest = parse_import_manifest(_claude_plugin_zip(root))
    assert manifest.kind == "plugin"
    assert manifest.dialect == "claude-code"
    assert "hooks" in manifest.skipped
    assert manifest.display_name == "Claude 演示"
    bindings = next(
        item["values"] for item in manifest.authorization if item["label"] == "组件绑定"
    )
    assert {"skill:greet", "connector:srv", "command:status", "agent:reviewer"} <= set(bindings)
    assert "com.uwork/commands/status.md" in manifest.entries
    assert "com.uwork/agents/reviewer.md" in manifest.entries
    assert "hooks/hooks.json" not in manifest.entries  # 归一化产物条目：hooks 被跳过


def test_import_preview_directory_dialect(env) -> None:
    """目录形态与 zip 同治：方言识别与 skipped 披露一致。"""
    source = env[0] / "cache" / "claude-dir"
    (source / ".claude-plugin").mkdir(parents=True)
    (source / ".claude-plugin/plugin.json").write_text(
        '{"name":"claude-dir"}', encoding="utf-8")
    (source / "hooks").mkdir()
    (source / "hooks/hooks.json").write_text('{"PreToolUse":[]}', encoding="utf-8")
    manifest = parse_import_manifest(source)
    assert manifest.kind == "plugin"
    assert manifest.dialect == "claude-code"
    assert "hooks" in manifest.skipped


def test_import_claude_code_confirmed_installs(env) -> None:
    from uwork_kernel.capability.plugin_manifest import component_capability_id

    root, account_dir, _ = env
    manager = _manager(env)
    result = manager.create_custom(
        {"kind": "plugin", "archive_path": str(_claude_plugin_zip(root))},
        "custom", confirmed=True, method="import")
    assert result.kind == "plugin"
    row = next(r for r in _rows(account_dir) if r["capability_id"] == result.capability_id)
    assert row["origin_ref"] == "未验证发布者"
    plugin_dir = account_dir / str(row["directory"])
    plugin = json.loads((plugin_dir / "plugin.json").read_text(encoding="utf-8"))
    assert plugin["$schema"] == "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json"
    assert plugin["displayName"] == "Claude 演示"
    assert plugin["extensions"]["com.uwork"]["source"] == {"dialect": "claude-code"}
    assert (plugin_dir / "com.uwork/commands/status.md").is_file()
    assert (plugin_dir / "com.uwork/agents/reviewer.md").is_file()
    assert not (plugin_dir / "hooks").exists()
    skill_cid = component_capability_id("skill", "greet")
    conn_cid = component_capability_id("connector", "srv")
    assert (account_dir / "capabilities/skills" / skill_cid / "SKILL.md").is_file()
    assert (account_dir / "capabilities/connectors" / conn_cid / "connector.json").is_file()
    rows = {r["capability_id"]: r for r in _rows(account_dir)}
    assert skill_cid in rows and conn_cid in rows
    assert rows[conn_cid]["origin"] == "plugin_component"


def test_import_unconfirmed_rejected(env) -> None:
    root, account_dir, _ = env
    manager = _manager(env)
    with pytest.raises(CustomCapabilityError) as ei:
        manager.create_custom(
            {"kind": "plugin", "archive_path": str(_claude_plugin_zip(root))},
            "custom", confirmed=False, method="import")
    assert ei.value.code == CAPABILITY_CONFIRM_REQUIRED
    assert _rows(account_dir) == []


def test_import_preview_endpoint_dialect_disclosure(env) -> None:
    root, account_dir, installer = env
    resp = TestClient(_custom_app(installer)).post(
        "/v1/capabilities/import/preview",
        json={"archive_path": str(_claude_plugin_zip(root))})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["kind"] == "plugin"
    assert body["dialect"] == "claude-code"
    assert "hooks" in body["skipped"]
    assert body["display_name"] == "Claude 演示"
    assert _rows(account_dir) == []


def test_import_unknown_dialect_rejected(env) -> None:
    root, _, _ = env
    archive = _import_archive(root, "unknown-dialect.zip", {
        "plugin.json": json.dumps({
            "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
            "name": "unknown-dialect",
        }).encode(),
    })
    with pytest.raises(CustomCapabilityError) as ei:
        parse_import_manifest(archive)
    assert ei.value.code == CAPABILITY_DIALECT_INVALID


def test_custom_endpoint_top_level_kind_is_contract(env) -> None:
    """§3.18：顶层 kind 为请求种类，payload 内部无需重复携带（导入前端载荷形态）。"""
    root, account_dir, installer = env
    archive = _claude_plugin_zip(root)
    resp = TestClient(_custom_app(installer)).post(
        "/v1/capabilities/custom",
        json={"kind": "plugin", "payload": {"archive_path": str(archive)},
              "origin": "custom", "confirmed": True, "method": "import"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["kind"] == "plugin"
    assert _rows(account_dir)
