"""连接器凭证内核半边（C2；§3.10/§3.18；钥匙串桥的内核端点与声明面）。

主进程是凭证唯一真源（Electron safeStorage，按 account+device+key_ref 隔离）；内核只在
**内存**持有推送副本（不落盘、不写日志）。静态配置面零凭证：http 凭证只经官方
``set_runtime_headers`` 注入活实例（不入 ``.mcp``）；stdio 凭证经 spawn-env 间接层
（启动器一次性令牌换取，见 ``connector_launcher``），装配副作用见 ``connector_runtime``。
缺授权拒绝装配并登记 ``CONNECTOR_AUTHORIZATION_MISSING``（§4.6 复用），不静默降级。

本地端点（§3.18 语义；"钥匙串桥"实现面）：
``PUT/POST /v1/connector-secrets``（主进程全量推送；只接受已声明 key_ref；零回显）、
``GET /v1/connector-secrets``（声明键＋授权状态；只含键名/用途/状态）与
``POST /v1/connector-secrets/spawn-env``（stdio 间接层取数，见 connector_launcher）。
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path

from uwork_kernel.connector.directory import (
    CONNECTOR_MANIFEST_INVALID,
    ConnectorDirectory,
    ConnectorError,
    ConnectorSpec,
    CredentialKeyMeta,
    SecretFetch,
)
from uwork_kernel.platform.errors import CodeMessageError

LOGGER = logging.getLogger("uwork_kernel.connector.secrets")
CONNECTOR_AUTHORIZATION_MISSING = "CONNECTOR_AUTHORIZATION_MISSING"  # §4.6 复用
PREFIX_MAX_LENGTH = 32  # 与服务端生成面（B2-server）同锚：prefix ≤32 字符

DeclaredDirs = Callable[[], list[Path]]
OnChanged = Callable[[], Awaitable[dict[str, object]]]


class ConnectorSecretError(CodeMessageError):
    """连接器凭证域产品错误（code 为登记错误码）。"""


class ConnectorSecretStore:
    """内核内存凭证副本（主进程推送；不落盘、不写日志、零回显）。"""

    def __init__(self) -> None:
        self._secrets: dict[str, str] = {}

    def replace(self, mapping: dict[str, str]) -> int:
        """全量替换（主进程为唯一真源；空值视为撤销）。返回持有条目数。"""
        self._secrets = {
            str(key_ref): str(value)
            for key_ref, value in mapping.items()
            if str(key_ref) and str(value) != ""
        }
        return len(self._secrets)

    def has(self, key_ref: str) -> bool:
        return bool(self._secrets.get(key_ref))

    def fetch(self, key_ref: str) -> str:
        value = self._secrets.get(key_ref)
        if not value:
            raise ConnectorSecretError(
                CONNECTOR_AUTHORIZATION_MISSING,
                f"连接器凭证未授权（{key_ref}）：请在设置中心我的能力页完成授权")
        return value


def status_of(store: ConnectorSecretStore, key_ref: str) -> str:
    """键级授权状态（configured/missing；invalid 由主进程按密钥串可读性判据补齐）。"""
    return "configured" if store.has(key_ref) else "missing"


def declared_key_refs(specs: list[ConnectorSpec]) -> set[str]:
    refs: set[str] = set()
    for spec in specs:
        refs.update(spec.env_key_refs.values())
        refs.update(spec.headers_key_refs.values())
    return refs


def load_declared_specs(connector_dirs: DeclaredDirs) -> list[ConnectorSpec]:
    """声明面清单（坏清单由装配面逐项上报；声明面跳过）。"""
    specs: list[ConnectorSpec] = []
    for directory in connector_dirs():
        try:
            specs.append(ConnectorDirectory.load(directory))
        except ConnectorError:
            continue
    return specs


@dataclass(frozen=True)
class SecretsPushResult:
    """一次全量推送结果；``refresh_failed`` 供调用方回失败（主进程据此退避重试）。"""

    stored: int
    assembly: dict[str, object]
    refresh_failed: bool


async def push_declared_secrets(
    store: ConnectorSecretStore,
    connector_dirs: DeclaredDirs,
    secrets: dict[str, str],
    on_changed: OnChanged | None = None,
) -> SecretsPushResult:
    """只接受已声明 key_ref（全量替换），随后触发装配刷新。

    M3：运行时刷新失败（活实例列举/请求头注入）如实标失败；装配适用性报错
    （如撤销后缺授权的拒装配）属期望状态，不标失败。
    """
    declared = declared_key_refs(load_declared_specs(connector_dirs))
    accepted = {ref: value for ref, value in secrets.items() if ref in declared}
    stored = store.replace(accepted)
    assembly: dict[str, object] = {}
    if on_changed is not None:
        assembly = await on_changed()
    raw_errors = assembly.get("errors")
    failures = [
        error
        for error in (raw_errors if isinstance(raw_errors, list) else [])
        if isinstance(error, dict) and bool(error.get("refresh"))
    ]
    return SecretsPushResult(stored=stored, assembly=assembly, refresh_failed=bool(failures))


def required_key_refs(spec: ConnectorSpec) -> set[str]:
    """声明键中的必填集合（M5）：未声明元数据的键按必填处理（保守；不静默放宽）。"""
    metas = {meta.key: meta for meta in spec.credential_keys}
    required: set[str] = set()
    for ref in (*spec.env_key_refs.values(), *spec.headers_key_refs.values()):
        meta = metas.get(ref.rsplit(":", 1)[-1])
        if meta is None or meta.is_required:
            required.add(ref)
    return required


def missing_key_refs(spec: ConnectorSpec, secret_fetch: SecretFetch | None) -> list[str]:
    """未授权的**必填** key_ref（M5：可选键缺失不阻断装配；空表＝全部必填可解析）。"""
    required = required_key_refs(spec)
    if secret_fetch is None:
        return [ref for ref in (*spec.env_key_refs.values(), *spec.headers_key_refs.values())
                if ref in required]
    missing: list[str] = []
    for ref in (*spec.env_key_refs.values(), *spec.headers_key_refs.values()):
        if ref not in required:
            continue
        try:
            secret_fetch(ref)
        except Exception:  # 取数器缺条目（ConnectorSecretError）即未授权
            missing.append(ref)
    return missing


def _credential_meta(spec: ConnectorSpec, key_ref: str) -> CredentialKeyMeta | None:
    metas = {meta.key: meta for meta in spec.credential_keys}
    return metas.get(key_ref.rsplit(":", 1)[-1])


def prefixed_secret(spec: ConnectorSpec, key_ref: str, value: str) -> str:
    """B2：按 credential_keys[].prefix 拼接一次；bearer 强制 ``Bearer ``。

    已带同一前缀（大小写不敏感）不重复拼接——刷新/轮换幂等，值不变形。
    M2：注入面与服务端生成面同锚校验前缀（可见 ASCII、≤32、无 CR/LF），非法即拒注入。
    """
    meta = _credential_meta(spec, key_ref)
    if spec.auth_type == "bearer":
        prefix = "Bearer "
    else:
        prefix = meta.prefix if meta is not None else ""
    _validated_prefix(prefix, key_ref)
    if not prefix:
        return value
    if value.lower().startswith(prefix.lower()):
        return value
    return prefix + value


def _validated_prefix(prefix: str, key_ref: str) -> str:
    """M2：前缀仅允许可见 ASCII（0x20–0x7E，排除 CR/LF 等控制字符）且长度 ≤32。

    与 §3.17 服务端生成面（B2-server）同锚；非法前缀拒绝注入请求头（fail-closed，
    不把畸形头值送进活实例）。
    """
    if len(prefix) > PREFIX_MAX_LENGTH or any(
            not 0x20 <= ord(char) <= 0x7E for char in prefix):
        raise ConnectorSecretError(
            CONNECTOR_MANIFEST_INVALID,
            f"凭证前缀非法（{key_ref.rsplit(':', 1)[-1]}）：仅允许可见 ASCII 且不超过 32 字符")
    return prefix


def runtime_headers(spec: ConnectorSpec, secret_fetch: SecretFetch | None) -> dict[str, str]:
    """http 运行时请求头（name→凭证值；§3.10 钥匙串取数；M5 可选键缺失即省略）。

    B2：值按声明前缀拼接一次（bearer 固定 ``Bearer ``）；值只存活于活实例运行时状态
    （官方 ``set_runtime_headers`` 不入 ``model_dump``/``.mcp`` 持久化），目录/日志零明文。
    """
    if secret_fetch is None or not spec.headers_key_refs:
        return {}
    required = required_key_refs(spec)
    headers: dict[str, str] = {}
    for name, ref in spec.headers_key_refs.items():
        try:
            headers[name] = prefixed_secret(spec, ref, secret_fetch(ref))
        except ConnectorSecretError as exc:
            # M2：声明前缀非法是清单缺陷，必填/可选一律 fail-closed（不静默跳过头）
            if exc.code == CONNECTOR_MANIFEST_INVALID:
                raise
            if ref in required:
                raise  # 必填缺失如实上抛（装配前校验已拦截；此处兜底不静默）
            continue  # 可选键未配置：省略该 header
        except Exception:
            if ref in required:
                raise  # 必填缺失如实上抛（装配前校验已拦截；此处兜底不静默）
            continue  # 可选键未配置：省略该 header
    return headers