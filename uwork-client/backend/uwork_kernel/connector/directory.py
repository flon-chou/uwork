"""连接器目录适配器（T-b07；§3.2.2 唯一、可替换模块；§3.10 凭证红线；C1 运行时注入）。

扫描 ``connectors/<capability_id>/connector.json`` 清单（MCP 类型 stdio/http、
命令或 URL、启动参数、认证方式 auth_type（none/bearer/custom-header，oauth2 预留拒）、
所需凭证 key_ref（name→key_ref 映射，§3.10 2026-12-02 纠错）与键元数据、权限声明）
→ 构造官方 ``StdioMCPConfig``/``HttpMCPConfig``（2.0.12 类型面=P-10f 核证回写 §3.10）
→ http 模板经 ``default_mcps``（新工作区播种，取 build_clients 产物）；
  全部 stdio 由会话预热经公开 ``add_mcp(client, *, agent_id, session_id)`` 注入
  （锁外 connect 后只登记；``.mcp`` 不持久化）。

运行时增量装配（§3.18 D11）由 ``connector_runtime.ConnectorRuntime`` 承担：按启用∩
安装∩策略交集重建 http 模板活列表；stdio 由会话预热逐连接器单飞连接；已分叉会话
声明由运行时内存跟踪（弱引用）维护增删，不读 ``.mcp``。

凭证红线：目录内零凭证明文——清单只存 key_ref；http 凭证只经运行时请求头注入，
stdio 凭证只经 spawn-env 间接层（启动器命令由 LauncherFactory 覆盖，env 恒空），
静态配置不落任何凭证值；扫描面发现清单明文即拒（``CONNECTOR_CREDENTIAL_IN_MANIFEST``）。
本模块是唯一允许触碰连接器目录结构与 agentscope.mcp 的模块（AgentScope 升级只影响
此文件；测试以 dep-direction 断言锁定）。
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field, replace
from pathlib import Path
from urllib.parse import urlsplit

from agentscope.mcp import HttpMCPConfig, MCPClient, StdioMCPConfig

from uwork_kernel.platform.errors import CodeMessageError

CONNECTOR_CREDENTIAL_IN_MANIFEST = "CONNECTOR_CREDENTIAL_IN_MANIFEST"
CONNECTOR_MANIFEST_INVALID = "CONNECTOR_MANIFEST_INVALID"
MANIFEST_FILENAME = "connector.json"
AUTH_TYPES = ("none", "bearer", "custom-header")  # oauth2 预留：本期内核不支持即拒
HTTP_TRANSPORTS = ("streamable-http", "sse")
_SECRET_PATTERNS = (
    re.compile(r"sk-[A-Za-z0-9-]{16,}"),
    re.compile(r"(?:api[_-]?key|secret|token|password)\s*[=:]\s*['\"]?[A-Za-z0-9/_+-]{16,}", re.I),
)
SecretFetch = Callable[[str], str]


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
    transport: str = ""
    env_key_refs: dict[str, str] = field(default_factory=dict)
    headers_key_refs: dict[str, str] = field(default_factory=dict)
    credential_keys: tuple[CredentialKeyMeta, ...] = ()
    permissions: tuple[str, ...] = ()
    display_name: str = ""

    def __post_init__(self) -> None:
        if not self.transport:
            object.__setattr__(self, "transport", _effective_transport(
                self.mcp_type, self.url))


def _is_sse_url(url: str) -> bool:
    """官方 MCPClient._is_sse 的 URL 路径启发式（仅看 path，query 不影响）。"""
    path = urlsplit(url).path
    return path.endswith("/sse") or path.endswith("/messages/")


def _effective_transport(mcp_type: str, url: str | None) -> str:
    if mcp_type == "stdio":
        return "stdio"
    return "sse" if _is_sse_url(url or "") else "streamable-http"


def _parse_transport(
    capability_id: str, mcp_type: str, raw_transport: object, url: str | None
) -> str:
    """消费显式 transport 并与官方 URL 路径启发式校验一致（不改写 URL/不 monkeypatch）。"""
    if mcp_type == "stdio":
        if raw_transport is not None and raw_transport != "stdio":
            raise ConnectorError(
                CONNECTOR_MANIFEST_INVALID,
                f"{capability_id} stdio transport 非法：{raw_transport!r}")
        return "stdio"
    official = _effective_transport("http", url)
    transport = raw_transport if raw_transport is not None else official
    if transport not in HTTP_TRANSPORTS:
        raise ConnectorError(
            CONNECTOR_MANIFEST_INVALID, f"{capability_id} transport 非法：{transport!r}")
    if transport != official:
        raise ConnectorError(
            CONNECTOR_MANIFEST_INVALID,
            f"{capability_id} transport 与 URL 路径判定不一致"
            "（官方按 URL 以 /sse 或 /messages/ 结尾判定 SSE）")
    return str(transport)


def _derive_auth_type(headers_key_refs: dict[str, str]) -> str:
    if any(name.lower() == "authorization" for name in headers_key_refs):
        return "bearer"
    return "custom-header" if headers_key_refs else "none"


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


def _credential_prefix(capability_id: str, raw: object) -> str:
    """解析面校验 credential_keys[].prefix（SEC3 M2／§3.17 D9 同锚）：

    仅可见 ASCII（0x20–0x7E，排除 CR/LF 等控制字符）且长度 ≤32；缺失/null 视为空串。
    非法即拒 CONNECTOR_MANIFEST_INVALID（与制品扫描面 ArtifactScanner 同判据）。
    """
    if raw is None:
        return ""
    if not isinstance(raw, str):
        raise ConnectorError(
            CONNECTOR_MANIFEST_INVALID,
            f"{capability_id} credential_keys.prefix 须为字符串")
    if len(raw) > 32 or any(not 0x20 <= ord(char) <= 0x7E for char in raw):
        raise ConnectorError(
            CONNECTOR_MANIFEST_INVALID,
            f"{capability_id} credential_keys.prefix 非法（仅可见 ASCII 且不超过 32 字符）")
    return raw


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
            is_required=flags[0], is_secret=flags[1],
            prefix=_credential_prefix(capability_id, item.get("prefix"))))
    return tuple(metas)


def _declared_name(capability_id: str, raw: dict[str, object]) -> None:
    """入口清单可选声明名（V38；与云端 ArtifactScanner 同锚）：存在须非空字符串且 ≤128。"""
    value = raw.get("name")
    if value is None:
        return
    if not isinstance(value, str):
        raise ConnectorError(
            CONNECTOR_MANIFEST_INVALID, f"{capability_id} name 须为字符串")
    name = value.strip()
    if not name or len(name) > 128:
        raise ConnectorError(
            CONNECTOR_MANIFEST_INVALID, f"{capability_id} name 须非空且不超过 128 字符")


def _parse_manifest(capability_id: str, raw: object) -> ConnectorSpec:
    if not isinstance(raw, dict):
        raise ConnectorError(
            CONNECTOR_CREDENTIAL_IN_MANIFEST, f"{capability_id} 清单须为对象")
    mcp_type = raw.get("mcp_type")
    if mcp_type not in ("stdio", "http"):
        raise ConnectorError(
            CONNECTOR_MANIFEST_INVALID, f"{capability_id} mcp_type 非法：{mcp_type!r}")
    _declared_name(capability_id, raw)
    env_refs = _key_ref_map(capability_id, raw, "env_key_refs")
    headers_refs = _key_ref_map(capability_id, raw, "headers_key_refs")
    raw_auth = raw.get("auth_type")
    if raw_auth is None:
        auth_type = _derive_auth_type(headers_refs)
    elif raw_auth in AUTH_TYPES:
        auth_type = str(raw_auth)
    else:
        raise ConnectorError(
            CONNECTOR_MANIFEST_INVALID,
            f"{capability_id} auth_type 非法（oauth2 另期）：{raw_auth!r}")
    url = str(raw["url"]) if isinstance(raw.get("url"), str) else None
    transport = _parse_transport(capability_id, str(mcp_type), raw.get("transport"), url)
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
        url=url,
        timeout=float(raw["timeout"]) if isinstance(raw.get("timeout"), (int, float)) else None,
        auth_type=auth_type,
        transport=transport,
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
        return replace(
            _parse_manifest(capability_dir.name, raw),
            display_name=_display_name_of(capability_dir),
        )


def _display_name_of(capability_dir: Path) -> str:
    """能力目录 capability.json 的展示名（缺失或非法回落空串，展示面自行回退能力 ID）。"""
    try:
        raw: object = json.loads(
            (capability_dir / "capability.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return ""
    name = raw.get("display_name") if isinstance(raw, dict) else None
    return name.strip() if isinstance(name, str) else ""


def build_configs(
    specs: list[ConnectorSpec], *,
    stdio_override: Callable[[ConnectorSpec], tuple[str, list[str]] | None] | None = None,
    header_provider: Callable[[ConnectorSpec], dict[str, str]] | None = None,
) -> list[StdioMCPConfig | HttpMCPConfig]:
    """构造官方 MCP 配置（任何静态配置零凭证）。

    http 的 ``headers``：streamable-http 一律空（凭证只经运行时 ``set_runtime_headers``
    注入活实例）；SSE 因官方拒绝运行时头（``set_runtime_headers`` 仅支持 Streamable
    HTTP），凭证经 ``header_provider`` 在构造时写入内存配置（产品关闭 ``.mcp`` 持久化）。
    stdio 的 ``env`` 一律空——声明凭证的连接器由 ``stdio_override`` 返回启动器命令
    （§3.18 spawn-env 间接层），真实 command/args 与凭证在 spawn 时经一次性令牌换取，
    不进入 ``.mcp`` 持久化面（§1.4 数据根零明文）。
    """
    configs: list[StdioMCPConfig | HttpMCPConfig] = []
    for spec in specs:
        if spec.mcp_type == "stdio":
            command = spec.command
            args = list(spec.args)
            override = stdio_override(spec) if stdio_override is not None else None
            if override is not None:
                command, args = override
            if not command:
                raise ConnectorError(
                    "CONNECTOR_MANIFEST_INVALID", f"{spec.capability_id} stdio 缺 command")
            configs.append(StdioMCPConfig(
                type="stdio_mcp", command=command,
                args=args, env={}, cwd=spec.cwd))
        else:
            if not spec.url:
                raise ConnectorError(
                    "CONNECTOR_MANIFEST_INVALID", f"{spec.capability_id} http 缺 url")
            headers: dict[str, str] = {}
            if spec.transport == "sse" and header_provider is not None:
                headers = dict(header_provider(spec))
            configs.append(HttpMCPConfig(
                type="http_mcp", url=spec.url, headers=headers, timeout=spec.timeout))
    return configs


def build_clients(
    specs: list[ConnectorSpec], *,
    stdio_override: Callable[[ConnectorSpec], tuple[str, list[str]] | None] | None = None,
    header_provider: Callable[[ConnectorSpec], dict[str, str]] | None = None,
) -> list[MCPClient]:
    """构造 MCPClient 列表（新工作区 default_mcps 播种面）。

    stdio 官方强制 stateful（进程常驻）；http 无状态。名称＝能力 ID，
    便于装配层与撤销面按能力定位。
    """
    clients: list[MCPClient] = []
    for spec, config in zip(
            specs,
            build_configs(
                specs, stdio_override=stdio_override, header_provider=header_provider),
            strict=True):
        clients.append(MCPClient(
            name=spec.capability_id,
            is_stateful=isinstance(config, StdioMCPConfig),
            mcp_config=config))
    return clients


def load_specs(capability_dirs: Iterable[Path]) -> list[ConnectorSpec]:
    """装配交集逐能力解析（坏清单即抛，由调用方上报）。"""
    return [ConnectorDirectory.load(directory) for directory in capability_dirs]


def existing_agent_ids(basedir: Path) -> list[str]:
    """既有工作区（basedir/agents/<agent_id> 在位；§1.3 账号内部根）。"""
    root = basedir / "agents"
    if not root.is_dir():
        return []
    return sorted(entry.name for entry in root.iterdir() if entry.is_dir())
