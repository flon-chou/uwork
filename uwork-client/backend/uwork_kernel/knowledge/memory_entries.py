"""记忆条目文件投影与操作（US-CLI-21；§8.7 条目管理）。

- 文件为源真相：四类真实卡片 `digest/{personal,procedure,wiki}/*.md` 与
  `daily/<YYYY-MM-DD>/<slug>.md`；天索引 `daily/<date>.md`、隐藏段与内部
  目录（metadata/session/mem_session/resource）不列入。
- 条目标识为 vault 相对 POSIX 路径（不暴露 `.reme` 与绝对路径）；路径
  白名单校验非法一律 ValueError（API 422）。
- 新建标题清洗、重名去重不覆盖（`source: manual`）；编辑携带基准 mtime
  （ISO 微秒）不一致冲突（API 409）、原子写；删除 daily 笔记返回日期供
  调用方重建天索引。
"""

from __future__ import annotations

import os
import re
import secrets
from dataclasses import dataclass
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

import frontmatter

CATEGORY_PERSONAL = "personal"
CATEGORY_PROCEDURE = "procedure"
CATEGORY_WIKI = "wiki"
CATEGORY_DAILY = "daily"
DIGEST_CATEGORIES = (CATEGORY_PERSONAL, CATEGORY_PROCEDURE, CATEGORY_WIKI)
CATEGORIES = (*DIGEST_CATEGORIES, CATEGORY_DAILY)

_TITLE_MAX_LENGTH = 60
_TITLE_FORBIDDEN = re.compile(r'[/\\:*?"<>|\x00-\x1f\x7f]')
_DATE_DIR = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class MemoryEntryConflict(RuntimeError):
    """条目文件已被更新（基准 mtime 不一致）；API 映射 409。"""


@dataclass(frozen=True, slots=True)
class EntryView:
    """记忆条目列表投影（不含正文与物理路径）。"""

    id: str
    category: str
    title: str
    description: str
    date: str | None
    updated_at: str


@dataclass(frozen=True, slots=True)
class EntryDetail:
    """记忆条目详情（原文含 frontmatter 与版本标识 mtime）。"""

    id: str
    content: str
    mtime: str
    title: str
    description: str
    category: str
    date: str | None
    updated_at: str


@dataclass(frozen=True, slots=True)
class DeletedEntry:
    """删除结果；daily 笔记携带日期供重建天索引。"""

    date: str | None


def _mtime_iso(mtime_ns: int) -> str:
    moment = datetime.fromtimestamp(mtime_ns // 1_000_000_000, UTC).replace(
        microsecond=(mtime_ns // 1_000) % 1_000_000
    )
    return moment.isoformat()


def _same_mtime(base_mtime: str, mtime_ns: int) -> bool:
    try:
        given = datetime.fromisoformat(base_mtime)
    except ValueError:
        return False
    if given.tzinfo is None:
        given = given.replace(tzinfo=UTC)
    return given == datetime.fromisoformat(_mtime_iso(mtime_ns))


def _is_date_dir(name: str) -> bool:
    if not _DATE_DIR.match(name):
        return False
    try:
        date.fromisoformat(name)
    except ValueError:
        return False
    return True


def _entry_parts(entry_id: str) -> tuple[str, ...]:
    """路径白名单校验：四类目录、`.md`、禁绝对/`..`/隐藏段/天索引。"""
    if not entry_id or entry_id.startswith("/") or "\\" in entry_id:
        raise ValueError("记忆条目标识非法")
    parts = entry_id.split("/")
    if any(part in ("", ".", "..") or part.startswith(".") for part in parts):
        raise ValueError("记忆条目标识非法")
    if len(parts) != 3 or not parts[-1].endswith(".md"):
        raise ValueError("记忆条目标识非法")
    if parts[0] == "digest":
        if parts[1] not in DIGEST_CATEGORIES:
            raise ValueError("记忆条目标识非法")
    elif parts[0] == "daily":
        if not _is_date_dir(parts[1]):
            raise ValueError("记忆条目标识非法")
    else:
        raise ValueError("记忆条目标识非法")
    return tuple(parts)


def _target(root: Path, entry_id: str) -> tuple[Path, str, str | None]:
    parts = _entry_parts(entry_id)
    category = parts[1] if parts[0] == "digest" else CATEGORY_DAILY
    day = parts[1] if parts[0] == "daily" else None
    path = root.joinpath(*parts)
    try:
        resolved_root = root.resolve()
        resolved = path.resolve()
    except OSError as exc:
        raise LookupError("记忆条目不存在") from exc
    if not resolved.is_relative_to(resolved_root):
        raise ValueError("记忆条目标识非法")
    return path, category, day


def _parse_text(text: str) -> tuple[dict[str, Any], str]:
    try:
        post = frontmatter.loads(text)
    except Exception:
        return {}, text
    metadata = post.metadata if isinstance(post.metadata, dict) else {}
    content = post.content if isinstance(post.content, str) else text
    return dict(metadata), content


def _heading_title(body: str) -> str | None:
    for line in body.splitlines():
        stripped = line.strip()
        if stripped.startswith("# "):
            heading = stripped[2:].strip()
            if heading:
                return heading
    return None


def _derive_meta(
    metadata: dict[str, Any], body: str, stem: str
) -> tuple[str, str]:
    raw_name = metadata.get("name")
    if isinstance(raw_name, str) and raw_name.strip():
        title = raw_name.strip()
    else:
        title = _heading_title(body) or stem
    raw_desc = metadata.get("description")
    description = raw_desc.strip() if isinstance(raw_desc, str) else ""
    return title, description


def _load_file(
    path: Path, entry_id: str, category: str, day: str | None
) -> tuple[int, EntryView, str]:
    text = path.read_text(encoding="utf-8")
    mtime_ns = path.stat().st_mtime_ns
    metadata, body = _parse_text(text)
    title, description = _derive_meta(metadata, body, path.stem)
    updated_at = _mtime_iso(mtime_ns)
    view = EntryView(
        id=entry_id,
        category=category,
        title=title,
        description=description,
        date=day,
        updated_at=updated_at,
    )
    return mtime_ns, view, text


def _iter_markdown(directory: Path, root: Path) -> list[Path]:
    if not directory.is_dir():
        return []
    resolved_root = root.resolve()
    entries: list[Path] = []
    for path in directory.iterdir():
        if not path.is_file() or not path.name.endswith(".md") or path.name.startswith("."):
            continue
        try:
            if not path.resolve().is_relative_to(resolved_root):
                continue
        except OSError:
            continue
        entries.append(path)
    return entries


def list_entries(root: Path) -> list[EntryView]:
    """列出四类真实卡片元数据（按 updated_at 倒序，不含正文）。"""
    found: list[tuple[int, EntryView]] = []
    for category in DIGEST_CATEGORIES:
        bucket = root / "digest" / category
        for path in _iter_markdown(bucket, root):
            entry_id = f"digest/{category}/{path.name}"
            try:
                mtime_ns, view, _ = _load_file(path, entry_id, category, None)
            except (OSError, UnicodeDecodeError):
                continue
            found.append((mtime_ns, view))
    daily_root = root / "daily"
    if daily_root.is_dir():
        for day_dir in daily_root.iterdir():
            if not day_dir.is_dir() or not _is_date_dir(day_dir.name):
                continue
            for path in _iter_markdown(day_dir, root):
                entry_id = f"daily/{day_dir.name}/{path.name}"
                try:
                    mtime_ns, view, _ = _load_file(
                        path, entry_id, CATEGORY_DAILY, day_dir.name
                    )
                except (OSError, UnicodeDecodeError):
                    continue
                found.append((mtime_ns, view))
    found.sort(key=lambda item: (-item[0], item[1].id))
    return [view for _, view in found]


def get_entry(root: Path, entry_id: str) -> EntryDetail:
    """读取条目原文（含 frontmatter）与版本标识 mtime。"""
    path, category, day = _target(root, entry_id)
    if not path.is_file():
        raise LookupError("记忆条目不存在")
    try:
        _, view, text = _load_file(path, entry_id, category, day)
    except (OSError, UnicodeDecodeError) as exc:
        raise LookupError("记忆条目不存在") from exc
    return EntryDetail(
        id=entry_id,
        content=text,
        mtime=view.updated_at,
        title=view.title,
        description=view.description,
        category=view.category,
        date=view.date,
        updated_at=view.updated_at,
    )


def _clean_title(raw: str) -> str:
    cleaned = _TITLE_FORBIDDEN.sub("", raw or "").strip().strip(".").strip()
    cleaned = cleaned[:_TITLE_MAX_LENGTH].strip().strip(".").strip()
    if not cleaned:
        raise ValueError("记忆标题不能为空")
    return cleaned


def create_entry(
    root: Path,
    category: str,
    title: str,
    description: str | None,
    content: str,
) -> EntryView:
    """新建 digest 条目：清洗标题、重名去重不覆盖、写 manual frontmatter。"""
    if category not in DIGEST_CATEGORIES:
        raise ValueError("记忆分类非法")
    if not content or not content.strip():
        raise ValueError("记忆正文不能为空")
    name = _clean_title(title)
    desc = description.strip() if isinstance(description, str) and description.strip() else name
    post = frontmatter.Post(content, name=name, description=desc, source="manual")
    rendered = str(frontmatter.dumps(post))
    bucket = root / "digest" / category
    bucket.mkdir(parents=True, exist_ok=True)
    for index in range(1, 1000):
        stem = name if index == 1 else f"{name}-{index}"
        path = bucket / f"{stem}.md"
        try:
            with path.open("x", encoding="utf-8", newline="\n") as handle:
                handle.write(rendered)
        except FileExistsError:
            continue
        entry_id = f"digest/{category}/{path.name}"
        _, view, _ = _load_file(path, entry_id, category, None)
        return view
    raise ValueError("记忆标题重名过多，请更换标题")


def _atomic_write(path: Path, content: str) -> None:
    tmp = path.with_name(f".{path.name}.{secrets.token_hex(4)}.tmp")
    try:
        with tmp.open("w", encoding="utf-8", newline="\n") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def update_entry(
    root: Path, entry_id: str, content: str, base_mtime: str
) -> EntryDetail:
    """保存条目原文：基准 mtime 不一致冲突；原子写。"""
    path, _, _ = _target(root, entry_id)
    if not path.is_file():
        raise LookupError("记忆条目不存在")
    try:
        mtime_ns = path.stat().st_mtime_ns
    except FileNotFoundError as exc:
        raise LookupError("记忆条目不存在") from exc
    if not _same_mtime(base_mtime, mtime_ns):
        raise MemoryEntryConflict("该记忆已被更新，请重新加载")
    _atomic_write(path, content)
    return get_entry(root, entry_id)


def clear_entries(root: Path) -> tuple[str, ...]:
    """清空记忆作用域卡片与派生天索引，保留内部目录（metadata 等）与非卡片文件。

    返回受影响日期（升序），供调用方按需调用官方 ``daily_reindex``。
    """
    for category in DIGEST_CATEGORIES:
        for path in _iter_markdown(root / "digest" / category, root):
            path.unlink(missing_ok=True)
    dates: set[str] = set()
    daily_root = root / "daily"
    if daily_root.is_dir():
        for day_dir in daily_root.iterdir():
            if not day_dir.is_dir() or not _is_date_dir(day_dir.name):
                continue
            cards = _iter_markdown(day_dir, root)
            for path in cards:
                path.unlink(missing_ok=True)
            if cards:
                dates.add(day_dir.name)
            try:
                day_dir.rmdir()  # 空日期目录清理；仍含非卡片文件则保留
            except OSError:
                pass
        for path in daily_root.iterdir():
            if not path.is_file() or not path.name.endswith(".md"):
                continue
            day = path.name[:-3]
            if _is_date_dir(day):
                dates.add(day)
                path.unlink(missing_ok=True)
    return tuple(sorted(dates))


def delete_entry(root: Path, entry_id: str) -> DeletedEntry:
    """删除条目文件；daily 笔记返回日期供重建天索引。"""
    path, _, day = _target(root, entry_id)
    if not path.is_file():
        raise LookupError("记忆条目不存在")
    try:
        path.unlink()
    except FileNotFoundError as exc:
        raise LookupError("记忆条目不存在") from exc
    return DeletedEntry(date=day)
