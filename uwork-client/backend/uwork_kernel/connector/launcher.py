"""spawn-env 间接层与统一启动器（§3.18；CLI shim 启动器 §3.20.7）。

连接器 stdio（2026-12-02）：装配面写启动器＋一次性 spawn 令牌＋短 TTL 内核票据，
启动器凭票据＋令牌换取自身 env；CLI managed-bin（2026-12-30）：shim 持作用域令牌、
无内核票据，经 ``/v1/cli-spawn-env`` 换取本 CLI 载荷；两模式共用启动器与载荷形状。

stdio spawn-env 间接层（§3.18；2026-12-02 拍板实施）。

``add_mcp`` 收到的 stdio 凭证值不得进入任何持久化面（数据根零明文红线），故 stdio
凭证一律经间接层注入（连接器声明 ``.mcp`` 已关闭持久化，stdio 由会话预热重建）。口径：

- 装配面为声明凭证的 stdio 连接器写**产品启动器**（``uwork-connector-launch``）＋
  ``capability_id``＋一次性 spawn 令牌（短 TTL、单次消费、绑定能力）＋短 TTL 内核票据；
  ``env`` 恒空——任何落盘面零凭证值；
- 启动器 spawn 时凭票据＋令牌调 ``POST /v1/connector-secrets/spawn-env`` 换取
  ``{command, args, env}`` 内存副本（令牌即消费），随后以该 env exec 真实命令，
  凭证只存活于子进程内存环境；
- 本模块＝启动器与 spawn-env 端点的单一可替换模块族（§3.2.2 适配器口径），
  例外：不触碰 ``agentscope.mcp``（配置构造仍归 connector_directory）。
"""

from __future__ import annotations

import argparse
import logging
import os
import secrets
import sys
import time
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path

import httpx

from uwork_kernel.connector.directory import ConnectorSpec
from uwork_kernel.platform.identity import sign_ticket
from uwork_kernel.platform.safe_log import safe_error_name

logger = logging.getLogger(__name__)

LAUNCHER_NAME = "uwork-connector-launch"
SPAWN_TOKEN_TTL_SECONDS = 120.0
# 内核票据只需覆盖「add_mcp 建连→启动器取数」窗口；过期即无害（.mcp 落盘面零长期凭据）
SPAWN_TICKET_TTL_SECONDS = 60
_EXCHANGE_TIMEOUT_SECONDS = 10.0


@dataclass
class SpawnGrant:
    """一次性 spawn 令牌登记（pending→consumed；过期视同拒绝）。"""

    capability_id: str
    expires_at: float
    consumed: bool = False


def _new_spawn_token() -> str:
    """生成 spawn 令牌：hex 字母表无 ``-``，首字符不会触发 argparse 选项歧义。"""
    return secrets.token_hex(32)


class SpawnTokenRegistry:
    """内核内存 spawn 令牌表（不落盘、不写日志；重放/过期一律拒）。"""

    def __init__(self, ttl_seconds: float = SPAWN_TOKEN_TTL_SECONDS,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._ttl = ttl_seconds
        self._clock = clock
        self._grants: dict[str, SpawnGrant] = {}
        self._cli_tokens: dict[str, str] = {}
        self._cli_scope_tokens: dict[str, str] = {}

    def issue(self, capability_id: str) -> str:
        token = _new_spawn_token()
        now = self._clock()
        self._prune(now)
        self._grants[token] = SpawnGrant(capability_id=capability_id,
                                         expires_at=now + self._ttl)
        return token

    def consume(self, token: str) -> str | None:
        """单次消费：pending 且未过期→返回 capability_id 并标记 consumed；否则 None。"""
        grant = self._grants.get(token)
        if grant is None or grant.consumed or self._clock() >= grant.expires_at:
            return None
        grant.consumed = True
        return grant.capability_id

    def revoke_capability(self, capability_id: str) -> int:
        doomed = [token for token, grant in self._grants.items()
                  if grant.capability_id == capability_id]
        for token in doomed:
            del self._grants[token]
        return len(doomed)

    def issue_cli(self, scope_id: str) -> str:
        """CLI 启动器作用域令牌（shim 持久存在可重复调用，按作用域复用直到撤销）。"""
        existing = self._cli_scope_tokens.get(scope_id)
        if existing is not None:
            return existing
        token = _new_spawn_token()
        self._cli_tokens[token] = scope_id
        self._cli_scope_tokens[scope_id] = token
        return token

    def resolve_cli(self, token: str) -> str | None:
        return self._cli_tokens.get(token)

    def sync_cli_scopes(self, scopes: Iterable[str]) -> None:
        """按当前有效 CLI 作用域撤销失效令牌（停用/卸载/缺凭证即失效）。"""
        active = set(scopes)
        for scope in list(self._cli_scope_tokens):
            if scope in active:
                continue
            token = self._cli_scope_tokens.pop(scope)
            self._cli_tokens.pop(token, None)

    def clear(self) -> None:
        self._grants.clear()
        self._cli_tokens.clear()
        self._cli_scope_tokens.clear()

    def _prune(self, now: float) -> None:
        """清理两倍 TTL 前的登记（更早的重放在此一律按未知拒绝，语义不变）。"""
        stale = [token for token, grant in self._grants.items()
                 if grant.expires_at + self._ttl < now]
        for token in stale:
            del self._grants[token]


class LauncherFactory:
    """装配面启动器命令构造：签发一次性令牌＋短 TTL 票据，不携带任何凭证值。"""

    def __init__(self, *, kernel_url: str, ticket_factory: Callable[[], str],
                 registry: SpawnTokenRegistry,
                 command: tuple[str, list[str]] | None = None) -> None:
        self.kernel_url = kernel_url
        self.registry = registry
        self._ticket_factory = ticket_factory
        self._command = command

    def override(self, spec: ConnectorSpec) -> tuple[str, list[str]] | None:
        """声明凭证的 stdio 连接器→启动器命令；无凭证返回 None（沿用真实 command）。"""
        if not (spec.env_key_refs or spec.headers_key_refs):
            return None
        command, base = self._command or launcher_command()
        token = self.registry.issue(spec.capability_id)
        # 选项一律用 --opt=value：令牌等值可能以 - 开头，空格分隔会被 argparse 当成新选项
        return command, [*base,
                         f"--kernel-url={self.kernel_url}",
                         f"--ticket={self._ticket_factory()}",
                         f"--capability-id={spec.capability_id}",
                         f"--spawn-token={token}"]


def build_indirection(
        *, secret: bytes, account_id: str,
        kernel_base_url: str | None) -> tuple[SpawnTokenRegistry, LauncherFactory | None]:
    """账号运行时装配面：令牌表＋启动器（未注内核地址＝不启用间接层，装配面 fail-closed）。"""
    registry = SpawnTokenRegistry()
    if kernel_base_url is None:
        return registry, None
    return registry, LauncherFactory(
        kernel_url=kernel_base_url,
        ticket_factory=lambda: sign_ticket(
            secret, account_id, ttl_seconds=SPAWN_TICKET_TTL_SECONDS),
        registry=registry)


def launcher_command() -> tuple[str, list[str]]:
    """产品启动器路径（随 venv 分发）；缺省回退同模块 ``-m`` 入口（语义相同）。"""
    script = Path(sys.executable).with_name(LAUNCHER_NAME)
    if not script.is_file():
        exe = Path(sys.executable).with_name(LAUNCHER_NAME + ".exe")
        script = exe if exe.is_file() else script
    if script.is_file():
        return str(script), []
    return sys.executable, ["-m", "uwork_kernel.connector.launcher"]


class SpawnEnvDenied(Exception):
    """spawn-env 取数拒绝（spec 不可用/凭证缺失）；message 不含凭证值。"""

    def __init__(self, message: str, *, code: str | None = None, status: int = 403) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.status = status


@dataclass(frozen=True)
class SpawnPlan:
    """spawn-env 换得的真实命令内存副本（仅存在本进程栈与子进程 env）。"""

    command: str
    args: list[str]
    env: dict[str, str]


class SpawnExchangeError(Exception):
    """取数失败（固定文案，绝不携带响应体或凭证）。"""


def fetch_spawn_env(*, kernel_url: str, spawn_token: str,
                    ticket: str | None = None,
                    transport: httpx.BaseTransport | None = None) -> SpawnPlan:
    """换取真实命令＋凭证 env 内存副本。

    连接器走内核票据＋一次性令牌（``/v1/connector-secrets/spawn-env``）；
    CLI 启动器走作用域令牌（``/v1/cli-spawn-env``，无内核票据，令牌已限作用域）。
    """
    if ticket is None:
        url = kernel_url.rstrip("/") + "/v1/cli-spawn-env"
        headers: dict[str, str] = {}
    else:
        url = kernel_url.rstrip("/") + "/v1/connector-secrets/spawn-env"
        headers = {"x-uwork-kernel-ticket": ticket}
    with httpx.Client(timeout=_EXCHANGE_TIMEOUT_SECONDS, trust_env=False,
                      transport=transport) as client:
        response = client.post(url, json={"spawn_token": spawn_token}, headers=headers)
    if response.status_code != 200:
        raise SpawnExchangeError(f"spawn-env 交换被拒绝（HTTP {response.status_code}）")
    data = response.json()
    command, args, env = data.get("command"), data.get("args"), data.get("env")
    if not isinstance(command, str) or not command \
            or not isinstance(args, list) or not isinstance(env, dict):
        raise SpawnExchangeError("spawn-env 响应非法")
    return SpawnPlan(command=command,
                     args=[str(item) for item in args],
                     env={str(key): str(value) for key, value in env.items()})


def exec_env(plan: SpawnPlan, base: Mapping[str, str] | None = None) -> dict[str, str]:
    """子进程环境：继承启动器环境并叠加交换得到的 env（凭证只存活于子进程内存）。"""
    source = os.environ if base is None else base
    env = dict(source)
    env.update(plan.env)
    return env


def main(argv: list[str] | None = None) -> int:
    """uwork-connector-launch 入口：换 env 后 exec 真实命令（不打印任何凭证）。

    调用方以 ``--opt=value`` 形式传选项值；spawn 令牌由 ``token_hex`` 签发（hex 字母表，
    首字符不会以 ``-`` 触发 argparse 选项歧义）。
    """
    parser = argparse.ArgumentParser(prog=LAUNCHER_NAME)
    parser.add_argument("--kernel-url", required=True)
    parser.add_argument("--ticket", default=None)
    parser.add_argument("--capability-id", default="")
    parser.add_argument("--spawn-token", required=True)
    parser.add_argument("--cli", action="store_true")
    parser.add_argument("extra_args", nargs=argparse.REMAINDER)
    args = parser.parse_args(argv)
    if not args.cli and not args.ticket:
        parser.error("--ticket 为连接器启动必需（--cli 模式除外）")
    try:
        plan = fetch_spawn_env(
            kernel_url=args.kernel_url,
            ticket=None if args.cli else args.ticket,
            spawn_token=args.spawn_token,
        )
    except (SpawnExchangeError, httpx.HTTPError, ValueError) as exc:
        logger.error("spawn-env.exchange_failed error=%s", safe_error_name(exc))
        return 2
    extra = list(args.extra_args)
    if extra[:1] == ["--"]:
        extra = extra[1:]
    # CLI 调用参数在前、声明默认参数在后（保持原 shim `"$@" '默认参数'` 语义）
    command_args = [plan.command, *(extra if args.cli else []), *plan.args]
    os.execvpe(plan.command, command_args, exec_env(plan))
    return 0  # 不可达（execvpe 成功后进程映像已替换）


if __name__ == "__main__":
    sys.exit(main())