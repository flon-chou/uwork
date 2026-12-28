"""内置技能 seeding（§3.12.4）：随内核分发的只读技能资产并入 SkillStore 有效集。

内置技能来自 ``uwork_kernel/assets/skills/<name>/SKILL.md`` 及附属文件，不写安装
记录、不占固定目录、不可启停/卸载；与已安装技能走同一物化与对账路径进入模型可见面
（``origin=builtin``）；不向官方 ``LocalWorkspace`` 传 ``skill_paths``。
"""

from __future__ import annotations

import base64
import hashlib
from dataclasses import dataclass
from pathlib import Path
from typing import Final

BUILTIN_SKILLS_DIR: Final[Path] = (
    Path(__file__).resolve().parent.parent / "assets" / "skills"
)
BUILTIN_ORIGIN: Final[str] = "builtin"


@dataclass(frozen=True)
class BuiltinSkillSource:
    """一份内置技能资产：确定性短 ID、资产名与只读源目录。"""

    capability_id: str
    name: str
    directory: Path
    origin: str = BUILTIN_ORIGIN


def builtin_skill_id(name: str) -> str:
    """内置技能确定性短 ID（`^[a-z2-7]{12}$`，与组件短 ID 同法）。"""
    digest = hashlib.sha256(f"uwork:builtin-skill:{name}".encode()).digest()
    return base64.b32encode(digest).decode("ascii").rstrip("=").lower()[:12]


def builtin_skill_sources(root: Path | None = None) -> list[BuiltinSkillSource]:
    """枚举 bundled 技能资产：含 SKILL.md 的子目录即内置技能；资产缺失返回空表。"""
    base = BUILTIN_SKILLS_DIR if root is None else root
    if not base.is_dir():
        return []
    return [
        BuiltinSkillSource(builtin_skill_id(child.name), child.name, child)
        for child in sorted(base.iterdir())
        if child.is_dir() and (child / "SKILL.md").is_file()
    ]


def builtin_content_digest(directory: Path) -> str:
    """资产内容摘要（相对路径排序＋字节流），与物化条目名同源。"""
    files = sorted(
        (path for path in directory.rglob("*") if path.is_file()),
        key=lambda path: path.relative_to(directory).as_posix(),
    )
    sha = hashlib.sha256()
    for path in files:
        rel = path.relative_to(directory).as_posix().encode("utf-8")
        sha.update(rel + b"\0" + path.read_bytes() + b"\0")
    return sha.hexdigest()
