"""记忆条目文件投影与操作判据（US-CLI-21；§8.7 条目管理）。

- 四类目录（digest/personal、digest/procedure、digest/wiki、daily/<date>/<slug>）
  扫描与排除（天索引 daily/<date>.md、隐藏段、内部目录）；
- frontmatter 标题优先级 name → 首个 `# ` 标题 → 文件名，解析失败回退；
- 路径白名单（禁绝对路径/`..`/隐藏段/天索引/非法日期）；
- 新建标题清洗、重名去重不覆盖；编辑 mtime 冲突 409；daily 删除返回日期。
"""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from uwork_kernel.knowledge.memory_entries import (
    CATEGORY_DAILY,
    CATEGORY_PERSONAL,
    CATEGORY_PROCEDURE,
    CATEGORY_WIKI,
    DeletedEntry,
    EntryDetail,
    EntryView,
    MemoryEntryConflict,
    clear_entries,
    create_entry,
    delete_entry,
    get_entry,
    list_entries,
    update_entry,
)

_MTIME_PREF = 1_700_000_005_123_000_000
_MTIME_SESSION = 1_700_000_004_456_000_000
_MTIME_WIKI = 1_700_000_003_000_000_000
_MTIME_BROKEN = 1_700_000_002_789_000_000
_MTIME_HEADING = 1_700_000_001_123_000_000
_MTIME_STEM = 1_699_999_999_000_000_000
_MTIME_NEWEST = 1_700_000_009_000_000_000


def _write(path: Path, text: str, *, mtime_ns: int | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    if mtime_ns is not None:
        os.utime(path, ns=(mtime_ns, mtime_ns))


def _seed_vault(root: Path) -> None:
    _write(
        root / "digest/personal/pref-a.md",
        "---\nname: 简洁文风\ndescription: 输出偏好\n---\n\n- 回复简洁\n",
        mtime_ns=_MTIME_PREF,
    )
    _write(
        root / "daily/2026-11-23/session-a.md",
        "---\nname: 会话要点\ndescription: 当日回写\n---\n\n- 偏好简洁\n",
        mtime_ns=_MTIME_SESSION,
    )
    _write(
        root / "digest/wiki/term.md",
        "---\nname: 术语表\n---\n\n- 术语\n",
        mtime_ns=_MTIME_WIKI,
    )
    # frontmatter 损坏：整体回退到正文标题解析
    _write(
        root / "digest/procedure/broken.md",
        "---\nname: [unclosed\n---\n\n# 破损标题\n\n正文\n",
        mtime_ns=_MTIME_BROKEN,
    )
    _write(
        root / "digest/personal/heading.md",
        "# 标题优先\n\n正文\n",
        mtime_ns=_MTIME_HEADING,
    )
    _write(
        root / "digest/wiki/stem-only.md",
        "只有正文\n",
        mtime_ns=_MTIME_STEM,
    )
    # 以下均不列入：天索引、隐藏文件、内部目录、非法日期目录、非 md
    _write(root / "daily/2026-11-23.md", "# 天索引\n", mtime_ns=_MTIME_NEWEST)
    _write(root / "digest/personal/.hidden.md", "# 隐藏\n", mtime_ns=_MTIME_NEWEST)
    _write(root / "digest/personal/.draft.md", "# 隐藏草稿\n", mtime_ns=_MTIME_NEWEST)
    _write(root / "digest/personal/note.txt", "非 md\n", mtime_ns=_MTIME_NEWEST)
    _write(root / "daily/2026-11-23/ignored.txt", "非 md\n", mtime_ns=_MTIME_NEWEST)
    _write(root / "daily/not-a-date/note.md", "# 非法日期\n", mtime_ns=_MTIME_NEWEST)
    _write(root / "daily/2026-11-23/.hidden.md", "# 隐藏\n", mtime_ns=_MTIME_NEWEST)
    for internal in ("metadata", "session", "mem_session", "resource"):
        _write(root / f"{internal}/index.md", "# 内部\n", mtime_ns=_MTIME_NEWEST)
    _write(root / "digest/unknown/other.md", "# 其他桶\n", mtime_ns=_MTIME_NEWEST)


def test_list_entries_scans_four_categories_excludes_derived_and_internal(
    tmp_path: Path,
) -> None:
    """四类扫描与排除：天索引/隐藏段/内部目录/非法日期目录均不列入。"""
    root = tmp_path / "vault"
    _seed_vault(root)

    entries = list_entries(root)
    assert all(isinstance(entry, EntryView) for entry in entries)
    # 按 updated_at 倒序（mtime 降序）
    assert [entry.id for entry in entries] == [
        "digest/personal/pref-a.md",
        "daily/2026-11-23/session-a.md",
        "digest/wiki/term.md",
        "digest/procedure/broken.md",
        "digest/personal/heading.md",
        "digest/wiki/stem-only.md",
    ]
    by_id = {entry.id: entry for entry in entries}
    pref = by_id["digest/personal/pref-a.md"]
    assert pref.category == CATEGORY_PERSONAL
    assert pref.title == "简洁文风"
    assert pref.description == "输出偏好"
    assert pref.date is None
    daily = by_id["daily/2026-11-23/session-a.md"]
    assert daily.category == CATEGORY_DAILY
    assert daily.date == "2026-11-23"
    assert daily.title == "会话要点"
    assert by_id["digest/wiki/term.md"].category == CATEGORY_WIKI
    broken = by_id["digest/procedure/broken.md"]
    assert broken.category == CATEGORY_PROCEDURE
    assert broken.title == "破损标题"  # 解析失败回退正文标题
    assert broken.description == ""
    heading = by_id["digest/personal/heading.md"]
    assert heading.title == "标题优先"  # 无 frontmatter name → 首个 `# ` 标题
    assert by_id["digest/wiki/stem-only.md"].title == "stem-only"  # 回退文件名
    # 列表不含正文与物理路径
    pref_view = repr(pref)
    assert "- 回复简洁" not in pref_view
    assert ".reme" not in pref_view and str(tmp_path) not in pref_view


def test_get_entry_returns_raw_content_mtime_and_metadata(tmp_path: Path) -> None:
    root = tmp_path / "vault"
    _seed_vault(root)

    detail = get_entry(root, "daily/2026-11-23/session-a.md")
    assert isinstance(detail, EntryDetail)
    assert detail.id == "daily/2026-11-23/session-a.md"
    assert detail.content.startswith("---\nname: 会话要点")
    assert "- 偏好简洁" in detail.content
    assert detail.category == CATEGORY_DAILY
    assert detail.date == "2026-11-23"
    assert detail.title == "会话要点"
    assert detail.description == "当日回写"
    assert detail.mtime == detail.updated_at
    assert detail.mtime.endswith("+00:00")
    assert ".456000+00:00" in detail.mtime  # 微秒精度保留

    digest = get_entry(root, "digest/personal/pref-a.md")
    assert digest.date is None and digest.category == CATEGORY_PERSONAL


@pytest.mark.parametrize(
    "bad_id",
    [
        "",
        "/etc/passwd.md",
        "../escape.md",
        "digest/personal/../wiki/a.md",
        "digest/personal/./a.md",
        "digest/personal/.hidden.md",
        "digest/personal/a.txt",
        "digest/personal/a.md/",
        "digest/personal/sub/a.md",
        "digest/unknown/a.md",
        "daily/2026-11-23.md",
        "daily/2026-13-40/a.md",
        "daily/notes/a.md",
        "daily/2026-11-23/a/b.md",
        "metadata/a.md",
        "digest\\personal\\a.md",
    ],
)
def test_invalid_entry_ids_are_rejected(tmp_path: Path, bad_id: str) -> None:
    """路径白名单：非法标识一律 ValueError（API 422）。"""
    root = tmp_path / "vault"
    _seed_vault(root)
    with pytest.raises(ValueError):
        get_entry(root, bad_id)
    with pytest.raises(ValueError):
        delete_entry(root, bad_id)


def test_missing_entry_raises_lookup_error(tmp_path: Path) -> None:
    root = tmp_path / "vault"
    _seed_vault(root)
    missing = "digest/personal/none.md"
    with pytest.raises(LookupError):
        get_entry(root, missing)
    with pytest.raises(LookupError):
        update_entry(root, missing, "正文", "2023-11-14T22:13:20+00:00")
    with pytest.raises(LookupError):
        delete_entry(root, missing)


def test_create_entry_cleans_title_and_deduplicates_without_overwrite(
    tmp_path: Path,
) -> None:
    """新建：标题清洗、默认描述=标题、frontmatter source=manual、重名 -2/-3 不覆盖。"""
    root = tmp_path / "vault"
    first = create_entry(
        root, CATEGORY_PERSONAL, "  项目/口径: 一?* ", "  ", "- 要点一\n"
    )
    assert first.id == "digest/personal/项目口径 一.md"
    assert first.category == CATEGORY_PERSONAL
    assert first.title == "项目口径 一"
    assert first.description == "项目口径 一"
    assert first.date is None
    text = (root / first.id).read_text(encoding="utf-8")
    assert "name: 项目口径 一" in text
    assert "description: 项目口径 一" in text
    assert "source: manual" in text
    assert "- 要点一" in text

    second = create_entry(
        root, CATEGORY_PERSONAL, "项目/口径: 一?*", "自定义描述", "- 要点二\n"
    )
    assert second.id == "digest/personal/项目口径 一-2.md"
    assert second.description == "自定义描述"
    assert "- 要点二" in (root / second.id).read_text(encoding="utf-8")
    assert "- 要点一" in (root / first.id).read_text(encoding="utf-8")

    third = create_entry(root, CATEGORY_PERSONAL, "项目/口径: 一?*", None, "- 要点三\n")
    assert third.id == "digest/personal/项目口径 一-3.md"
    assert "- 要点一" in (root / first.id).read_text(encoding="utf-8")


def test_create_entry_title_length_dots_and_validation(tmp_path: Path) -> None:
    root = tmp_path / "vault"
    long = create_entry(root, CATEGORY_WIKI, "长" * 70, None, "正文\n")
    assert len(long.title) == 60
    assert long.id == f"digest/wiki/{'长' * 60}.md"

    dotted = create_entry(root, CATEGORY_PROCEDURE, "..流程..", None, "步骤\n")
    assert dotted.id == "digest/procedure/流程.md"

    with pytest.raises(ValueError):
        create_entry(root, CATEGORY_PERSONAL, " ./: ", None, "正文")
    with pytest.raises(ValueError):
        create_entry(root, CATEGORY_PERSONAL, "标题", None, " \n\t ")
    with pytest.raises(ValueError):
        create_entry(root, CATEGORY_DAILY, "标题", None, "正文")
    with pytest.raises(ValueError):
        create_entry(root, "unknown", "标题", None, "正文")


def test_update_entry_checks_mtime_and_writes_atomically(tmp_path: Path) -> None:
    """编辑：携带基准 mtime；不一致冲突（文件不动）；原子写无临时残留。"""
    root = tmp_path / "vault"
    created = create_entry(root, CATEGORY_PERSONAL, "偏好", None, "- 旧内容\n")
    path = root / created.id
    stale_mtime = 1_700_000_000_000_000_000
    os.utime(path, ns=(stale_mtime, stale_mtime))
    before = get_entry(root, created.id)
    assert before.mtime.startswith("2023-11-14T22:13:20")

    updated = update_entry(
        root,
        created.id,
        "---\nname: 新标题\n---\n\n- 新内容\n",
        before.mtime,
    )
    assert updated.title == "新标题"
    assert "- 新内容" in updated.content
    assert updated.id == created.id
    assert updated.mtime != before.mtime
    assert sorted(p.name for p in path.parent.iterdir()) == [path.name]

    current = get_entry(root, created.id)
    with pytest.raises(MemoryEntryConflict):
        update_entry(root, created.id, "覆盖内容", before.mtime)
    assert get_entry(root, created.id).content == current.content


def test_clear_entries_removes_cards_and_day_indexes_keeps_internal(
    tmp_path: Path,
) -> None:
    """清空作用域：删 daily/digest 卡片与天索引，保留内部目录与非 md 文件。"""
    root = tmp_path / "vault"
    _seed_vault(root)
    _write(root / "daily/2026-11-24/other.md", "# 另一天\n")
    _write(root / "daily/2026-11-24.md", "# 天索引二\n")
    _write(root / "metadata/keep.json", "{}\n")
    _write(root / "resource/keep.bin", "bin")
    _write(root / "digest/personal/keep.txt", "非卡片\n")

    dates = clear_entries(root)
    assert list(dates) == ["2026-11-23", "2026-11-24"]
    assert list_entries(root) == []
    assert not (root / "daily/2026-11-23.md").exists()
    assert not (root / "daily/2026-11-24.md").exists()
    assert not (root / "daily/2026-11-24").exists()
    # 内部目录与内部文件保留（供 ReMe 继续使用）
    for internal in ("metadata", "session", "mem_session", "resource"):
        assert (root / internal / "index.md").is_file()
    assert (root / "metadata/keep.json").is_file()
    assert (root / "resource/keep.bin").is_file()
    assert (root / "digest/personal/keep.txt").is_file()
    # 幂等：再清空零变更
    assert clear_entries(root) == ()


def test_delete_entry_returns_date_for_daily_notes(tmp_path: Path) -> None:
    root = tmp_path / "vault"
    daily_id = "daily/2026-11-23/session-a.md"
    _write(root / daily_id, "---\nname: 会话\n---\n\n正文\n")

    outcome = delete_entry(root, daily_id)
    assert isinstance(outcome, DeletedEntry)
    assert outcome.date == "2026-11-23"
    assert not (root / daily_id).exists()

    digest = create_entry(root, CATEGORY_PROCEDURE, "手册", None, "步骤\n")
    assert delete_entry(root, digest.id).date is None
    assert not (root / digest.id).exists()
    with pytest.raises(LookupError):
        delete_entry(root, daily_id)
