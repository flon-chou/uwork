"""自持技能目录（§3.2.1）：有效集的只读物化，按内容寻址，不设清单。

模型可见技能只由有效集决定：安装记录已安装 ∩ 实体可用 ∩ 本机启停 ∩ 组织策略
（经 ``ReferenceDirectory`` 单点解析，候选项与显式引用共用同一结果）∪ 内置技能
（§3.12.4，随内核分发的只读资产，不写安装记录）。磁盘上的任何残留都不参与判定——
条目名＝能力 ID＋制品/资产内容摘要前 12 位，内容一变路径即变，旧条目在同一次对账中删除。
"""

from __future__ import annotations

import asyncio
import dataclasses
import logging
import os
import shutil
import uuid
from pathlib import Path
from typing import Any

from agentscope.skill import LocalSkillLoader, Skill

from uwork_kernel.capability.builtin_skills import (
    builtin_content_digest,
    builtin_skill_sources,
)
from uwork_kernel.capability.references import ReferenceDirectory

LOGGER = logging.getLogger("uwork_kernel.capability.skill_store")
# 安装清单与版本留档不属于技能内容，不进物化条目
_EXCLUDED_NAMES = ("uwork-install.json", "capability.json", ".uwork-versions")
_DIGEST_PREFIX = 12


@dataclasses.dataclass(frozen=True)
class SkillEntry:
    """一个有效技能：能力身份、模型可见运行名、物化路径与官方 ``Skill`` 实例。"""

    capability_id: str
    runtime_name: str
    path: Path
    skill: Skill
    origin: str = "installed"


@dataclasses.dataclass(frozen=True)
class _MaterialSource:
    """待物化技能源：实体目录、内容摘要与来源标记。"""

    directory: Path
    digest: str
    origin: str


class SkillStore:
    """账号级技能目录（§1.3 ``accounts/<key>/skills/``），可整目录删除后重建。"""

    def __init__(
        self, root: Path, directory: ReferenceDirectory,
        *, builtin_root: Path | None = None,
    ) -> None:
        self.root = root
        self._directory = directory
        self._builtin_root = builtin_root
        self._lock = asyncio.Lock()

    async def entries(self, *, space_id: str | None = None) -> list[SkillEntry]:
        """本轮有效集（幂等对账后）。组织策略读取失败按装配失败处理（fail-closed）。"""
        installed = self._directory.assembly.installed_dirs("skill")
        org_space = self._directory.assembly.org_space_owner(space_id)
        policy: dict[str, Any] = {}
        if installed or org_space is not None:
            policy = await self._directory.load_policy()
        refs = self._directory.resolve(policy, space_id=space_id) if installed else {}
        wanted: dict[str, _MaterialSource] = {
            cid: _MaterialSource(
                ref.directory, ref.archive_sha256,
                str(ref.view.get("origin") or "installed"),
            )
            for cid, ref in refs.items()
            if ref.kind == "skill" and ref.view["selectable"]
        }
        # 内置技能并入有效集（§3.12.4）：组织空间由引用目录按组织批准置灰过滤
        for source in self._directory.builtin_skills(
            policy, space_id=space_id,
            sources=builtin_skill_sources(self._builtin_root),
        ):
            wanted.setdefault(source.capability_id, _MaterialSource(
                source.directory, builtin_content_digest(source.directory), source.origin))
        async with self._lock:
            paths = await asyncio.to_thread(self._reconcile, wanted)
            loaded: list[list[Skill]] = list(await asyncio.gather(
                *(LocalSkillLoader(str(path)).list_skills() for path in paths.values())))
            skills: dict[str, Skill] = {}
            for cid, found in zip(paths, loaded, strict=True):
                if len(found) == 1:
                    skills[cid] = found[0]
                    continue
                # 条目损坏：本轮跳过并删除，下一轮从安装实体重建
                LOGGER.warning("技能正文不可读，删除条目待下轮重建：%s", cid)
                await asyncio.to_thread(self._remove, paths[cid])
        names = {cid: self._runtime_name(cid, skill, skills) for cid, skill in skills.items()}
        return [
            SkillEntry(cid, names[cid], paths[cid],
                       dataclasses.replace(skill, name=names[cid]),
                       origin=wanted[cid].origin)
            for cid, skill in sorted(skills.items())
        ]

    async def list_skills(self, *, space_id: str | None = None) -> list[Skill]:
        """工作区 ``list_skills`` 的产品实现面（官方装配与官方路由共用同一入口）。"""
        return [entry.skill for entry in await self.entries(space_id=space_id)]

    @staticmethod
    def _runtime_name(cid: str, skill: Skill, skills: dict[str, Skill]) -> str:
        """唯一运行名（§3.19.3）：保留原名；原名在有效集内冲突或占用回退名时改用能力 ID。"""
        reserved = {f"cap_{other}" for other in skills}
        duplicated = sum(1 for other in skills.values() if other.name == skill.name) > 1
        return f"cap_{cid}" if duplicated or skill.name in reserved else skill.name

    def _reconcile(self, wanted: dict[str, _MaterialSource]) -> dict[str, Path]:
        """补缺失条目、删非有效条目；删除失败只留垃圾并记日志，不影响可见性。"""
        self.root.mkdir(parents=True, exist_ok=True)
        names = {self._entry_name(cid, src.digest): cid for cid, src in wanted.items()}
        for child in self.root.iterdir():
            if child.name not in names:
                self._remove(child)
        paths: dict[str, Path] = {}
        for name, cid in names.items():
            target = self.root / name
            if not target.is_dir():
                try:
                    self._materialize(wanted[cid].directory, target)
                except OSError as exc:
                    LOGGER.warning("技能物化失败，本轮跳过：%s（%s）", cid, exc)
                    continue
            paths[cid] = target
        return paths

    @staticmethod
    def _entry_name(cid: str, digest: str) -> str:
        return f"{cid}-{digest[:_DIGEST_PREFIX]}"

    def _materialize(self, source: Path, target: Path) -> None:
        staging = self.root / f".staging-{uuid.uuid4().hex}"
        try:
            shutil.copytree(source, staging, ignore=shutil.ignore_patterns(*_EXCLUDED_NAMES))
            os.rename(staging, target)
        except OSError:
            self._remove(staging)
            raise

    def _remove(self, path: Path) -> None:
        try:
            if path.is_dir():
                shutil.rmtree(path)
            else:
                path.unlink(missing_ok=True)
        except OSError as exc:
            LOGGER.warning("技能目录条目清理失败（该条目不进可见面）：%s（%s）", path.name, exc)
