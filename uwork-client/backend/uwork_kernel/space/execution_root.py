"""会话执行根工作区（§8.3 产物 cwd＝execution_root；能力分区根解耦）。

官方 ``LocalWorkspace`` 把 ``data/``、``skills/``、``sessions/``、``.mcp`` 派生
自 workdir。本模块子类把 workdir 定为会话执行根（用户空间文件夹或默认
``accounts/<id>/spaces/<space_id>``），把上述内部状态根重定向到账号内部
``agents/<agent_id>/``——能力分区（skills/.seed、skills/{agent_id}、mcps）
不随产物迁入用户工作空间（避免污染），工具执行与产物仍落执行根。

管理器复用官方公开扩展点：``get_workspace`` 返回以执行根为 workdir 的
工作区实例；隔离粒度 PER_SESSION（不同会话不共享可被覆盖执行根的工作区）。
"""

from __future__ import annotations

import asyncio
import logging
import os
import shutil
import sys
import time
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any, Final, Protocol

from agentscope.app.workspace_manager import (
    IsolationPolicy,
    LocalWorkspaceManager,
)
from agentscope.skill import Skill
from agentscope.workspace import LocalWorkspace

from uwork_kernel.platform.assembly_timing import mark_assembly

# 官方默认模板假设 workdir＝状态根，本产品重定向后破产；执行根事实与行为边界
# 的唯一 owner＝本常量（经官方 instructions 缝注入，{workdir} 由官方格式化）。
SPACE_WORKSPACE_INSTRUCTIONS: Final[str] = (
    """<workspace>你的产物工作目录为 {workdir}（本地文件系统）。
任务产物与用户文件存放于此；在此目录内工作。
平台内部数据（技能、连接器、会话状态等）由平台管理，不在本目录内，不得在本目录自建对应目录。
能力的安装与创建是用户的产品动作（能力页）；你只产出产物，用户想安装时引导至能力页导入入口。
根外写入与破坏性操作先说明并取得确认；不删除非本会话创建的文件。</workspace>"""
)


LOGGER = logging.getLogger("uwork_kernel.space.execution_root")


class SkillSource(Protocol):
    """自持技能目录的消费面（§3.2.1）：工作区只认这一接口，不认官方分区。"""

    async def list_skills(self, *, space_id: str | None = None) -> list[Skill]: ...


class SpaceScopedSkillSource:
    """按工作区实例所属空间作用域取有效技能（组织空间门随装配生效）。"""

    def __init__(self, source: SkillSource, space_id: str | None) -> None:
        self._source = source
        self._space_id = space_id

    async def list_skills(self, *, space_id: str | None = None) -> list[Skill]:
        effective = space_id if space_id is not None else self._space_id
        if effective is None:
            return await self._source.list_skills()
        return await self._source.list_skills(space_id=effective)


def purge_official_skill_partitions(basedir: str | Path) -> None:
    """清理官方工作区的技能分区与种子（§3.2.1：机制已退役，残留不再被读取）。"""
    agents = Path(basedir) / "agents"
    if not agents.is_dir():
        return
    for agent in agents.iterdir():
        skills = agent / "skills"
        if not skills.is_dir():
            continue
        try:
            shutil.rmtree(skills)
        except OSError as exc:
            LOGGER.warning("官方技能分区清理失败（残留不进可见面）：%s（%s）", agent.name, exc)


def purge_legacy_mcp_files(basedir: str | Path) -> None:
    """清理旧版官方 `.mcp` 声明文件（§8.17.8：持久化已关闭，旧文件不再读取）。

    历史版本可能写入过启动器参数（短 TTL 票据/令牌）或旧 env；启动即清除，
    避免遗留敏感参数长期滞留磁盘。
    """
    agents = Path(basedir) / "agents"
    if not agents.is_dir():
        return
    for agent in agents.iterdir():
        legacy = agent / ".mcp"
        if not legacy.exists() and not legacy.is_symlink():
            continue
        try:
            legacy.unlink()
        except OSError as exc:
            LOGGER.warning("旧 .mcp 声明清理失败（不再读取）：%s（%s）", agent.name, exc)


class SpaceExecutionWorkspace(LocalWorkspace):
    """workdir＝执行根；内部状态根（data/skills/sessions）留账号内部根；`.mcp` 不持久化。"""

    def __init__(self, *, workdir: str, state_root: str,
                 skills: SkillSource | None = None, data_root: str | None = None,
                 **kwargs: Any) -> None:
        self.state_root = os.path.abspath(state_root)
        self._skill_source = skills
        self._data_root = data_root
        self._sandbox_disclosed = False
        kwargs.setdefault("instructions", SPACE_WORKSPACE_INSTRUCTIONS)
        super().__init__(workdir=workdir, **kwargs)

    @property
    def is_persistent(self) -> bool:
        """连接器声明真源＝启用目录＋启停状态表；会话激活重建，`.mcp` 不落盘。

        官方 ``is_persistent`` 只门控 ``_save_mcp_file``/``_restore_mcp_specs``（2.0.12）。
        关闭后避免多会话 workspace 实例共享 ``agents/<agent_id>/.mcp``、实例级锁下
        互相覆盖丢声明；旧文件不再读取。
        """
        return False

    async def list_skills(self, *, agent_id: str | None = None) -> list[Skill]:
        """技能只来自自持技能目录（§3.2.1）；官方种子与分区不再参与可见性。"""
        if self._skill_source is None:
            return []
        return await self._skill_source.list_skills()

    def _shell_backend(self) -> Any:
        """模型 Bash/PowerShell 后端：沙箱可用走 seatbelt，不可用裸机披露（不拦死）。"""
        from uwork_kernel.sandbox.backend import SandboxedBackend
        from uwork_kernel.sandbox.config import SandboxConfig, detect_capability

        capability = detect_capability()
        if capability.supported:
            config = SandboxConfig.for_execution_root(
                self.workdir, data_root=self._data_root, mode=capability.mode)
            return SandboxedBackend(config, capability=capability)
        if not self._sandbox_disclosed:
            self._sandbox_disclosed = True
            LOGGER.warning(
                "bash_sandbox.unavailable platform=%s reason=%s fallback=bare",
                sys.platform, capability.reason or "unsupported_platform",
            )
        return self.get_backend()

    async def list_tools(self) -> list[Any]:
        """覆盖官方工具面：Bash/PowerShell 走沙箱后端，文件工具保持官方后端。"""
        from agentscope.tool import Bash, Edit, Glob, Grep, PowerShell, Read, Write

        backend = self.get_backend()
        shell_backend = self._shell_backend()
        glob_kwargs: dict[str, Any] = {"backend": backend}
        if self._glob_helper_path is not None:
            glob_kwargs["glob_helper_path"] = self._glob_helper_path
        if os.name == "nt":
            shell: Any = PowerShell(cwd=self.workdir, backend=shell_backend)
        else:
            shell = Bash(cwd=self.workdir, backend=shell_backend)
        return [
            shell,
            Edit(backend=backend),
            Glob(**glob_kwargs),
            Grep(backend=backend),
            Read(backend=backend),
            Write(backend=backend),
        ]

    def _state_path(self, derived: str) -> str:
        """把基类按 workdir 派生的路径映射到同一相对名下的状态根。"""
        return os.path.join(self.state_root, os.path.relpath(derived, self.workdir))

    @property
    def _data_dir(self) -> str:
        return self._state_path(super()._data_dir)

    @property
    def _skills_dir(self) -> str:
        return self._state_path(super()._skills_dir)

    @property
    def _sessions_dir(self) -> str:
        return self._state_path(super()._sessions_dir)

    @property
    def _mcp_file(self) -> str:
        return self._state_path(super()._mcp_file)

    async def reset(self) -> None:
        """工厂重置只清账号内部状态根；用户执行根内的文件不动。"""
        backend = self.get_backend()
        async with self._mcp_lock:
            await self._close_all_mcp_instances()
            self._mcp_specs.clear()
            await backend.delete_path(self._mcp_file)
        async with self._skill_lock:
            self._equipped_partitions.clear()
            await backend.delete_path(self._skills_dir)
        for path in (self._sessions_dir, self._data_dir):
            await backend.delete_path(path)


class ExecutionWorkspaceManager(LocalWorkspaceManager):
    """按官方工作区实例的执行根装配工作区（workdir＝execution_root）。

    ``resolve_execution_root(workspace_id)`` 由空间域提供（已冻结快照）；产品实例
    无绑定抛 ``SPACE_SESSION_UNBOUND``（fail-closed，无归属不运行），非产品实例
    返回 ``None`` 交官方默认工作区 ``agents/{agent_id}``。空 session_id 为能力
    管理面（技能/MCP 非执行用途）——workdir 落内部根。
    """

    def __init__(
        self,
        basedir: str,
        *,
        resolve_execution_root: Callable[[str], str | None],
        skills: SkillSource | None = None,
        run_active: Callable[[str], Awaitable[bool]] | None = None,
        space_id_of: Callable[[str], str | None] | None = None,
        data_root: str | None = None,
        **kwargs: Any,
    ) -> None:
        kwargs.setdefault("isolation", IsolationPolicy.PER_SESSION)
        super().__init__(basedir, **kwargs)
        self._resolve_execution_root = resolve_execution_root
        self._skills = skills
        self._run_active = run_active
        self._space_id_of = space_id_of
        self._data_root = data_root

    def _workdir_for(self, agent_id: str, session_id: str, workspace_id: str | None) -> str:
        default_root = os.path.join(self._basedir, "agents", agent_id)
        if session_id == "" or workspace_id is None:
            return default_root
        root = self._resolve_execution_root(workspace_id)
        return default_root if root is None else root

    def _cache_key(self, workspace_id: str, workdir: str) -> str:
        # 官方 workspace_id 在旧数据里按 agent 共享；复合键防止不同执行根共用实例
        return f"{workspace_id}|{workdir}"

    async def get_workspace(
        self,
        user_id: str,
        agent_id: str,
        session_id: str,
        workspace_id: str | None = None,
    ) -> LocalWorkspace:
        if not workspace_id:
            workspace_id = (
                f"agent:{agent_id}"
                if session_id == ""
                else await self.assign_workspace_id(
                    user_id=user_id, agent_id=agent_id, session_id=session_id
                )
            )
        workdir = self._workdir_for(agent_id, session_id, workspace_id)
        if session_id and self._run_active is not None:
            try:
                if await self._run_active(session_id):
                    mark_assembly("workspace", session_id)
            except Exception:
                pass
        key = self._cache_key(workspace_id, workdir)

        async with self._lock:
            now = time.monotonic()
            expired = self._pop_expired(now)
            cached = self._cache.get(key)
            if cached is not None:
                ws, _ = cached
                self._cache[key] = (ws, now)
                hit: LocalWorkspace | None = ws
            else:
                hit = None
        if expired:
            await asyncio.gather(
                *(self._safe_close(ws) for ws in expired), return_exceptions=True
            )
        if hit is not None:
            return hit

        async with self._lock:
            cached = self._cache.get(key)
            if cached is not None:
                ws, _ = cached
                self._cache[key] = (ws, time.monotonic())
                return ws
            skills: SkillSource | None = self._skills
            if (skills is not None and self._space_id_of is not None
                    and session_id != ""):
                skills = SpaceScopedSkillSource(skills, self._space_id_of(workspace_id))
            workspace = SpaceExecutionWorkspace(
                workspace_id=workspace_id,
                workdir=workdir,
                state_root=os.path.join(self._basedir, "agents", agent_id),
                default_mcps=self._default_mcps,
                skills=skills,  # 不传 skill_paths：官方播种关闭（§3.2.1）
                data_root=self._data_root,
            )
            await workspace.initialize()
            self._cache[key] = (workspace, time.monotonic())
            return workspace

    async def close(self, workspace_id: str) -> None:
        """按官方 workspace_id 关闭其全部执行根实例（复合键前缀匹配）。"""
        prefix = f"{workspace_id}|"
        async with self._lock:
            keys = [key for key in self._cache if key == workspace_id or key.startswith(prefix)]
            entries = [self._cache.pop(key) for key in keys]
        if not entries:
            return
        await asyncio.gather(
            *(self._safe_close(ws) for ws, _ in entries), return_exceptions=True
        )