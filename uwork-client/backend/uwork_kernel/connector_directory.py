"""连接器目录适配器（T-b07；§3.2.2 唯一、可替换模块；§3.10 凭证红线；C1 运行时注入）。

扫描 ``connectors/<capability_id>/connector.json`` 清单（MCP 类型 stdio/http、
命令或 URL、启动参数、认证方式 auth_type（none/bearer/custom-header，oauth2 预留拒）、
所需凭证 key_ref（name→key_ref 映射，§3.10 2026-12-02 纠错）与键元数据、权限声明）
→ 构造官方 ``StdioMCPConfig``/``HttpMCPConfig``（2.0.12 类型面=P-10f 核证回写 §3.10）
→ 经 ``default_mcps``（新工作区播种，取 build_clients 产物）与公开
``add_mcp(client, *, agent_id, session_id)``（既有工作区逐 agent 持久化注入）。

运行时增量装配（§3.18 D11）由 ``ConnectorRuntime`` 承担：按启用∩安装∩策略交集重建
default_mcps 活列表（管理器新建工作区取其当前内容），并对既有工作区增量增删——未分叉
会话继承 default_mcps，``.mcp`` 已分叉 (agent, session) 逐对 add_mcp/remove_mcp。

凭证红线：目录内零凭证明文——清单只存 key_ref，运行时经注入的钥匙串取数器
解析进 env（stdio）/headers（http）；扫描面发现清单明文即拒
（``CONNECTOR_CREDENTIAL_IN_MANIFEST``）。本模块是唯一允许触碰连接器目录
结构与 agentscope.mcp 的模块（AgentScope 升级只影响此文件；测试以
dep-direction 断言锁定）。
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from pathlib import Path

from agentscope.app.workspace_manager import LocalWorkspaceManager
from agentscope.mcp import HttpMCPConfig, MCPClient, StdioMCPConfig

from uwork_kernel.errors import CodeMessageError

CONNECTOR_CREDENTIAL_IN_MANIFEST = "CONNECTOR_CREDENTIAL_IN_MANIFEST"
CONNECTOR_MANIFEST_INVALID = "CONNECTOR_MANIFEST_INVALID"
MANIFEST_FILENAME = "connector.json"
AUTH_TYPES = ("none", "bearer", "custom-header")  # oauth2 预留：本期内核不支持即拒
_SECRET_PATTERNS = (
    re.compile(r"sk-[A-Za-z0-9-]{16,}"),
    re.compile(r"(?:api[_-]?key|secret|token|password)\s*[=:]\s*['\"]?[A-Za-z0-9/_+-]{16,}", re.I),
)
SecretFetch = Callable[[str], str]
_LOGGER = logging.getLogger("uwork_kernel.connector_directory")


class ConnectorError(CodeMessageError):
    """连接器适配域错误（code 为登记错误码）。"""


@dataclass(frozen=True)
class CredentialKeyMeta:
    """凭证键元数据（§3.17 D9）：只含键名/用途/必填/是否密钥/前缀，零凭证值。"""

    key: str
    name: str  # env 名（stdio）或 header 名（http）
    description: str = ""
    is_required: bool = True
    is_secret: bool = True
    prefix: str = ""


@dataclass(frozen=True)
class ConnectorSpec:
    """connector.json 清单视图（key_ref 引用，无凭证值）。"""

    capability_id: str
    mcp_type: str  # stdio | http
    command: str | None = None
    args: tuple[str, ...] = ()
    cwd: str | None = None
    url: str | None = None
    timeout: float | None = None
    auth_type: str = "none"
    env_key_refs: dict[str, str] = field(default_factory=dict)
    headers_key_refs: dict[str, str] = field(default_factory=dict)
    credential_keys: tuple[CredentialKeyMeta, ...] = ()
    permissions: tuple[str, ...] = ()


def _contains_credential(text: str) -> str | None:
    for pattern in _SECRET_PATTERNS:
        hit = pattern.search(text)
        if hit:
            return hit.group(0)
    return None


def scan_credential_plaintext(root: Path) -> list[Path]:
    """GUARDRAIL-19 扫描面：连接器目录全树凭证明文检测（只报告）。"""
    leaks: list[Path] = []
    if not root.is_dir():
        return leaks
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        if _contains_credential(text) is not None:
            leaks.append(path)
    return leaks


def _key_ref_map(capability_id: str, raw: dict[str, object], field_name: str) -> dict[str, str]:
    """name→key_ref 映射（§3.10 纠错）；数组形态拒 CONNECTOR_MANIFEST_INVALID（开发期不兼容）。"""
    value = raw.get(field_name, {})
    if not isinstance(value, dict):
        raise ConnectorError(
            CONNECTOR_MANIFEST_INVALID,
            f"{capability_id} {field_name} 须为 name→key_ref 映射（数组形态已拒）")
    return {str(k): str(v) for k, v in value.items()}


def _credential_keys(capability_id: str, raw: object) -> tuple[CredentialKeyMeta, ...]:
    if raw is None:
        return ()
    if not isinstance(raw, list):
        raise ConnectorError(
            CONNECTOR_MANIFEST_INVALID, f"{capability_id} credential_keys 须为数组")
    metas: list[CredentialKeyMeta] = []
    for item in raw:
        if not isinstance(item, dict):
            raise ConnectorError(
                CONNECTOR_MANIFEST_INVALID, f"{capability_id} credential_keys 项须为对象")
        key, name = item.get("key"), item.get("name")
        if not isinstance(key, str) or not key or not isinstance(name, str) or not name:
            raise ConnectorError(
                CONNECTOR_MANIFEST_INVALID, f"{capability_id} credential_keys 项须含 key/name")
        flags: list[bool] = []
        for flag_name in ("isRequired", "isSecret"):
            flag = item.get(flag_name, True)
            if not isinstance(flag, bool):
                raise ConnectorError(
                    CONNECTOR_MANIFEST_INVALID,
                    f"{capability_id} credential_keys.{flag_name} 须为布尔值")
            flags.append(flag)
        metas.append(CredentialKeyMeta(
            key=key, name=name, description=str(item.get("description", "")),
            is_required=flags[0], is_secret=flags[1], prefix=str(item.get("prefix", ""))))
    return tuple(metas)


def _parse_manifest(capability_id: str, raw: object) -> ConnectorSpec:
    if not isinstance(raw, dict):
        raise ConnectorError(
            CONNECTOR_CREDENTIAL_IN_MANIFEST, f"{capability_id} 清单须为对象")
    mcp_type = raw.get("mcp_type")
    if mcp_type not in ("stdio", "http"):
        raise ConnectorError(
            CONNECTOR_MANIFEST_INVALID, f"{capability_id} mcp_type 非法：{mcp_type!r}")
    auth_type = raw.get("auth_type", "none")
    if auth_type not in AUTH_TYPES:
        raise ConnectorError(
            CONNECTOR_MANIFEST_INVALID,
            f"{capability_id} auth_type 非法（oauth2 另期）：{auth_type!r}")
    env_refs = _key_ref_map(capability_id, raw, "env_key_refs")
    headers_refs = _key_ref_map(capability_id, raw, "headers_key_refs")
    # §3.10 红线在扫描面强制：清单含凭证明文即拒（只允许 key_ref 引用）
    credential = _contains_credential(json.dumps(raw, ensure_ascii=False))
    if credential is not None:
        raise ConnectorError(
            CONNECTOR_CREDENTIAL_IN_MANIFEST,
            f"{capability_id} 清单含凭证明文：{credential[:8]}…（只允许 key_ref）")
    args = raw.get("args") or []
    permissions = raw.get("permissions") or []
    return ConnectorSpec(
        capability_id=capability_id,
        mcp_type=str(mcp_type),
        command=str(raw["command"]) if isinstance(raw.get("command"), str) else None,
        args=tuple(str(a) for a in args) if isinstance(args, list) else (),
        cwd=str(raw["cwd"]) if isinstance(raw.get("cwd"), str) else None,
        url=str(raw["url"]) if isinstance(raw.get("url"), str) else None,
        timeout=float(raw["timeout"]) if isinstance(raw.get("timeout"), (int, float)) else None,
        auth_type=str(auth_type),
        env_key_refs=env_refs,
        headers_key_refs=headers_refs,
        credential_keys=_credential_keys(capability_id, raw.get("credential_keys")),
        permissions=tuple(str(p) for p in permissions) if isinstance(permissions, list) else (),
    )


class ConnectorDirectory:
    """连接器目录扫描器（唯一适配模块的扫描面；无状态）。"""

    @staticmethod
    def scan(root: Path) -> list[ConnectorSpec]:
        """扫描 connectors/<cid>/connector.json（无清单/非法清单的目录跳过留对账）。"""
        specs: list[ConnectorSpec] = []
        if not root.is_dir():
            return specs
        for directory in sorted(root.iterdir()):
            manifest = directory / MANIFEST_FILENAME
            if not directory.is_dir() or not manifest.is_file():
                continue
            try:
                raw: object = json.loads(manifest.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError) as exc:
                raise ConnectorError(
                    "CONNECTOR_MANIFEST_INVALID",
                    f"{directory.name} 清单不可解析：{exc}") from exc
            specs.append(_parse_manifest(directory.name, raw))
        return specs

    @staticmethod
    def load(capability_dir: Path) -> ConnectorSpec:
        """按能力目录解析（装配面：仅启用∩安装∩策略交集，缺清单即拒）。"""
        manifest = capability_dir / MANIFEST_FILENAME
        try:
            raw: object = json.loads(manifest.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise ConnectorError(
                CONNECTOR_MANIFEST_INVALID,
                f"{capability_dir.name} 清单缺失或不可解析：{exc}") from exc
        return _parse_manifest(capability_dir.name, raw)


def build_configs(
    specs: list[ConnectorSpec], *, secret_fetch: SecretFetch | None = None
) -> list[StdioMCPConfig | HttpMCPConfig]:
    """构造官方 MCP 配置；凭证运行时从钥匙串 key_ref 解析（目录内零凭证）。"""
    configs: list[StdioMCPConfig | HttpMCPConfig] = []
    for spec in specs:
        if secret_fetch is not None:
            env = {name: secret_fetch(ref) for name, ref in spec.env_key_refs.items()}
            headers = {name: secret_fetch(ref)
                       for name, ref in spec.headers_key_refs.items()}
        else:  # 钥匙串桥未接线（主进程基建位）：不注入占位（运行时补）
            env, headers = {}, {}
        if spec.mcp_type == "stdio":
            if not spec.command:
                raise ConnectorError(
                    "CONNECTOR_MANIFEST_INVALID", f"{spec.capability_id} stdio 缺 command")
            configs.append(StdioMCPConfig(
                type="stdio_mcp", command=spec.command,
                args=list(spec.args), env=env, cwd=spec.cwd))
        else:
            if not spec.url:
                raise ConnectorError(
                    "CONNECTOR_MANIFEST_INVALID", f"{spec.capability_id} http 缺 url")
            configs.append(HttpMCPConfig(
                type="http_mcp", url=spec.url,
                headers=headers, timeout=spec.timeout))
    return configs


def build_clients(
    specs: list[ConnectorSpec], *, secret_fetch: SecretFetch | None = None
) -> list[MCPClient]:
    """构造 MCPClient 列表（新工作区 default_mcps 播种面）。

    stdio 官方强制 stateful（进程常驻）；http 无状态。名称＝能力 ID，
    便于装配层与撤销面按能力定位。
    """
    clients: list[MCPClient] = []
    for spec, config in zip(
            specs, build_configs(specs, secret_fetch=secret_fetch), strict=True):
        clients.append(MCPClient(
            name=spec.capability_id,
            is_stateful=isinstance(config, StdioMCPConfig),
            mcp_config=config))
    return clients


def load_specs(capability_dirs: Iterable[Path]) -> list[ConnectorSpec]:
    """装配交集逐能力解析（坏清单即抛，由调用方上报）。"""
    return [ConnectorDirectory.load(directory) for directory in capability_dirs]


def existing_agent_ids(basedir: Path) -> list[str]:
    """既有工作区（basedir/<agent_id>/skills 在位；官方本地布局）。"""
    if not basedir.is_dir():
        return []
    return sorted(entry.name for entry in basedir.iterdir()
                  if entry.is_dir() and (entry / "skills").is_dir())


def declared_mcp_sessions(workdir: Path) -> dict[tuple[str, str], set[str]]:
    """``.mcp`` 已分叉 (agent_id, session_id) → 客户端名集（官方持久化格式，只读）。"""
    path = workdir / ".mcp"
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError):
        return {}
    mcps = data.get("mcps") if isinstance(data, dict) else None
    declared: dict[tuple[str, str], set[str]] = {}
    if not isinstance(mcps, dict):
        return declared
    for agent_id, sessions in mcps.items():
        if not isinstance(sessions, dict):
            continue
        for session_id, entries in sessions.items():
            if isinstance(entries, list):
                declared[(str(agent_id), str(session_id))] = {
                    str(entry.get("name")) for entry in entries if isinstance(entry, dict)}
    return declared


def _client_copy(client: MCPClient) -> MCPClient:
    """声明副本（与官方 default_mcps 同口径）：各工作区/会话持独立实例。"""
    return MCPClient.model_validate(client.model_dump(mode="json"))


class ConnectorRuntime:
    """运行时连接器注入面（§3.2.2/§3.18 D11；下一轮生效）。

    ``default_mcps`` 为活列表：构造期交给 ``LocalWorkspaceManager`` 后持续持有同一对象，
    管理器新建工作区取其当前内容（启动快照仅作新工作区播种面）；既有工作区经公开
    ``add_mcp``/``remove_mcp`` 增删——未分叉会话继承 default_mcps，``.mcp`` 已分叉
    (agent, session) 逐对维护。stdio 客户端 add_mcp 即 connect（官方语义），失败按
    能力收集上报，不静默。
    """

    def __init__(self, *, basedir: Path, user_id: str,
                 manager: LocalWorkspaceManager | None = None,
                 secret_fetch: SecretFetch | None = None,
                 default_mcps: list[MCPClient] | None = None) -> None:
        self.default_mcps: list[MCPClient] = default_mcps if default_mcps is not None else []
        self._basedir = basedir
        self._user_id = user_id
        self._manager = manager
        self._secret_fetch = secret_fetch

    def bind_manager(self, manager: LocalWorkspaceManager) -> None:
        """装配入口在管理器建成后回绑（构造顺序：活列表先交给管理器）。"""
        self._manager = manager

    def bootstrap(self, capability_dirs: Iterable[Path]) -> None:
        """启动播种（同步）：按交集解析并填充 default_mcps 活列表；坏清单记警告不阻断。"""
        try:
            self.default_mcps[:] = build_clients(load_specs(capability_dirs))
        except ConnectorError as exc:
            _LOGGER.warning("连接器启动播种失败：%s: %s", exc.code, exc.message)

    async def apply(self, specs: list[ConnectorSpec]) -> dict[str, object]:
        """按目标集合幂等同步：重建 default_mcps 活列表＋既有工作区增删。"""
        self.default_mcps[:] = build_clients(specs, secret_fetch=self._secret_fetch)
        templates = {client.name: client for client in self.default_mcps}
        applied: list[str] = []
        removed: list[str] = []
        errors: list[dict[str, str]] = []
        if self._manager is None:
            return {"applied": applied, "removed": removed, "errors": errors}
        for agent_id in existing_agent_ids(self._basedir):
            workspace = await self._manager.get_workspace(self._user_id, agent_id, "")
            workspace.default_mcps = list(self.default_mcps)  # 未分叉会话继承面
            for (mcp_agent, session_id), names in declared_mcp_sessions(
                    Path(workspace.workdir)).items():
                for name in sorted(set(templates) - names):
                    try:
                        await workspace.add_mcp(
                            _client_copy(templates[name]),
                            agent_id=mcp_agent or None, session_id=session_id or None)
                        applied.append(f"{mcp_agent}/{session_id}:{name}")
                    except ValueError:  # 内存声明已含同名（持久化滞后）：视为已在位
                        applied.append(f"{mcp_agent}/{session_id}:{name}")
                    except Exception as exc:  # 连接失败等：逐项上报，不静默
                        errors.append({"capability_id": name, "message": str(exc)})
                for name in sorted(names - set(templates)):
                    await workspace.remove_mcp(
                        name, agent_id=mcp_agent or None, session_id=session_id or None)
                    removed.append(f"{mcp_agent}/{session_id}:{name}")
        return {"applied": applied, "removed": removed, "errors": errors}