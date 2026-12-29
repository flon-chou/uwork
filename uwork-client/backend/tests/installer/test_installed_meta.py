"""已安装视图展示字段判据（T1-4/T1-5；C7/C8；§3.18；2026-12-04）。

- 列表行 display_name 取安装目录清单值；旧制品技能 summary 回退 SKILL.md
  frontmatter description；清单 summary 存在时优先；
- 清单与安装记录不一致、安装目录缺失时仅展示字段缺省（不抛错、不改状态语义）；
- 插件/连接器无清单 summary 时留空（无本地回退来源）；
- 详情端点（C7）：三类各返事实＋入口内容（固定入口/上限/truncated）＋连接器声明键
  （零凭证值）＋插件组件；行缺失 404、实体不可用 409，不泄露路径。
"""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import zipfile
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.api.installer import build_installer_router
from uwork_kernel.capability.installed import (
    CONTENT_MAX_BYTES,
    installed_display_meta,
    list_installed_view,
)
from uwork_kernel.capability.plugin_manifest import component_capability_id
from uwork_kernel.installer.core import CapabilityInstaller
from uwork_kernel.installer.plugin_installer import PluginInstaller

SKILL_ID = "skillaaaaaa2"
CONNECTOR_ID = "connaaaaaaa2"
PLUGIN_ID = "pluginaaaaa2"


def _manifest(cid: str, kind: str, version: str = "1.0.0", **extra: object) -> bytes:
    data: dict[str, object] = {
        "capability_id": cid, "kind": kind, "version": version,
        "display_name": f"演示-{cid}"}
    data.update(extra)
    return json.dumps(data).encode()


def _skill_md(description: str | None = "旧制品技能描述") -> bytes:
    lines = ["---", "name: demo"]
    if description is not None:
        lines.append(f"description: {description}")
    lines += ["---", "# 演示技能", ""]
    return "\n".join(lines).encode()


def _archive(path: Path, files: dict[str, bytes]) -> Path:
    with zipfile.ZipFile(path, "w") as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return path


def _install_skill(installer: CapabilityInstaller, tmp_path: Path,
                   manifest: bytes | None = None, skill_md: bytes | None = None) -> None:
    archive = _archive(tmp_path / f"skill-{SKILL_ID}.zip", {
        "capability.json": manifest if manifest is not None else _manifest(SKILL_ID, "skill"),
        "SKILL.md": skill_md if skill_md is not None else _skill_md(),
    })
    installer.install(archive, SKILL_ID, "custom")


def test_display_name_and_skill_description_fallback(tmp_path: Path) -> None:
    """旧制品（清单无 summary）：展示名取清单，摘要回退 frontmatter description。"""
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    installer = CapabilityInstaller(data_root)
    _install_skill(installer, tmp_path)

    rows = list_installed_view(installer)
    assert rows[0]["display_name"] == f"演示-{SKILL_ID}"
    assert rows[0]["summary"] == "旧制品技能描述"


def test_manifest_summary_precedes_frontmatter(tmp_path: Path) -> None:
    """新制品：清单 summary 优先于 frontmatter description。"""
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    installer = CapabilityInstaller(data_root)
    _install_skill(installer, tmp_path,
                   manifest=_manifest(SKILL_ID, "skill", summary="清单声明摘要"))

    rows = list_installed_view(installer)
    assert rows[0]["summary"] == "清单声明摘要"


def test_declared_name_skill_from_frontmatter(tmp_path: Path) -> None:
    """V38：技能声明名取 SKILL.md frontmatter name；展示名取清单 display_name。"""
    directory = tmp_path / "skills" / SKILL_ID
    directory.mkdir(parents=True)
    (directory / "capability.json").write_bytes(
        _manifest(SKILL_ID, "skill", display_name="技能创建"))
    (directory / "SKILL.md").write_bytes(
        b"---\nname: skill-creator\ndescription: d\n---\n# x")

    meta = installed_display_meta(
        directory, capability_id=SKILL_ID, kind="skill", version="1.0.0")
    assert meta["name"] == "skill-creator"
    assert meta["display_name"] == "技能创建"
    assert meta["summary"] == "d"


def test_declared_name_connector_and_plugin_from_entry_json(tmp_path: Path) -> None:
    """V38：连接器/插件声明名取入口 json name；缺失回退 display_name（不回退能力 ID）。"""
    connector_dir = tmp_path / "connectors" / CONNECTOR_ID
    connector_dir.mkdir(parents=True)
    (connector_dir / "capability.json").write_bytes(
        _manifest(CONNECTOR_ID, "connector", display_name="抓取连接器"))
    (connector_dir / "connector.json").write_text(json.dumps(
        {"mcp_type": "stdio", "command": "npx", "name": "fetch"}), encoding="utf-8")
    meta = installed_display_meta(
        connector_dir, capability_id=CONNECTOR_ID, kind="connector", version="1.0.0")
    assert meta["name"] == "fetch"
    assert meta["display_name"] == "抓取连接器"

    plugin_dir = tmp_path / "plugins" / PLUGIN_ID
    plugin_dir.mkdir(parents=True)
    (plugin_dir / "capability.json").write_bytes(
        _manifest(PLUGIN_ID, "plugin", display_name="演示插件"))
    (plugin_dir / "plugin.json").write_text(json.dumps(
        {"$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
         "name": "my-plugin"}), encoding="utf-8")
    meta = installed_display_meta(
        plugin_dir, capability_id=PLUGIN_ID, kind="plugin", version="1.0.0")
    assert meta["name"] == "my-plugin"
    assert meta["display_name"] == "演示插件"


def test_declared_name_falls_back_to_display_name(tmp_path: Path) -> None:
    """V38：旧制品入口无 name → 声明名回退 display_name（不回退随机能力 ID）。"""
    skill_dir = tmp_path / "skills" / SKILL_ID
    skill_dir.mkdir(parents=True)
    (skill_dir / "capability.json").write_bytes(
        _manifest(SKILL_ID, "skill", display_name="旧技能"))
    (skill_dir / "SKILL.md").write_bytes(b"---\ndescription: d\n---\n# x")
    meta = installed_display_meta(
        skill_dir, capability_id=SKILL_ID, kind="skill", version="1.0.0")
    assert meta["name"] == "旧技能"
    assert meta["display_name"] == "旧技能"

    # 互校失败/目录缺省分支：name 同 display（=capability_id）
    mismatch = tmp_path / "other" / SKILL_ID
    mismatch.mkdir(parents=True)
    (mismatch / "capability.json").write_bytes(_manifest("otherskill22", "skill"))
    fallback = installed_display_meta(
        mismatch, capability_id=SKILL_ID, kind="skill", version="1.0.0")
    assert fallback["display_name"] == SKILL_ID
    assert fallback["name"] == SKILL_ID


def test_manifest_record_mismatch_degrades_fields(tmp_path: Path) -> None:
    """清单与安装记录互校失败：仅展示字段缺省，行与状态语义保留。"""
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    installer = CapabilityInstaller(data_root)
    _install_skill(installer, tmp_path)
    tampered = data_root / "capabilities" / "skills" / SKILL_ID / "capability.json"
    tampered.write_bytes(_manifest("otherskill22", "skill", summary="脏摘要"))

    rows = list_installed_view(installer)
    assert rows[0]["display_name"] == SKILL_ID
    assert rows[0]["summary"] == ""
    assert rows[0]["status"] == "installed"


def test_missing_directory_does_not_break_list(tmp_path: Path) -> None:
    """安装目录缺失：列表仍返回该行，展示字段缺省。"""
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    installer = CapabilityInstaller(data_root)
    _install_skill(installer, tmp_path)
    shutil.rmtree(data_root / "capabilities" / "skills" / SKILL_ID)

    rows = list_installed_view(installer)
    assert [row["capability_id"] for row in rows] == [SKILL_ID]
    assert rows[0]["display_name"] == SKILL_ID
    assert rows[0]["summary"] == ""


def test_connector_and_plugin_summary_empty_without_manifest(tmp_path: Path) -> None:
    """插件/连接器：清单无 summary 时留空（不误用 frontmatter/其他字段）。"""
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    installer = CapabilityInstaller(data_root)
    connector = _archive(tmp_path / "conn.zip", {
        "capability.json": _manifest(CONNECTOR_ID, "connector"),
        "connector.json": json.dumps(
            {"mcp_type": "http", "url": "https://example.invalid/mcp"}).encode(),
    })
    installer.install(connector, CONNECTOR_ID, "custom")
    plugin = _archive(tmp_path / "plugin.zip", {
        "capability.json": _manifest(PLUGIN_ID, "plugin"),
        "plugin.json": json.dumps({
            "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
            "name": "empty-plugin",
        }).encode(),
    })
    PluginInstaller(installer).install_plugin(plugin, PLUGIN_ID, "custom")

    by_id = {row["capability_id"]: row for row in list_installed_view(installer)}
    assert by_id[CONNECTOR_ID]["summary"] == ""
    assert by_id[CONNECTOR_ID]["display_name"] == f"演示-{CONNECTOR_ID}"
    assert by_id[PLUGIN_ID]["summary"] == ""
    assert by_id[PLUGIN_ID]["display_name"] == f"演示-{PLUGIN_ID}"


# —— C7：已安装详情端点 ——


def _client(data_root: Path) -> TestClient:
    app = FastAPI()
    app.include_router(build_installer_router(data_root))
    return TestClient(app)


def _detail_of(data_root: Path, cid: str) -> tuple[int, dict[str, object]]:
    resp = _client(data_root).get(f"/v1/capabilities/{cid}/detail")
    return resp.status_code, resp.json()


def test_detail_skill_facts_and_content(tmp_path: Path) -> None:
    """技能详情：事实字段＋SKILL.md 全文（固定入口，未截断）。"""
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    installer = CapabilityInstaller(data_root)
    _install_skill(installer, tmp_path)

    status, body = _detail_of(data_root, SKILL_ID)
    assert status == 200, body
    assert body["display_name"] == f"演示-{SKILL_ID}"
    assert body["summary"] == "旧制品技能描述"
    assert body["kind"] == "skill" and body["version"] == "1.0.0"
    assert body["origin"] == "custom" and body["installed_at"]
    content = body["content"]
    assert content["filename"] == "SKILL.md"
    assert content["truncated"] is False
    assert "# 演示技能" in content["text"]
    assert body["credential_keys"] == [] and body["components"] == []


def test_detail_skill_content_truncates_at_limit(tmp_path: Path) -> None:
    """入口文件超上限：返回前缀并标记 truncated（不抛 500）。"""
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    installer = CapabilityInstaller(data_root)
    big = b"---\nname: demo\n---\n" + os.urandom(200 * 1024).hex().encode()
    _install_skill(installer, tmp_path, skill_md=big)

    status, body = _detail_of(data_root, SKILL_ID)
    assert status == 200, body
    assert body["content"]["truncated"] is True
    assert len(body["content"]["text"]) == CONTENT_MAX_BYTES


def test_detail_connector_declares_keys_without_values(tmp_path: Path) -> None:
    """连接器详情：声明键元数据（键名/用途/必填/引用），零凭证值。"""
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    installer = CapabilityInstaller(data_root)
    connector = _archive(tmp_path / "conn.zip", {
        "capability.json": _manifest(CONNECTOR_ID, "connector"),
        "connector.json": json.dumps({
            "mcp_type": "http", "url": "https://example.invalid/mcp",
            "headers_key_refs": {"Authorization": f"uwork:connector:{CONNECTOR_ID}:TOKEN"},
            "credential_keys": [{"key": "TOKEN", "name": "Authorization",
                                 "description": "访问令牌"}],
        }).encode(),
    })
    installer.install(connector, CONNECTOR_ID, "custom")

    status, body = _detail_of(data_root, CONNECTOR_ID)
    assert status == 200, body
    assert body["content"]["filename"] == "connector.json"
    keys = body["credential_keys"]
    assert keys == [{
        "key": "TOKEN", "name": "Authorization",
        "key_ref": f"uwork:connector:{CONNECTOR_ID}:TOKEN", "target": "header",
        "description": "访问令牌", "is_required": True, "is_secret": True,
    }]
    assert all("value" not in row for row in keys)


def test_detail_plugin_lists_declared_components(tmp_path: Path) -> None:
    """插件详情：标准容器推导组件清单（确定性短 ID；skills/ 固定位）。"""
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    installer = CapabilityInstaller(data_root)
    plugin = _archive(tmp_path / "plugin.zip", {
        "capability.json": _manifest(PLUGIN_ID, "plugin"),
        "plugin.json": json.dumps({
            "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
            "name": "demo-plugin",
        }).encode(),
        "skills/greet/SKILL.md": b"---\nname: greet\ndescription: d\n---\nbody\n",
    })
    PluginInstaller(installer).install_plugin(plugin, PLUGIN_ID, "custom")

    status, body = _detail_of(data_root, PLUGIN_ID)
    assert status == 200, body
    assert body["components"] == [{
        "capability_id": component_capability_id("skill", "greet"),
        "kind": "skill", "version": "1.0.0", "name": "greet",
        "display_name": "greet", "path": "skills/greet", "binding": False,
    }]
    assert body["versions"] == []


def test_detail_plugin_lists_binding_components_and_custom_versions(
    tmp_path: Path,
) -> None:
    from uwork_kernel.api.installer import build_installer_router
    from uwork_kernel.platform.db import init_databases

    data_root = tmp_path / "data-root"
    data_root.mkdir()
    account_dir = data_root / "accounts" / "qz4m2xk7ab3c"
    init_databases(account_dir)
    installer = CapabilityInstaller(
        data_root, scope="account", account_dir=account_dir)
    archive = _archive(tmp_path / "plugin.zip", {
        "capability.json": _manifest(PLUGIN_ID, "plugin"),
        "plugin.json": json.dumps({
            "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
            "name": "demo-plugin",
        }).encode(),
        "skills/greet/SKILL.md": b"---\nname: greet\ndescription: d\n---\nv1\n",
        "com.uwork/commands/status.md": (
            "---\ndescription: 状态\n---\n状态正文\n").encode(),
        "com.uwork/agents/reviewer.md": (
            "---\ndescription: 审阅\n---\n你是审阅者。\n").encode(),
    })
    PluginInstaller(installer).install_plugin(archive, PLUGIN_ID, "custom")
    versions = account_dir / "capabilities" / "plugins" / PLUGIN_ID / ".uwork-versions"
    versions.mkdir()
    (versions / "1.0.0.zip").write_bytes(b"v1")
    (versions / "1.0.1.zip").write_bytes(b"v2")
    app = FastAPI()
    app.include_router(build_installer_router(data_root, account_dir=account_dir))
    resp = TestClient(app).get(f"/v1/capabilities/{PLUGIN_ID}/detail?scope=account")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    by_kind = {(c["kind"], c["display_name"]): c for c in body["components"]}
    assert ("command", "status") in by_kind
    assert by_kind[("command", "status")]["binding"] is True
    assert by_kind[("command", "status")]["capability_id"] == ""
    assert ("agent", "reviewer") in by_kind
    assert ("skill", "greet") in by_kind and by_kind[("skill", "greet")]["binding"] is False
    assert body["versions"] == ["1.0.1", "1.0.0"]


def test_detail_not_installed_returns_404(tmp_path: Path) -> None:
    """未安装行：404＋CAPABILITY_NOT_INSTALLED（既有错误口径）。"""
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    status, body = _detail_of(data_root, SKILL_ID)
    assert status == 404
    assert body["detail"]["code"] == "CAPABILITY_NOT_INSTALLED"


def test_detail_missing_directory_is_unavailable(tmp_path: Path) -> None:
    """安装目录缺失：409＋CAPABILITY_REFERENCE_UNAVAILABLE，不泄露路径。"""
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    installer = CapabilityInstaller(data_root)
    _install_skill(installer, tmp_path)
    shutil.rmtree(data_root / "capabilities" / "skills" / SKILL_ID)

    status, body = _detail_of(data_root, SKILL_ID)
    assert status == 409
    assert body["detail"]["code"] == "CAPABILITY_REFERENCE_UNAVAILABLE"
    assert str(data_root) not in json.dumps(body)


def test_detail_recorded_directory_mismatch_is_unavailable(tmp_path: Path) -> None:
    """安装记录目录与固定目录不一致：409（不按脏路径读取）。"""
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    installer = CapabilityInstaller(data_root)
    _install_skill(installer, tmp_path)
    with sqlite3.connect(data_root / "install.db") as conn:
        conn.execute(
            "UPDATE business_capability_install SET directory=? WHERE capability_id=?",
            ("capabilities/skills/otheraaaaaa2", SKILL_ID))

    status, body = _detail_of(data_root, SKILL_ID)
    assert status == 409
    assert body["detail"]["code"] == "CAPABILITY_REFERENCE_UNAVAILABLE"


def _account_env(tmp_path: Path) -> tuple[Path, Path]:
    from uwork_kernel.platform.db import init_databases

    data_root = tmp_path / "data-root"
    data_root.mkdir()
    account_dir = data_root / "accounts" / "qz4m2xk7ab3c"
    init_databases(account_dir)
    return data_root, account_dir


def _client_both(data_root: Path, account_dir: Path) -> TestClient:
    app = FastAPI()
    app.include_router(build_installer_router(data_root, account_dir=account_dir))
    return TestClient(app)


def _install_account_skill(
    account_dir: Path, tmp_path: Path, cid: str,
    version: str = "1.0.0", name: str = "账号技能",
) -> None:
    installer = CapabilityInstaller(data_root_dir(account_dir), scope="account",
                                    account_dir=account_dir)
    archive = _archive(tmp_path / f"acct-{cid}.zip", {
        "capability.json": _manifest(cid, "skill", version, display_name=name),
        "SKILL.md": _skill_md(),
    })
    installer.install(archive, cid, "custom")


def data_root_dir(account_dir: Path) -> Path:
    return account_dir.parent.parent


def test_list_aggregates_device_and_account_with_scope(tmp_path: Path) -> None:
    """N1：未传 scope 的列表聚合 device+account 并逐行附 scope。"""
    data_root, account_dir = _account_env(tmp_path)
    _install_skill(CapabilityInstaller(data_root), tmp_path)
    _install_account_skill(account_dir, tmp_path, "acctskill222")
    client = _client_both(data_root, account_dir)

    resp = client.get("/v1/capabilities")
    assert resp.status_code == 200, resp.text
    rows = {row["capability_id"]: row for row in resp.json()["capabilities"]}
    assert rows[SKILL_ID]["scope"] == "device"
    assert rows["acctskill222"]["scope"] == "account"

    scoped = client.get("/v1/capabilities?scope=device")
    assert scoped.status_code == 200
    scoped_ids = {row["capability_id"] for row in scoped.json()["capabilities"]}
    assert SKILL_ID in scoped_ids and "acctskill222" not in scoped_ids


def test_detail_and_uninstall_reach_account_without_scope(tmp_path: Path) -> None:
    """N1：未传 scope 的 detail/uninstall 跨域定位到账号级安装行。"""
    data_root, account_dir = _account_env(tmp_path)
    cid = "acctskill222"
    _install_account_skill(account_dir, tmp_path, cid)
    client = _client_both(data_root, account_dir)

    detail = client.get(f"/v1/capabilities/{cid}/detail")
    assert detail.status_code == 200, detail.text
    assert detail.json()["capability_id"] == cid

    uninstalled = client.post(f"/v1/capabilities/{cid}/uninstall")
    assert uninstalled.status_code == 200, uninstalled.text
    assert client.get(f"/v1/capabilities/{cid}/detail").status_code == 404
    with sqlite3.connect(account_dir / "platform.db") as conn:
        (status,) = conn.execute(
            "SELECT status FROM business_capability_install"
            " WHERE scope='account' AND capability_id=?", (cid,)).fetchone()
    assert status == "uninstalled"


def test_dual_scope_detail_and_uninstall_prefer_device(tmp_path: Path) -> None:
    """N1：同 ID 双域并存时 detail/uninstall 按 device 优先解析。"""
    data_root, account_dir = _account_env(tmp_path)
    _install_skill(CapabilityInstaller(data_root), tmp_path)
    _install_account_skill(account_dir, tmp_path, SKILL_ID, version="2.0.0",
                           name="账号技能")
    client = _client_both(data_root, account_dir)

    detail = client.get(f"/v1/capabilities/{SKILL_ID}/detail")
    assert detail.status_code == 200, detail.text
    assert detail.json()["version"] == "1.0.0"
    assert detail.json()["display_name"] == f"演示-{SKILL_ID}"

    assert client.post(f"/v1/capabilities/{SKILL_ID}/uninstall").status_code == 200
    with sqlite3.connect(data_root / "install.db") as conn:
        (device_status,) = conn.execute(
            "SELECT status FROM business_capability_install"
            " WHERE scope='device' AND capability_id=?", (SKILL_ID,)).fetchone()
    with sqlite3.connect(account_dir / "platform.db") as conn:
        (account_status,) = conn.execute(
            "SELECT status FROM business_capability_install"
            " WHERE scope='account' AND capability_id=?", (SKILL_ID,)).fetchone()
    assert device_status == "uninstalled" and account_status == "installed"

    remaining = client.get(f"/v1/capabilities/{SKILL_ID}/detail")
    assert remaining.status_code == 200, remaining.text
    assert remaining.json()["version"] == "2.0.0"


def test_operations_aggregates_scopes_with_scope_field(tmp_path: Path) -> None:
    """N1：未传 scope 的操作对账视图聚合两域并逐行附 scope。"""
    data_root, account_dir = _account_env(tmp_path)
    _install_skill(CapabilityInstaller(data_root), tmp_path)
    _install_account_skill(account_dir, tmp_path, "acctskill222")
    client = _client_both(data_root, account_dir)

    ops = client.get("/v1/capabilities/operations")
    assert ops.status_code == 200, ops.text
    by_cid = {row["capability_id"]: row for row in ops.json()["operations"]}
    assert by_cid[SKILL_ID]["scope"] == "device"
    assert by_cid["acctskill222"]["scope"] == "account"

    scoped = client.get("/v1/capabilities/operations?scope=account")
    assert scoped.status_code == 200
    assert {row["capability_id"] for row in scoped.json()["operations"]} == {
        "acctskill222"}