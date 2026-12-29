"""Windows AppContainer 沙箱后端（§3.20.8；模型 Bash/PowerShell）。

AppContainer SID（S-1-15-2-*）默认拒绝一切未显式授 ACE 的文件访问：
- 执行根读写 ACE；系统运行路径与已登记 CLI 基础设施只读 ACE；
- 敏感路径显式 deny ACE（对已授执行根内匹配项再拒，其余默认拒）；
- 网络放行授 internetClient/internetClientServer/privateNetworkClientServer capability SID；
- 进程经 PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES 创建并挂 kill-on-close Job Object；
- 探针不可用（旧 Windows/缺 API）回落裸机并披露，不用 WRITE_RESTRICTED 冒充沙箱。

Windows AppContainer 已实现、真机验证待 Windows 环境（开发机 macOS 仅 mocked 单测）。
"""

from __future__ import annotations

import asyncio
import fnmatch
import hashlib
import json
import logging
import os
import sys
from dataclasses import dataclass
from typing import Any

from uwork_kernel.sandbox.base import (
    MAX_PROCESS_OUTPUT_BYTES,
    OUTPUT_LIMIT_SENTINEL,
    SandboxResult,
)
from uwork_kernel.sandbox.config import (
    SandboxCapability,
    SandboxConfig,
    SandboxMode,
    SandboxUnavailableError,
    build_child_env,
)
from uwork_kernel.sandbox.windows_api import Win32Api
from uwork_kernel.sandbox.windows_ctypes import (
    ACL_DENY_ALL,
    ACL_FULL_ACCESS,
    ACL_READ,
    ACL_READ_EXECUTE,
    DENY_ACCESS,
    INFINITE,
    SET_ACCESS,
    ChildProcess,
)

_LOGGER = logging.getLogger("uwork_kernel.sandbox.windows")
_WINDOWS_MIN_BUILD = 10240
_CAPABILITY_SIDS: dict[str, str] = {
    "internetClient": "S-1-15-3-1",
    "internetClientServer": "S-1-15-3-2",
    "privateNetworkClientServer": "S-1-15-3-3",
}
_SENSITIVE_RELATIVE: tuple[str, ...] = (
    ".ssh", ".aws", ".gnupg", ".config/gcloud", "Library/Keychains",
    ".git-credentials", ".npmrc", ".netrc",
)
_PROFILE_CACHE: dict[str, str] = {}
_ACL_CACHE: set[str] = set()


def reset_windows_sandbox_cache() -> None:
    """测试隔离：清空进程内 profile/ACL 应用缓存。"""
    _PROFILE_CACHE.clear()
    _ACL_CACHE.clear()


def windows_build_number() -> int:
    """Windows 构建号（非 win32 返回 0；探针判断 Win10 1507+ build 10240）。"""
    version_fn = getattr(sys, "getwindowsversion", None)
    if not callable(version_fn):
        return 0
    try:
        return int(version_fn().build)
    except Exception:
        return 0


def probe_windows_appcontainer(api: Win32Api | None = None) -> SandboxCapability:
    """Windows AppContainer 探针：build≥10240 且关键 API 存在才支持。"""
    if sys.platform != "win32":
        return SandboxCapability(False, SandboxMode.UNAVAILABLE, "unsupported_platform")
    if windows_build_number() < _WINDOWS_MIN_BUILD:
        return SandboxCapability(False, SandboxMode.WINDOWS, "windows_build_too_old")
    try:
        api_obj = api if api is not None else Win32Api()
        if not api_obj.has_required_apis():
            return SandboxCapability(False, SandboxMode.WINDOWS,
                                     "appcontainer_api_unavailable")
    except OSError:
        return SandboxCapability(False, SandboxMode.WINDOWS,
                                 "appcontainer_api_unavailable")
    return SandboxCapability(True, SandboxMode.WINDOWS, "")


def network_capability_sids(config: SandboxConfig) -> tuple[str, ...]:
    """网络放行时的 AppContainer capability SID（S-1-15-3-*，对齐 QwenPaw）。"""
    if not config.network_allow:
        return ()
    return tuple(_CAPABILITY_SIDS.values())


def system_read_roots() -> tuple[str, ...]:
    """系统运行只读目录（Windows 安装根与 Program Files；不授予用户目录）。"""
    roots: list[str] = []
    for key in ("SystemRoot", "ProgramFiles", "ProgramFiles(x86)"):
        value = os.environ.get(key)
        if value:
            normalized = os.path.normpath(os.path.abspath(value))
            if normalized not in roots:
                roots.append(normalized)
    return tuple(roots)


def _norm_key(path: str) -> str:
    return os.path.normcase(os.path.normpath(os.path.abspath(path)))


def container_name_for(config: SandboxConfig) -> str:
    """按沙箱配置派生确定性 AppContainer profile 名（SID 随之稳定隔离）。"""
    material = {
        "execution_root": _norm_key(config.execution_root),
        "mounts": sorted(
            (_norm_key(m.path), bool(m.writable)) for m in config.mounts),
        "cli_subpaths": sorted(_norm_key(p) for p in config.cli_allow.read_subpaths),
        "cli_literals": sorted(_norm_key(p) for p in config.cli_allow.read_literals),
        "cli_override": sorted(_norm_key(p) for p in config.cli_allow.override_literals),
        "network_allow": bool(config.network_allow),
        "system_roots": sorted(_norm_key(p) for p in system_read_roots()),
    }
    digest = hashlib.sha256(
        json.dumps(material, sort_keys=True).encode("utf-8")).hexdigest()[:16]
    return f"uwork_sb_{digest}"


@dataclass(frozen=True)
class AclSpec:
    """单条 Windows 文件系统 ACE 计划（grant 或 deny）。"""

    path: str
    mask: int
    deny: bool
    inherit: bool = True


def _sensitive_deny_paths(config: SandboxConfig) -> tuple[str, ...]:
    homes = {_norm_key(os.path.expanduser("~")), _norm_key(config.execution_root)}
    candidates: dict[str, str] = {}
    for base in homes:
        for rel in _SENSITIVE_RELATIVE:
            path = os.path.join(base, *rel.split("/"))
            if os.path.exists(path):
                candidates[_norm_key(path)] = path
    patterns = (*config.sensitive_deny_patterns, *config.data_deny_patterns)
    excluded = {_norm_key(p) for p in config.cli_allow.override_literals}
    root = config.execution_root
    if os.path.isdir(root) and patterns:
        for current, dirs, files in os.walk(root):
            for name in [*dirs, *files]:
                full = os.path.join(current, name)
                normalized = _norm_key(full)
                if normalized in excluded:
                    continue
                slash = full.replace("\\", "/")
                if any(fnmatch.fnmatch(slash, pattern)
                       or fnmatch.fnmatch(full, pattern) for pattern in patterns):
                    candidates[normalized] = full
                    if name in dirs:
                        dirs.remove(name)
    return tuple(candidates.values())


def windows_acl_specs(config: SandboxConfig) -> tuple[AclSpec, ...]:
    """计算 AppContainer 文件系统 ACE 计划：先授权项、后敏感 deny 项。"""
    grants: dict[str, tuple[str, int]] = {}

    def add_grant(path: str, mask: int) -> None:
        key = _norm_key(path)
        if key in grants:
            old_path, old_mask = grants[key]
            grants[key] = (old_path, old_mask | mask)
        else:
            grants[key] = (path, mask)

    root_key = _norm_key(config.execution_root)
    add_grant(config.execution_root, ACL_FULL_ACCESS)
    for mount in config.mounts:
        if _norm_key(mount.path) == root_key:
            continue
        add_grant(mount.path, ACL_FULL_ACCESS if mount.writable else ACL_READ_EXECUTE)
    for path in config.cli_allow.read_subpaths:
        add_grant(path, ACL_READ_EXECUTE)
    for path in config.cli_allow.read_literals:
        add_grant(path, ACL_READ_EXECUTE)
    for path in config.cli_allow.override_literals:
        add_grant(path, ACL_READ)
    for path in system_read_roots():
        add_grant(path, ACL_READ_EXECUTE)
    specs = [AclSpec(path=path, mask=mask, deny=False)
             for path, mask in grants.values()]
    for path in _sensitive_deny_paths(config):
        specs.append(AclSpec(path=path, mask=ACL_DENY_ALL, deny=True))
    return tuple(specs)


def _ensure_profile(api: Win32Api, name: str) -> str:
    cached = _PROFILE_CACHE.get(name)
    if cached:
        return cached
    sid = api.create_appcontainer_profile(
        name, "UWork Sandbox", "UWork model shell execution sandbox")
    _PROFILE_CACHE[name] = sid
    return sid


def _ensure_acl(api: Win32Api, config: SandboxConfig, container: str, sid: str) -> None:
    cache_key = f"{container}:{sid}"
    if cache_key in _ACL_CACHE:
        return
    psid = api.string_to_sid(sid)
    all_ok = True
    try:
        for spec in windows_acl_specs(config):
            if not os.path.exists(spec.path):
                continue
            mode = DENY_ACCESS if spec.deny else SET_ACCESS
            ok = api.set_path_ace(
                spec.path, psid, spec.mask, mode, inherit=spec.inherit)
            if not ok:
                all_ok = False
                _LOGGER.warning(
                    "windows_sandbox.acl_failed deny=%s mask=%s",
                    spec.deny, spec.mask)
    finally:
        api.free_sid(psid)
    if all_ok:
        _ACL_CACHE.add(cache_key)


async def _wait_child(
    api: Win32Api, child: ChildProcess, timeout: float | None
) -> SandboxResult:
    """异步等待进程并并发读取 stdout/stderr；超时/输出超限即终止 Job。"""
    timeout_ms = INFINITE if timeout is None else max(0, int(timeout * 1000))
    out_task = asyncio.create_task(asyncio.to_thread(
        api.read_pipe, child.stdout_handle, MAX_PROCESS_OUTPUT_BYTES))
    err_task = asyncio.create_task(asyncio.to_thread(
        api.read_pipe, child.stderr_handle, MAX_PROCESS_OUTPUT_BYTES))
    wait_task = asyncio.create_task(asyncio.to_thread(
        api.wait_process, child.process_handle, timeout_ms))
    pending: set[asyncio.Task[Any]] = {out_task, err_task, wait_task}
    outputs: dict[str, bytes] = {}
    timed_out = False
    limited = False
    terminated = False

    def absorb(task: asyncio.Task[Any]) -> None:
        nonlocal timed_out, limited
        if task is wait_task:
            if not task.result():
                timed_out = True
            return
        data, is_limited = task.result()
        outputs["out" if task is out_task else "err"] = data
        if is_limited:
            limited = True

    try:
        while pending:
            done, pending = await asyncio.wait(
                pending, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                absorb(task)
            if (timed_out or limited) and not terminated:
                terminated = True
                api.terminate_job(child.job_handle)
                if pending:
                    done2, still_pending = await asyncio.wait(pending, timeout=2.0)
                    for task in done2:
                        absorb(task)
                    for task in still_pending:
                        task.cancel()
                    pending = set()
        if timed_out:
            return SandboxResult(
                exit_code=-1, stdout=b"", stderr=b"timed out", timed_out=True)
        if limited:
            return SandboxResult(
                exit_code=-1, stdout=outputs.get("out", b""),
                stderr=OUTPUT_LIMIT_SENTINEL, output_limit_exceeded=True)
        exit_code = api.get_exit_code(child.process_handle)
        return SandboxResult(
            exit_code=exit_code,
            stdout=outputs.get("out", b""),
            stderr=outputs.get("err", b""),
        )
    finally:
        for task in (out_task, err_task, wait_task):
            if not task.done():
                task.cancel()


def _close_child(api: Win32Api, child: ChildProcess) -> None:
    for handle in (child.stdout_handle, child.stderr_handle,
                   child.process_handle, child.job_handle):
        try:
            api.close_handle(handle)
        except OSError:
            pass


class WindowsAppContainerSandbox:
    """Windows AppContainer 沙箱后端（文件系统 ACL deny-default＋capability 网络）。"""

    def __init__(self, config: SandboxConfig, *, api: Win32Api | None = None) -> None:
        self._config = config
        self._api = api

    def enforced_fields(self) -> frozenset[str]:
        fields = {"read", "write"}
        if not self._config.network_allow:
            fields.add("network")
        return frozenset(fields)

    def _get_api(self) -> Win32Api:
        if self._api is None:
            try:
                self._api = Win32Api()
            except OSError as exc:
                raise SandboxUnavailableError("appcontainer 仅支持 Windows") from exc
        return self._api

    async def execute(
        self,
        argv: list[str],
        *,
        cwd: str,
        timeout: float | None = None,
    ) -> SandboxResult:
        api = self._get_api()
        container = container_name_for(self._config)
        try:
            sid = _ensure_profile(api, container)
            _ensure_acl(api, self._config, container, sid)
            child = api.create_process(
                list(argv),
                cwd=cwd or self._config.execution_root,
                env=build_child_env(self._config),
                container_sid=sid,
                capability_sids=network_capability_sids(self._config),
            )
        except OSError as exc:
            raise SandboxUnavailableError("appcontainer 启动失败") from exc
        try:
            return await _wait_child(api, child, timeout)
        finally:
            _close_child(api, child)
