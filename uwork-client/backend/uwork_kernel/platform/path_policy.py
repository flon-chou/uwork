"""单源路径策略（聊天窗口重设计 Task 7；设计 §13.1/§13.3，软件设计 §8.5/§11.6）。

唯一真源：space_policy 读黑名单预置与附件域策略共用本模块常量与判定函数，
不再各持一份敏感路径/数据根派生清单。

- ``canonical_file``：realpath+lstat 归一（设计 §13.1「main realpath+lstat」的
  内核同源实现）；目录本体或 symlink→目录 ``is_directory``（directory_detected，
  引导绑定空间）；不存在抛 ``FileNotFoundError``。
- ``file_identity``：canonical path＋device＋inode＋size/mtime_ns（§7.3 契约），
  登记与重验（send/validate/grant consume）共用同一格式。
- ``hard_denied``：敏感路径＋数据根派生禁区＋``*.pem``（§8.5/§13.3，任何确认
  不可覆盖）；``read_deny_patterns`` 供 space_policy 官方规则实例化。
- ``classify_file``：hard deny 优先，执行根内 ALLOW、根外 ASK（ask_outside_roots）。
- ``policy_version``：策略材料派生整型（变化即失效既有 grant 绑定，§13.2/§13.4）。
- ``normalize_network_url``：preview_network URL 规范化＋协议白名单＋DNS 解析后
  拒绝 loopback/private/link-local（§13.4）。抓取在 main（§4 分工），内核只做
  签发侧 URL 校验与 hash 绑定；消费侧以同串 hash 绑定校验（非签发 URL 一律
  TARGET_MISMATCH）。
"""

from __future__ import annotations

import fnmatch
import hashlib
import ipaddress
import json
import os
import re
import socket
import stat as stat_module
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from agentscope.permission import PermissionBehavior

from uwork_kernel.platform import runtime_paths

# ---------------------------------------------------------------------------
# 策略常量（单源；space_policy 官方规则与附件域共用，§8.5 语义唯一处）
# ---------------------------------------------------------------------------

# 文件路径硬 deny（fnmatch 的 * 跨分隔符；目录本体形态供 Grep/Glob 命中搜索根）
SENSITIVE_FILE_DENY_PATTERNS: tuple[str, ...] = (
    "*/.ssh/*",
    "*/.ssh",
    "*/.aws/*",
    "*/.aws",
    "*/.gnupg/*",
    "*/.gnupg",
    "*/.config/gcloud/*",
    "*/.config/gcloud",
    "*/Library/Keychains/*",
    "*/Library/Keychains",
    "*.p12",
    "*id_rsa*",
    "*.pem",
)
# Bash 子串硬 deny（§8.5；platform.db/engine.db＝2026-12-01 五轮反馈安全项：
# 防模型经 Bash sqlite3 dump 账号库旁路附件可见性门）
BASH_SUBSTRING_DENY: tuple[str, ...] = (
    ".ssh",
    ".aws",
    "id_rsa",
    "Keychains",
    "platform.db",
    "engine.db",
    "personal-preference.json",
)
# Glob 名称搜索 ask（US-CLI-14 样本 6 用户确认语义；不覆盖其他硬 deny）
GLOB_ASK_PATTERNS: tuple[str, ...] = ("*.pem",)


def data_root_deny_patterns(data_root: Path) -> list[str]:
    """数据根派生禁区（§8.5）：能力目录两级、账号能力目录、记忆根、账号 DB、个人偏好。

    账号 DB 两条为 2026-12-01 五轮反馈安全项：`accounts/*/platform.db*`、
    `accounts/*/engine.db*`（含 -wal/-shm）hard deny，防模型经 Read 直读
    账号库（附件可见性门旁路，engine.db 实证）；allow 规则不可覆盖。
    个人偏好文件与同目录临时文件（§11.19）同属受保护账号元数据。
    """
    accounts_root = runtime_paths.accounts_root()
    capabilities = data_root / "capabilities"
    managed_bin = data_root / "managed-bin"
    return [
        str(capabilities) + "/*",
        str(capabilities),
        str(managed_bin) + "/*",
        str(managed_bin),
        str(accounts_root / "*/capabilities/*"),
        str(accounts_root / "*/capabilities"),
        str(accounts_root / "*/memory/*"),
        str(accounts_root / "*/memory"),
        str(accounts_root / "*/platform.db*"),
        str(accounts_root / "*/engine.db*"),
        str(accounts_root / "*/personal-preference.json"),
        str(accounts_root / "*/.personal-preference.json.*"),
    ]


def read_deny_patterns(data_root: Path) -> list[str]:
    """读黑名单路径模式全量（静态敏感路径＋数据根派生）。"""
    return [*SENSITIVE_FILE_DENY_PATTERNS, *data_root_deny_patterns(data_root)]


def hard_denied(path: str, data_root: Path | None = None) -> bool:
    """结构性硬拒判定（§13.3：hard deny 任何确认不可覆盖，含 ``*.pem``）。"""
    normalized = os.path.realpath(path)
    for pattern in read_deny_patterns(data_root or runtime_paths.data_root()):
        if fnmatch.fnmatch(normalized, pattern):
            return True
    return False


def policy_version() -> int:
    """策略版本（静态材料派生；材料变化即版本变化，grant 绑定随之失效）。"""
    materials = "\x1f".join(
        [*SENSITIVE_FILE_DENY_PATTERNS, *BASH_SUBSTRING_DENY, *GLOB_ASK_PATTERNS]
    )
    return int(hashlib.sha256(materials.encode("utf-8")).hexdigest()[:8], 16)


# ---------------------------------------------------------------------------
# 文件归一与身份
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class CanonicalFile:
    """realpath+lstat 归一结果（§13.1）。"""

    raw_path: str
    real_path: str
    stat: os.stat_result
    size: int
    is_regular: bool
    is_directory: bool  # 目录本体或 symlink→目录（directory_detected）


def canonical_file(raw_path: str) -> CanonicalFile:
    """路径归一：不存在抛 ``FileNotFoundError``；空路径同样视为不存在。"""
    if not raw_path.strip():
        raise FileNotFoundError(raw_path)
    resolved = Path(raw_path).resolve(strict=True)
    info = resolved.lstat()
    return CanonicalFile(
        raw_path=raw_path,
        real_path=str(resolved),
        stat=info,
        size=info.st_size,
        is_regular=stat_module.S_ISREG(info.st_mode),
        is_directory=stat_module.S_ISDIR(info.st_mode),
    )


def file_identity(canonical_path: str, device_id: str, info: os.stat_result) -> str:
    """file_identity 契约（§7.3）：canonical path＋device＋inode＋size/mtime_ns。"""
    return f"{canonical_path}:{device_id}:{info.st_ino}:{info.st_size}:{info.st_mtime_ns}"


# ---------------------------------------------------------------------------
# 附件域分类与 preview_network URL 校验
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class PolicyDecision:
    """路径策略判定（hard deny 优先于 ask_outside_roots）。"""

    behavior: PermissionBehavior
    reason: str


def classify_file(
    path: str,
    *,
    execution_roots: list[Path],
    data_root: Path | None = None,
    operation: str = "attachment",
) -> PolicyDecision:
    """附件域判定：hard deny→DENY；执行根内→ALLOW；根外→ASK。"""
    if hard_denied(path, data_root):
        return PolicyDecision(PermissionBehavior.DENY, f"hard-deny:{operation}")
    normalized = os.path.realpath(path)
    for root in execution_roots:
        try:
            Path(normalized).relative_to(Path(root).resolve())
            return PolicyDecision(PermissionBehavior.ALLOW, f"inside-root:{operation}")
        except ValueError:
            continue
    return PolicyDecision(PermissionBehavior.ASK, f"outside-roots:{operation}")


class NetworkDenied(Exception):
    """preview_network 目标未过签发校验（§13.4；映射 ATTACHMENT_NETWORK_DENIED）。"""


UrlResolver = Callable[[str], list[str]]


def system_resolve(host: str) -> list[str]:
    """系统 DNS 解析（测试经注入 resolver 替换，保持离线确定性）。"""
    addresses: list[str] = []
    for info in socket.getaddrinfo(host, None):
        address = info[4][0]
        if isinstance(address, str):
            addresses.append(address)
    return addresses


def canonical_url(url: str) -> str:
    """URL 规范化（scheme/host 小写、去默认端口与 fragment、空路径补 /）。"""
    parts = urlsplit(url)
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        raise NetworkDenied(f"非 http/https 目标：{url}")
    try:
        port = parts.port
    except ValueError as exc:
        raise NetworkDenied(f"端口非法：{url}") from exc
    scheme = parts.scheme.lower()
    host = parts.hostname.lower()
    host_text = f"[{host}]" if ":" in host else host
    default = (scheme == "http" and port == 80) or (scheme == "https" and port == 443)
    port_text = "" if port is None or default else f":{port}"
    path = parts.path or "/"
    query = f"?{parts.query}" if parts.query else ""
    return f"{scheme}://{host_text}{port_text}{path}{query}"


def assert_public_host(host: str, resolve: UrlResolver | None = None) -> None:
    """DNS 解析后拒绝 loopback/private/link-local/未指定地址（§13.4）。"""
    try:
        addresses = (resolve or system_resolve)(host)
    except OSError as exc:
        raise NetworkDenied(f"解析失败：{host}") from exc
    for address in addresses:
        ip = ipaddress.ip_address(address.split("%", 1)[0])
        if ip.is_loopback or ip.is_private or ip.is_link_local or ip.is_unspecified:
            raise NetworkDenied(f"命中私网/保留地址：{host} -> {address}")


def normalize_network_url(url: str, *, resolve: UrlResolver | None = None) -> str:
    """preview_network 签发校验全流程：规范化＋协议白名单＋私网判定。"""
    normalized = canonical_url(url)
    host = urlsplit(url).hostname or ""
    assert_public_host(host, resolve)
    return normalized


class PathPolicy:
    """附件域策略组合根（§13.3）：单源判定＋执行根 ask 收窄＋URL 签发校验。

    ``PathPolicy``/``PolicyDecision`` 即附件服务的默认策略实现；协议面
    （classify/hard_denied/version/normalize_network_url）见附件服务。
    """

    def __init__(
        self,
        *,
        execution_root: Path | None = None,
        folder_paths: Sequence[str] = (),
        data_root: Path | None = None,
        url_resolver: UrlResolver | None = None,
    ) -> None:
        roots: list[Path] = []
        if execution_root is not None:
            roots.append(execution_root)
        roots.extend(Path(p) for p in folder_paths)
        self._roots = roots
        self._data_root = data_root
        self._url_resolver = url_resolver or system_resolve

    def classify(self, path: str, *, operation: str) -> PolicyDecision:
        return classify_file(
            path, execution_roots=self._roots, data_root=self._data_root, operation=operation
        )

    def hard_denied(self, path: str) -> bool:
        return hard_denied(path, self._data_root)

    def version(self) -> int:
        return policy_version()

    def normalize_network_url(self, url: str) -> str:
        return normalize_network_url(url, resolve=self._url_resolver)


def registered_cli_bins(data_root: Path | None = None) -> tuple[str, ...]:
    """managed-bin 注册表快照中的 CLI bin 精确路径（无快照/坏快照=空，保守无豁免）。"""
    root = data_root or runtime_paths.data_root()
    manifest = root / "managed-bin" / "registry.json"
    try:
        raw: Any = json.loads(manifest.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return ()
    entries = raw.get("entries") if isinstance(raw, dict) else None
    if not isinstance(entries, list):
        return ()
    bins: list[str] = []
    for item in entries:
        if not isinstance(item, dict):
            continue
        bin_path = item.get("bin_path")
        if isinstance(bin_path, str) and bin_path and os.path.isabs(bin_path):
            bins.append(os.path.realpath(bin_path))
    return tuple(sorted(set(bins)))


def executable_allowed(
    path: str,
    data_root: Path | None = None,
    *,
    registered_bins: Sequence[str] | None = None,
) -> bool:
    """执行面判定：仅登记 CLI bin 的 realpath 精确命中豁免 capabilities 硬拒树。

    不做 ``capabilities`` 子串全豁免；``hard_denied`` 用于读/写工具的口径不变。
    """
    root = data_root or runtime_paths.data_root()
    normalized = os.path.realpath(path)
    bins = (
        registered_cli_bins(root)
        if registered_bins is None
        else tuple(os.path.realpath(item) for item in registered_bins)
    )
    if normalized in bins:
        return True
    return not hard_denied(path, root)


_SHELL_TOKEN_RE = re.compile(r'''"([^"]*)"|'([^']*)'|([^\s;&|<>()]+)''')


def bash_execution_denied(
    command: str, *, cwd: str = "", data_root: Path | None = None
) -> str | None:
    """Bash/PowerShell 执行面门：路径 token 命中硬拒树须经 executable_allowed 精确豁免。"""
    root = data_root or runtime_paths.data_root()
    for match in _SHELL_TOKEN_RE.finditer(command):
        token = next((group for group in match.groups() if group), "")
        if not token:
            continue
        values = [token]
        if "=" in token:
            values.append(token.split("=", 1)[1])
        for value in values:
            if not value or "/" not in value or "://" in value:
                continue
            expanded = os.path.expanduser(value)
            candidates: list[str] = []
            if os.path.isabs(expanded):
                candidates.append(expanded)
            else:
                if cwd:
                    candidates.append(os.path.join(cwd, expanded))
                candidates.append(os.path.join(str(root), expanded.removeprefix("./")))
            for candidate in candidates:
                if hard_denied(candidate, root) and not executable_allowed(candidate, root):
                    return "Bash 执行路径命中策略保护范围，未登记可执行文件不可执行"
    return None
