"""启停与装配（T-b04；US-CLI-37/39；§3.2.1/§3.11.1/§3.18）。

按 P-10 核证结论实现（2026-11-23，报告 §2）：
- 装配输入＝账号启用单源（本地缓存 ``system_preference_cache``，云端真源经
  启停端点刷新）∩ 物理安装 ∩ 组织策略 → **逐能力目录**构造 ``skill_paths``
  （不传设备/账号全根——全根播种会把未启用能力一起复制）；
- 新工作区实例以 ``skill_paths=启用集`` 播种（沙箱后端经官方种子机制；本地
  后端官方种子跳过——播种面由消费方经公开 ``add_skill`` 等价落地）；
- 既有实例增量维护走公开 ``add_skill``/``remove_skill``（P-10 语义修正：
  ``skill_paths`` 不能作为既有实例的停用过滤器）；
- EVIDENCE-11 停用＝副本撤销双阶段：``revoke_skill_copies`` 对每个工作区以
  公开 ``remove_skill`` 逐分区（default＋各 agent）撤销；本地模式覆盖完整，
  沙箱模式种子模板无公开移除面（新实例经新启用集播种收敛——边界如实披露）。

装配前校验：启用清单含未安装项 → ``CAPABILITY_NOT_INSTALLED``（不回退云端
代理执行）。启停端点（§3.18）：写云端单源（GET→改→PUT 全量数组，后写胜出）
＋本地缓存刷新；BV-4 内核层＝策略外启用在写云前拒绝（经控制面核验
/me/organization，不信任调用方自报）。
"""

from __future__ import annotations

import contextlib
import json
import re
import sqlite3
from collections.abc import Callable
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request

CAPABILITY_NOT_INSTALLED = "CAPABILITY_NOT_INSTALLED"      # §4.10 复用
CAPABILITY_POLICY_DENIED = "CAPABILITY_POLICY_DENIED"      # §3.11.1 复用
PREFERENCE_SYNC_FAILED = "PREFERENCE_SYNC_FAILED"          # §3.11.1（T-b04 登记）

PrefGet = Callable[[str], dict[str, object]]
PrefPut = Callable[[str, dict[str, object]], dict[str, object]]
OrgFetch = Callable[[str], dict[str, object] | None]
_FRONTMATTER_NAME_RE = re.compile(r"^name:\s*(\S+)\s*$", re.MULTILINE)


class AssemblyError(Exception):
    """装配域产品错误（code 为登记错误码）。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def skill_name_of(capability_dir: Path) -> str | None:
    """读能力目录 SKILL.md frontmatter 的 agent-facing 名称（remove_skill 键）。"""
    skill_md = capability_dir / "SKILL.md"
    if not skill_md.is_file():
        return None
    match = _FRONTMATTER_NAME_RE.search(skill_md.read_text(encoding="utf-8"))
    return match.group(1) if match else None


def _partitions(workdir: Path) -> list[str]:
    """工作区全部分区（default＝agent_id None；磁盘面 skills/<agent>/）。"""
    skills_dir = workdir / "skills"
    if not skills_dir.is_dir():
        return []
    names: list[str] = []
    for entry in sorted(skills_dir.iterdir()):
        if entry.is_dir() and entry.name not in (".seed",):
            names.append("" if entry.name == "default" else entry.name)
    return names or [""]


def revoke_skill_copies(capability_dir: Path, workdirs: list[Path]) -> list[str]:
    """EVIDENCE-11：经公开 remove_skill 逐分区撤销种子/运行副本。

    返回实际撤销的 (workdir, 分区) 概要；本地模式即全量撤销，沙箱模式种子
    模板无公开移除面（新实例经新启用集播种收敛）。
    """

    async def _revoke_all() -> list[str]:
        from agentscope.workspace import LocalWorkspace

        revoked: list[str] = []
        name = skill_name_of(capability_dir)
        if name is None:
            return revoked
        for workdir in workdirs:
            workspace = LocalWorkspace(workdir=str(workdir))
            for agent_id in _partitions(workdir):
                skills = await workspace.list_skills(agent_id=agent_id or None)
                if any(skill.name == name for skill in skills):
                    await workspace.remove_skill(name, agent_id=agent_id or None)
                    revoked.append(f"{workdir.name}:{agent_id or 'default'}")
        return revoked

    import asyncio

    return asyncio.run(_revoke_all())


class AssemblyInput:
    """装配输入构造（账号启用单源∩物理安装∩组织策略→逐能力目录）。"""

    def __init__(self, data_root: Path, account_dir: Path, *,
                 allowed_capability_ids: set[str] | None = None) -> None:
        self.data_root = data_root
        self.account_dir = account_dir
        self._allowed = allowed_capability_ids  # 组织白名单（§3.11 三层交集）

    def enabled_ids(self) -> list[str]:
        """账号启用单源本地缓存（§3.11.1；云端真源经启停端点刷新）。"""
        with contextlib.closing(sqlite3.connect(
                self.account_dir / "platform.db")) as conn:
            row = conn.execute(
                "SELECT payload_json FROM system_preference_cache WHERE account_id=?",
                (self.account_dir.name,)).fetchone()
        if row is None:
            return []
        try:
            payload = json.loads(str(row[0]))
            capability = payload.get("capability")
        except json.JSONDecodeError:
            return []
        if not isinstance(capability, dict):
            return []
        enabled = capability.get("enabled_capability_ids", [])
        return enabled if isinstance(enabled, list) else []

    def installed_skill_dirs(self) -> dict[str, Path]:
        """物理安装面（设备级＋账号级同 ID 时按安装记录归属，§3.9）。"""
        found: dict[str, Path] = {}
        for base in (self.data_root, self.account_dir):
            skills_root = base / "capabilities" / "skills"
            if not skills_root.is_dir():
                continue
            for entry in sorted(skills_root.iterdir()):
                if entry.is_dir() and (entry / "SKILL.md").is_file():
                    found.setdefault(entry.name, entry)  # 设备级在前（§3.1.1）
        return found

    def build(self) -> list[Path]:
        """交集视图（未启用/未安装/策略外不进 skill_paths；不抛错）。"""
        installed = self.installed_skill_dirs()
        result: list[Path] = []
        for cid in self.enabled_ids():
            directory = installed.get(cid)
            if directory is None:
                continue
            if self._allowed is not None and cid not in self._allowed:
                continue
            result.append(directory)
        return result

    def build_or_raise(self) -> list[Path]:
        """装配前校验（§3.2.1/US-CLI-39）：启用未安装 → CAPABILITY_NOT_INSTALLED。

        不回退云端代理执行——整轮装配拒绝（含其余已装项也不输出）。
        """
        installed = self.installed_skill_dirs()
        missing = [cid for cid in self.enabled_ids()
                   if cid not in installed
                   and (self._allowed is None or cid in self._allowed)]
        if missing:
            raise AssemblyError(
                CAPABILITY_NOT_INSTALLED,
                f"启用清单含未安装能力（不回退云端代理执行）：{','.join(missing)}")
        return self.build()


def _default_pref_get(server_url: str) -> PrefGet:
    def get(token: str) -> dict[str, object]:
        import httpx

        response = httpx.get(f"{server_url}/api/v1/me/capability-preferences",
                             headers={"Authorization": token},
                             trust_env=False, timeout=10)
        if response.status_code != 200:
            raise OSError(f"云端偏好读取失败：{response.status_code}")
        return dict(response.json())

    return get


def _default_pref_put(server_url: str) -> PrefPut:
    def put(token: str, payload: dict[str, object]) -> dict[str, object]:
        import httpx

        response = httpx.put(f"{server_url}/api/v1/me/capability-preferences",
                             headers={"Authorization": token}, json=payload,
                             trust_env=False, timeout=10)
        if response.status_code != 200:
            raise OSError(f"云端偏好写入失败：{response.status_code}")
        return dict(response.json())

    return put


def _default_org_fetch(server_url: str) -> OrgFetch:
    def fetch(token: str) -> dict[str, object] | None:
        import httpx

        response = httpx.get(f"{server_url}/api/v1/me/organization",
                             headers={"Authorization": token},
                             trust_env=False, timeout=10)
        if response.status_code == 404:
            return None
        if response.status_code != 200:
            raise OSError(f"组织策略核验失败：{response.status_code}")
        return dict(response.json())

    return fetch


def build_enable_disable_router(assembly: AssemblyInput, *,
                                pref_get: PrefGet | None = None,
                                pref_put: PrefPut | None = None,
                                org_fetch: OrgFetch | None = None) -> APIRouter:
    """启停端点（§3.18：写云端单源＋本地缓存；装配变化下一轮生效）。"""
    router = APIRouter()

    def _sync(token: str, capability_id: str, enable: bool) -> dict[str, object]:
        try:
            current = pref_get(token) if pref_get else {}
            raw_enabled = current.get("enabled_capability_ids", [])
            enabled = [str(item) for item in raw_enabled] \
                if isinstance(raw_enabled, list) else []
            if enable:
                if org_fetch is not None:  # BV-4 内核层：策略外启用拒绝
                    org = org_fetch(token)
                    organization = (org or {}).get("organization")
                    if isinstance(organization, dict) \
                            and organization.get("status") == "active":
                        allowed = (org or {}).get("allowed_capability_ids")
                        if isinstance(allowed, list) and capability_id not in allowed:
                            raise AssemblyError(
                                CAPABILITY_POLICY_DENIED,
                                f"组织策略外能力启用被拒：{capability_id}")
                if capability_id not in enabled:
                    enabled.append(capability_id)
            elif capability_id in enabled:
                enabled.remove(capability_id)
            result = pref_put(token, {
                "enabled_capability_ids": enabled}) if pref_put else {
                "pref_version": 1, "enabled_capability_ids": enabled}
        except AssemblyError:
            raise
        except (OSError, ValueError) as exc:
            raise AssemblyError(
                PREFERENCE_SYNC_FAILED, f"启停写云端单源失败：{exc}") from exc
        _refresh_cache(assembly.account_dir, result)
        return result

    def _refresh_cache(account_dir: Path,
                        cloud_result: dict[str, object]) -> None:
        """云端保存成功后事务外刷新本地缓存（§3.11.1 契约）。"""
        with contextlib.closing(sqlite3.connect(
                account_dir / "platform.db")) as conn:
            row = conn.execute(
                "SELECT payload_json FROM system_preference_cache"
                " WHERE account_id=?", (account_dir.name,)).fetchone()
            payload = json.loads(str(row[0])) if row else {"model": {}}
            raw_list = cloud_result.get("enabled_capability_ids", [])
            ids = [str(x) for x in raw_list] if isinstance(raw_list, list) else []
            version = cloud_result.get("pref_version", 0)
            payload["capability"] = {
                "pref_version": version,
                "enabled_capability_ids": ids}
            with conn:
                conn.execute(
                    "INSERT OR REPLACE INTO system_preference_cache"
                    " (account_id, payload_json, pref_version, fetched_at)"
                    " VALUES (?, ?, ?, datetime('now'))",
                    (account_dir.name, json.dumps(payload),
                     (version if isinstance(version, int) else 0) + 1000))

    def _handle(capability_id: str, request: Request,
                 enable: bool) -> dict[str, object]:
        token = request.headers.get("x-uwork-cloud-token", "")
        try:
            result = _sync(token, capability_id, enable)
        except AssemblyError as exc:
            status = {CAPABILITY_POLICY_DENIED: 403,
                      PREFERENCE_SYNC_FAILED: 503}.get(exc.code, 422)
            raise HTTPException(
                status_code=status,
                detail={"code": exc.code, "message": exc.message}) from exc
        return {"capability_id": capability_id,
                "enabled": enable,
                "enabled_capability_ids": result.get("enabled_capability_ids", []),
                "pref_version": result.get("pref_version", 0),
                "effective": "next_round"}  # §3.2.1：下一轮生效

    @router.post("/v1/capabilities/{capability_id}/enable")
    async def enable_capability(
        capability_id: str, request: Request) -> dict[str, object]:
        return _handle(capability_id, request, True)

    @router.post("/v1/capabilities/{capability_id}/disable")
    async def disable_capability(
        capability_id: str, request: Request) -> dict[str, object]:
        return _handle(capability_id, request, False)

    return router
