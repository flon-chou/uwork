"""旧能力导入判据（T-b09；US-CLI-48；§1.8；L6）。

- 只读扫描旧根（~/.workdeck）：SKILL.md 形态兼容/不兼容重装清单/残留不迁；
- 导入＝转换装入固定目录 origin=migration＋「自旧版本导入」标；可重试幂等；
- **范围红线负例**：旧根内账号凭证/会话历史/空间绑定/记忆/票据零读取零写入
  （拒入目录不降＋哨兵内容不变＋旧根全树前后一致）；
- 失败不损坏旧目录；新旧数据互不相通。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from uwork_kernel.capability.legacy_import import MigrationImport, scan_legacy

NEW_CID_PREFIX_LEN = 12


def _make_legacy(root: Path) -> None:
    (root / "skills" / "gongwen").mkdir(parents=True)
    (root / "skills" / "gongwen" / "SKILL.md").write_text(
        "---\nname: 公文整理\ndescription: 旧版技能\n---\n# 公文\n", encoding="utf-8")
    (root / "skills" / "gongwen" / "script.py").write_text("print(1)", encoding="utf-8")
    (root / "skills" / "broken").mkdir(parents=True)
    (root / "skills" / "broken" / "SKILL.md").write_text("no frontmatter", encoding="utf-8")
    (root / "connectors" / "legacy-conn").mkdir(parents=True)
    (root / "connectors" / "legacy-conn" / "connector.json").write_text(
        json.dumps({"mcp_type": "http", "url": "https://old.internal/mcp"}),
        encoding="utf-8")
    # §1.8 残留：不迁移
    (root / "skills-cache").mkdir()
    (root / "skills-cache" / "junk.txt").write_text("x", encoding="utf-8")
    # 范围红线目录（零读取零写入的负例面）
    for redline in ("accounts", "sessions", "spaces", "memory", "credentials"):
        (root / redline).mkdir()
    (root / "credentials" / "tokens.json").write_text(
        '{"token": "SENTINEL-CREDENTIAL-9a2f"}', encoding="utf-8")
    (root / "sessions" / "history.db").write_bytes(b"SENTINEL-SESSIONS-77ce")
    (root / "memory" / "reme").write_bytes(b"SENTINEL-MEMORY-31b0")
    (root / "spaces" / "bindings.json").write_text(
        '{"SENTINEL-SPACE-BINDING": 1}', encoding="utf-8")
    (root / "accounts" / "a@b.c.json").write_text("SENTINEL-ACCOUNT-52d1",
                                                  encoding="utf-8")


def _tree_snapshot(root: Path) -> dict[str, bytes]:
    return {p.relative_to(root).as_posix(): p.read_bytes()
            for p in root.rglob("*") if p.is_file()}


@pytest.fixture
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    legacy = tmp_path / "dot-workdeck"
    _make_legacy(legacy)
    migrator = MigrationImport(data_root, legacy_root=legacy)
    return data_root, legacy, migrator


# —— 只读扫描 ——


def test_scan_legacy_readonly_report(env) -> None:
    _, legacy, migrator = env
    before = _tree_snapshot(legacy)
    report = scan_legacy(legacy)
    by_path = {item.legacy_path: item for item in report.items}
    assert "skills/gongwen" in by_path and by_path["skills/gongwen"].compatible
    assert by_path["skills/gongwen"].kind == "skill"
    assert "connectors/legacy-conn" in by_path
    reinstall_paths = {item.legacy_path for item in report.reinstall}
    assert "skills/broken" in reinstall_paths  # 无 frontmatter→重装清单
    assert "skills-cache" in report.skipped_residue  # §1.8 残留不迁
    assert {"accounts", "sessions", "spaces", "memory", "credentials"} \
        <= set(report.redline_guarded)  # 红线目录显式拒入
    assert _tree_snapshot(legacy) == before  # 零写入


# —— 范围红线负例：零读取零写入 ——


def test_redline_zero_read_zero_write(env) -> None:
    data_root, legacy, migrator = env
    before = _tree_snapshot(legacy)
    # 读取审计：包裹 open 记录旧根红线路径是否被打开
    opened_redline: list[str] = []
    real_open = open

    def audited_open(file, mode="r", *args, **kwargs):
        try:
            resolved = Path(file).resolve()
        except (TypeError, ValueError):
            resolved = Path(str(file))
        legacy_resolved = legacy.resolve()
        if legacy_resolved in resolved.parents:
            rel = resolved.relative_to(legacy_resolved)
            if rel.parts[0] in {"accounts", "sessions", "spaces", "memory",
                                "credentials"}:
                opened_redline.append(str(rel))
        return real_open(file, mode, *args, **kwargs)

    import builtins

    original_open = builtins.open
    builtins.open = audited_open
    try:
        scan = scan_legacy(legacy)
        result = migrator.import_items(
            [item.id for item in scan.items if item.compatible])
    finally:
        builtins.open = original_open
    assert opened_redline == []  # 红线路径零读取
    assert _tree_snapshot(legacy) == before  # 旧根零写入（不损坏）
    assert result.imported  # 兼容项导入成功


# —— 导入语义 ——


def test_import_compatible_skill_with_origin_migration(env) -> None:
    data_root, legacy, migrator = env
    scan = scan_legacy(legacy)
    skill_item = next(item for item in scan.items if item.legacy_path == "skills/gongwen")
    report = migrator.import_items([skill_item.id])
    assert len(report.imported) == 1
    entry = report.imported[0]
    assert len(entry.capability_id) == NEW_CID_PREFIX_LEN
    target = data_root / "capabilities" / "skills" / entry.capability_id
    assert (target / "SKILL.md").read_text(encoding="utf-8").startswith("---")
    assert (target / "script.py").is_file()
    # origin=migration＋「自旧版本导入」标
    import sqlite3

    with sqlite3.connect(data_root / "install.db") as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT origin, origin_ref FROM business_capability_install"
            " WHERE capability_id=?", (entry.capability_id,)).fetchone()
    assert row["origin"] == "migration"
    assert "自旧版本导入" in str(row["origin_ref"])
    # 新旧互不相通：旧根原样、新目录在新固定位置
    assert (legacy / "skills" / "gongwen" / "SKILL.md").is_file()


def test_import_retry_idempotent(env) -> None:
    _, legacy, migrator = env
    scan = scan_legacy(legacy)
    skill_item = next(item for item in scan.items if item.legacy_path == "skills/gongwen")
    first = migrator.import_items([skill_item.id])
    second = migrator.import_items([skill_item.id])  # 可重试：幂等跳过
    assert len(first.imported) == 1
    assert second.imported == ()
    assert second.skipped == [skill_item.id]


def test_incompatible_goes_to_reinstall_list(env) -> None:
    _, legacy, migrator = env
    scan = scan_legacy(legacy)
    report = migrator.import_items([item.id for item in scan.items])
    assert any("skills/broken" in entry.legacy_path for entry in report.reinstall)
    # 不兼容项带市场重装指引（REQ-MIGRATION-02）
    assert all(entry.market_hint for entry in report.reinstall)
    assert not any("skills-cache" in entry.legacy_path for entry in report.reinstall)


def test_import_failure_keeps_legacy_intact(env, monkeypatch: pytest.MonkeyPatch) -> None:
    data_root, legacy, migrator = env
    scan = scan_legacy(legacy)
    skill_item = next(item for item in scan.items if item.legacy_path == "skills/gongwen")
    before = _tree_snapshot(legacy)

    def broken_install(*args: object, **kwargs: object):
        raise RuntimeError("disk full")

    from uwork_kernel.installer.core import CapabilityInstaller

    monkeypatch.setattr(CapabilityInstaller, "install", broken_install)
    report = migrator.import_items([skill_item.id])
    assert report.failed == [skill_item.id]
    assert _tree_snapshot(legacy) == before  # 失败不损坏旧目录
