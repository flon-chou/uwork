"""CLI 插件组件运行时（§3.20.7；DEC-2 首版无沙箱）。

- 声明解析：com.uwork/cli/cli.json（name/command/args/env/credentials），bin 路径须在
  com.uwork/cli/ 内且为普通文件（禁符号链接逃逸）；
- 注册表：仅启用插件∩绑定组件启用∩凭证齐全的 CLI 进入 managed-bin 注册表（同名冲突
  双方都不注册、注入同名 env 值不同双方不激活）；缺凭证标 CLI_CREDENTIAL_MISSING；
- 凭证新管道：复用 SecretFetch 读接口（connector/secrets.py 同接口、独立内存存储实例），
  key_ref→env 写入内核进程环境供 Bash 子进程继承，停用/撤销即恢复；零明文；
- 声明面（GET /v1/cli-secrets）只含键名/引用/状态，推送（PUT/POST）只接受已声明 key_ref。
"""

from __future__ import annotations

import logging
import os
from collections.abc import MutableMapping
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING, Any

from uwork_kernel.capability.plugin_manifest import (
    PluginManifestError,
    component_binding_id,
    load_cli_manifest,
    parse_plugin_manifest,
)
from uwork_kernel.connector.directory import SecretFetch
from uwork_kernel.platform.errors import CodeMessageError

if TYPE_CHECKING:
    from uwork_kernel.capability.assembly import AssemblyInput

logger = logging.getLogger("uwork_kernel.capability.cli_runtime")
CLI_CREDENTIAL_MISSING = "CLI_CREDENTIAL_MISSING"
CLI_COMPONENT_CONFLICT = "CLI_COMPONENT_CONFLICT"
CLI_BINARY_MISSING = "CLI_BINARY_MISSING"
CLI_ENV_CONFLICT = "CLI_ENV_CONFLICT"


class CliError(CodeMessageError):
    """CLI 运行时产品错误（code 为登记错误码）。"""


@dataclass(frozen=True)
class CliCredential:
    env: str
    key_ref: str


@dataclass(frozen=True)
class CliDecl:
    name: str
    plugin_name: str
    plugin_id: str
    component_path: str
    bin_path: Path
    args: tuple[str, ...]
    env: dict[str, str]
    credentials: tuple[CliCredential, ...]


@dataclass(frozen=True)
class CliRuntimeEntry:
    name: str
    plugin_id: str
    plugin_name: str
    component_path: str
    bin_path: Path | None
    args: tuple[str, ...]
    env: dict[str, str]  # 非密钥 env（凭证值不进注册表）
    available: bool
    unavailable_code: str | None = None


@dataclass(frozen=True)
class CliRuntimeSnapshot:
    entries: tuple[CliRuntimeEntry, ...]
    conflicts: tuple[dict[str, Any], ...]


@dataclass(frozen=True)
class _Candidate:
    plugin_id: str
    plugin_name: str
    component_path: str
    name: str
    decl: CliDecl | None
    error_code: str | None = None


def parse_cli(payload: Path, *, plugin_id: str | None = None) -> CliDecl | None:
    """解析插件 CLI 声明并解析 bin 绝对路径（越界/缺文件拒 CLI_BINARY_MISSING）。"""
    manifest = parse_plugin_manifest(payload)
    raw = load_cli_manifest(payload, plugin_name=manifest.name)
    if raw is None:
        return None
    cli_dir = payload / "com.uwork" / "cli"
    command = str(raw["command"])
    target = cli_dir.joinpath(*PurePosixPath(command).parts)
    if target.is_symlink():
        raise CliError(CLI_BINARY_MISSING, "CLI 可执行文件不得为符号链接")
    resolved = target.resolve()
    if not resolved.is_relative_to(cli_dir.resolve()) or not resolved.is_file():
        raise CliError(CLI_BINARY_MISSING, "CLI 可执行文件缺失或越界")
    credentials = tuple(
        CliCredential(str(env_name), str(key_ref))
        for env_name, key_ref in (raw.get("credentials") or {}).items()
    )
    return CliDecl(
        name=str(raw["name"]),
        plugin_name=manifest.name,
        plugin_id=plugin_id or payload.name,
        component_path="com.uwork/cli/cli.json",
        bin_path=resolved,
        args=tuple(str(arg) for arg in raw.get("args") or []),
        env={str(k): str(v) for k, v in (raw.get("env") or {}).items()},
        credentials=credentials,
    )


def cli_env(decl: CliDecl, secret_fetch: SecretFetch | None) -> dict[str, str]:
    """解析 CLI 运行时 env（非密钥 env＋key_ref→env）；缺凭证拒 CLI_CREDENTIAL_MISSING。"""
    merged = dict(decl.env)
    for credential in decl.credentials:
        if secret_fetch is None:
            raise CliError(CLI_CREDENTIAL_MISSING, f"CLI 凭证未授权（{credential.env}）")
        try:
            value = secret_fetch(credential.key_ref)
        except Exception as exc:
            raise CliError(
                CLI_CREDENTIAL_MISSING, f"CLI 凭证未授权（{credential.env}）") from exc
        if not isinstance(value, str) or not value:
            raise CliError(CLI_CREDENTIAL_MISSING, f"CLI 凭证未授权（{credential.env}）")
        merged[credential.env] = value
    return merged


def _installed_candidates(assembly: AssemblyInput) -> list[_Candidate]:
    candidates: list[_Candidate] = []
    for plugin_id, directory in sorted(assembly.installed_dirs("plugin").items()):
        try:
            manifest = parse_plugin_manifest(directory)
            raw = load_cli_manifest(directory, plugin_name=manifest.name)
        except (PluginManifestError, OSError) as exc:
            logger.warning("cli_component_skipped plugin=%s code=%s",
                           plugin_id, getattr(exc, "code", "unreadable"))
            continue
        if raw is None:
            continue
        name = str(raw["name"])
        try:
            decl = parse_cli(directory, plugin_id=plugin_id)
        except (PluginManifestError, CliError) as exc:
            candidates.append(_Candidate(
                plugin_id, manifest.name, "com.uwork/cli/cli.json", name, None, exc.code))
            continue
        if decl is not None:
            candidates.append(_Candidate(
                plugin_id, manifest.name, decl.component_path, name, decl))
    return candidates


def _enabled_candidates(
    assembly: AssemblyInput, *, allowed_plugins: set[str] | None = None
) -> list[_Candidate]:
    out: list[_Candidate] = []
    for candidate in _installed_candidates(assembly):
        if allowed_plugins is not None and candidate.plugin_id not in allowed_plugins:
            continue
        if not assembly.state.is_enabled(candidate.plugin_id):
            continue
        if not assembly.state.is_enabled(
            component_binding_id(candidate.plugin_id, candidate.component_path)
        ):
            continue
        out.append(candidate)
    return out


class CliRuntime:
    """CLI 注册表与 key_ref→env 注入器（内核进程环境，停用即恢复）。"""

    def __init__(
        self,
        assembly: AssemblyInput,
        *,
        secret_fetch: SecretFetch | None = None,
        env: MutableMapping[str, str] | None = None,
    ) -> None:
        self.assembly = assembly
        self._secret_fetch = secret_fetch
        self._env: MutableMapping[str, str] = os.environ if env is None else env
        self._original: dict[str, str | None] = {}
        self._snapshot: CliRuntimeSnapshot | None = None

    def declarations(self) -> list[dict[str, Any]]:
        """全部已安装 CLI 声明（零值；供主进程钥匙串授权三态）。"""
        rows: list[dict[str, Any]] = []
        for candidate in _installed_candidates(self.assembly):
            try:
                manifest = parse_plugin_manifest(
                    self.assembly.installed_dirs("plugin")[candidate.plugin_id])
                raw = load_cli_manifest(
                    self.assembly.installed_dirs("plugin")[candidate.plugin_id],
                    plugin_name=manifest.name)
            except (PluginManifestError, OSError, KeyError):
                continue
            if raw is None:
                continue
            keys = []
            for env_name, key_ref in (raw.get("credentials") or {}).items():
                keys.append({
                    "env": str(env_name),
                    "key_ref": str(key_ref),
                    "status": "configured" if self._has_secret(str(key_ref)) else "missing",
                })
            rows.append({
                "plugin_id": candidate.plugin_id,
                "plugin_name": candidate.plugin_name,
                "component_path": candidate.component_path,
                "name": candidate.name,
                "keys": keys,
            })
        return sorted(rows, key=lambda row: (str(row["name"]), str(row["plugin_id"])))

    def declared_key_refs(self) -> set[str]:
        refs: set[str] = set()
        for row in self.declarations():
            for key in row["keys"]:
                refs.add(str(key["key_ref"]))
        return refs

    def _has_secret(self, key_ref: str) -> bool:
        if self._secret_fetch is None:
            return False
        try:
            return bool(self._secret_fetch(key_ref))
        except Exception:
            return False

    def desired_keys(self) -> tuple[str, ...]:
        """当前已注入内核环境的 CLI env 键集（供 stdio MCP spawn-env 剔除）。"""
        return tuple(sorted(self._original))

    def refresh(self, *, allowed_plugins: set[str] | None = None) -> CliRuntimeSnapshot:
        candidates = _enabled_candidates(self.assembly, allowed_plugins=allowed_plugins)
        by_name: dict[str, list[_Candidate]] = {}
        for candidate in candidates:
            by_name.setdefault(candidate.name, []).append(candidate)
        conflicts: list[dict[str, Any]] = []
        name_conflicted: set[int] = set()
        for name, group in sorted(by_name.items()):
            if len(group) <= 1:
                continue
            conflicts.append({"name": name, "owners": sorted(c.plugin_id for c in group)})
            name_conflicted.update(id(c) for c in group)

        entries: list[CliRuntimeEntry] = []
        resolved: list[tuple[_Candidate, CliDecl, dict[str, str]]] = []
        for candidate in candidates:
            if id(candidate) in name_conflicted:
                entries.append(_unavailable(candidate, CLI_COMPONENT_CONFLICT))
                continue
            if candidate.decl is None:
                entries.append(_unavailable(candidate, candidate.error_code or CLI_BINARY_MISSING))
                continue
            try:
                env_values = cli_env(candidate.decl, self._secret_fetch)
            except CliError as exc:
                entries.append(_unavailable(candidate, exc.code))
                continue
            resolved.append((candidate, candidate.decl, env_values))

        users: dict[str, tuple[str, str]] = {}
        env_conflicted: set[str] = set()
        for _candidate, _decl, env_values in resolved:
            for env_name, value in env_values.items():
                prev = users.get(env_name)
                if prev is None:
                    users[env_name] = (value, _decl.plugin_id)
                elif prev[0] != value:
                    env_conflicted.add(prev[1])
                    env_conflicted.add(_decl.plugin_id)
        desired: dict[str, str] = {}
        for candidate, decl, env_values in resolved:
            if decl.plugin_id in env_conflicted:
                entries.append(_unavailable(candidate, CLI_ENV_CONFLICT))
                continue
            entries.append(CliRuntimeEntry(
                name=decl.name,
                plugin_id=decl.plugin_id,
                plugin_name=decl.plugin_name,
                component_path=decl.component_path,
                bin_path=decl.bin_path,
                args=decl.args,
                env=dict(decl.env),
                available=True,
            ))
            desired.update(env_values)
        self._apply_env(desired)
        snapshot = CliRuntimeSnapshot(
            tuple(sorted(entries, key=lambda e: (e.name, e.plugin_id))),
            tuple(conflicts),
        )
        self._snapshot = snapshot
        return snapshot

    def _apply_env(self, desired: dict[str, str]) -> None:
        for key in list(self._original):
            if key in desired:
                continue
            original = self._original.pop(key)
            if original is None:
                self._env.pop(key, None)
            else:
                self._env[key] = original
        for key, value in desired.items():
            if key not in self._original:
                self._original[key] = self._env.get(key)
            self._env[key] = value

    def registry(self) -> dict[str, Any]:
        """managed-bin 注册表（仅可用 CLI；只含非密钥 env 与 bin 路径，零凭证值）。"""
        snapshot = self._snapshot if self._snapshot is not None else self.refresh()
        entries = [
            {
                "name": entry.name,
                "plugin_id": entry.plugin_id,
                "component_path": entry.component_path,
                "bin_path": str(entry.bin_path) if entry.bin_path is not None else "",
                "args": list(entry.args),
                "env": dict(entry.env),
            }
            for entry in snapshot.entries
            if entry.available
        ]
        return {"entries": sorted(entries, key=lambda e: e["name"]),
                "conflicts": [dict(item) for item in snapshot.conflicts]}


def _unavailable(candidate: _Candidate, code: str) -> CliRuntimeEntry:
    decl = candidate.decl
    return CliRuntimeEntry(
        name=candidate.name,
        plugin_id=candidate.plugin_id,
        plugin_name=candidate.plugin_name,
        component_path=candidate.component_path,
        bin_path=decl.bin_path if decl is not None else None,
        args=decl.args if decl is not None else (),
        env=dict(decl.env) if decl is not None else {},
        available=False,
        unavailable_code=code,
    )
