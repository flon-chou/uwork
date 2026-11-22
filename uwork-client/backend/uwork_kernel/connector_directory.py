"""连接器目录适配器（T-b07；§3.2.2 唯一、可替换模块；§3.10 凭证红线）。

扫描 ``connectors/<capability_id>/connector.json`` 清单（MCP 类型 stdio/http、
命令或 URL、启动参数、所需凭证 key_ref、权限声明）→ 构造官方
``StdioMCPConfig``/``HttpMCPConfig``（2.0.12 类型面=P-10f 核证回写 §3.10）→
经 ``default_mcps``（新工作区播种，取 build_clients 产物）与公开
``add_mcp(client, *, agent_id, session_id)``（既有工作区逐 agent 持久化注入）。

凭证红线：目录内零凭证明文——清单只存 key_ref，运行时经注入的钥匙串取数器
解析进 env（stdio）/headers（http）；扫描面发现清单明文即拒
（``CONNECTOR_CREDENTIAL_IN_MANIFEST``）。本模块是唯一允许触碰连接器目录
结构与 agentscope.mcp 的模块（AgentScope 升级只影响此文件；测试以
dep-direction 断言锁定）。
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from agentscope.mcp import HttpMCPConfig, MCPClient, StdioMCPConfig

CONNECTOR_CREDENTIAL_IN_MANIFEST = "CONNECTOR_CREDENTIAL_IN_MANIFEST"
MANIFEST_FILENAME = "connector.json"
_SECRET_PATTERNS = (
    re.compile(r"sk-[A-Za-z0-9-]{16,}"),
    re.compile(r"(?:api[_-]?key|secret|token|password)\s*[=:]\s*['\"]?[A-Za-z0-9/_+-]{16,}", re.I),
)
SecretFetch = Callable[[str], str]


class ConnectorError(Exception):
    """连接器适配域错误（code 为登记错误码）。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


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
    env_key_refs: dict[str, str] = field(default_factory=dict)
    headers_key_refs: dict[str, str] = field(default_factory=dict)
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


def _parse_manifest(capability_id: str, raw: object) -> ConnectorSpec:
    if not isinstance(raw, dict):
        raise ConnectorError(
            CONNECTOR_CREDENTIAL_IN_MANIFEST, f"{capability_id} 清单须为对象")
    mcp_type = raw.get("mcp_type")
    if mcp_type not in ("stdio", "http"):
        raise ConnectorError(
            "CONNECTOR_MANIFEST_INVALID", f"{capability_id} mcp_type 非法：{mcp_type!r}")
    env_refs = raw.get("env_key_refs") or {}
    headers_refs = raw.get("headers_key_refs") or {}
    if not isinstance(env_refs, dict) or not isinstance(headers_refs, dict):
        raise ConnectorError(
            "CONNECTOR_MANIFEST_INVALID", f"{capability_id} key_ref 映射非法")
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
        env_key_refs={str(k): str(v) for k, v in env_refs.items()},
        headers_key_refs={str(k): str(v) for k, v in headers_refs.items()},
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
