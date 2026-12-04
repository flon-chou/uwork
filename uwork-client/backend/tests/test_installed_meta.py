"""已安装视图展示字段判据（T1-4；C8；§3.18；2026-12-04）。

- 列表行 display_name 取安装目录清单值；旧制品技能 summary 回退 SKILL.md
  frontmatter description；清单 summary 存在时优先；
- 清单与安装记录不一致、安装目录缺失时仅展示字段缺省（不抛错、不改状态语义）；
- 插件/连接器无清单 summary 时留空（无本地回退来源）。
"""

from __future__ import annotations

import json
import shutil
import zipfile
from pathlib import Path

from uwork_kernel.installer_api import list_installed_view
from uwork_kernel.installer_core import CapabilityInstaller
from uwork_kernel.installer_links import PluginInstaller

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
        "plugin.json": json.dumps({"skills": [], "connectors": []}).encode(),
    })
    PluginInstaller(installer).install_plugin(plugin, PLUGIN_ID, "custom")

    by_id = {row["capability_id"]: row for row in list_installed_view(installer)}
    assert by_id[CONNECTOR_ID]["summary"] == ""
    assert by_id[CONNECTOR_ID]["display_name"] == f"演示-{CONNECTOR_ID}"
    assert by_id[PLUGIN_ID]["summary"] == ""
    assert by_id[PLUGIN_ID]["display_name"] == f"演示-{PLUGIN_ID}"