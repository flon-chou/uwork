"""stdio spawn-env 间接层（§3.18；2026-12-02 拍板实施）。

官方 ``add_mcp`` 会把 ``StdioMCPConfig.env`` 写入工作区 ``.mcp``（数据根），与 §1.4
零明文红线冲突，故 stdio 凭证不得经官方 env 面持久化。间接层口径：

- 装配面为声明凭证的 stdio 连接器写**产品启动器**（``uwork-connector-launch``）＋
  ``capability_id``＋一次性 spawn 令牌（短 TTL、单次消费、绑定能力）＋短 TTL 内核票据；
  ``env`` 恒空——``.mcp`` 零凭证值；
- 启动器 spawn 时凭票据＋令牌调 ``POST /v1/connector-secrets/spawn-env`` 换取
  ``{command, args, env}`` 内存副本（令牌即消费），随后以该 env exec 真实命令，
  凭证只存活于子进程内存环境；
- 本模块＝启动器与 spawn-env 端点的单一可替换模块族（§3.2.2 适配器口径），
  例外：不触碰 ``agentscope.mcp``（配置构造仍归 connector_directory）。
"""

from __future__ import annotations

import argparse
import os
import secrets
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.connector_directory import ConnectorSpec
from uwork_kernel.identity import sign_ticket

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


class SpawnTokenRegistry:
    """内核内存 spawn 令牌表（不落盘、不写日志；重放/过期一律拒）。"""

    def __init__(self, ttl_seconds: float = SPAWN_TOKEN_TTL_SECONDS,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._ttl = ttl_seconds
        self._clock = clock
        self._grants: dict[str, SpawnGrant] = {}

    def issue(self, capability_id: str) -> str:
        token = secrets.token_urlsafe(32)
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

    def clear(self) -> None:
        self._grants.clear()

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
        command, base = self._command or _launcher_command()
        token = self.registry.issue(spec.capability_id)
        return command, [*base,
                         "--kernel-url", self.kernel_url,
                         "--ticket", self._ticket_factory(),
                         "--capability-id", spec.capability_id,
                         "--spawn-token", token]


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


def _launcher_command() -> tuple[str, list[str]]:
    """产品启动器路径（随 venv 分发）；缺省回退同模块 ``-m`` 入口（语义相同）。"""
    script = Path(sys.executable).with_name(LAUNCHER_NAME)
    if not script.is_file():
        exe = Path(sys.executable).with_name(LAUNCHER_NAME + ".exe")
        script = exe if exe.is_file() else script
    if script.is_file():
        return str(script), []
    return sys.executable, ["-m", "uwork_kernel.connector_launcher"]


class SpawnEnvDenied(Exception):
    """spawn-env 取数拒绝（spec 不可用/凭证缺失）；message 不含凭证值。"""

    def __init__(self, message: str, *, code: str | None = None, status: int = 403) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.status = status


class SpawnEnvRequest(BaseModel):
    spawn_token: str = ""


def build_spawn_env_router(
        registry: SpawnTokenRegistry,
        *, spawn_payload: Callable[[str], dict[str, object]]) -> APIRouter:
    """启动器取数端点（票据门由壳层中间件统一收口；令牌消费即失效）。"""
    router = APIRouter()

    @router.post("/v1/connector-secrets/spawn-env")
    def spawn_env(payload: SpawnEnvRequest) -> dict[str, object]:
        capability_id = registry.consume(payload.spawn_token)
        if capability_id is None:
            raise HTTPException(
                status_code=403, detail={"message": "spawn 令牌无效、已消费或已过期"})
        try:
            return spawn_payload(capability_id)
        except SpawnEnvDenied as exc:
            detail: dict[str, object] = {"message": exc.message}
            if exc.code is not None:
                detail["code"] = exc.code
            raise HTTPException(status_code=exc.status, detail=detail) from exc

    return router


@dataclass(frozen=True)
class SpawnPlan:
    """spawn-env 换得的真实命令内存副本（仅存在本进程栈与子进程 env）。"""

    command: str
    args: list[str]
    env: dict[str, str]


class SpawnExchangeError(Exception):
    """取数失败（固定文案，绝不携带响应体或凭证）。"""


def fetch_spawn_env(*, kernel_url: str, ticket: str, spawn_token: str,
                    transport: httpx.BaseTransport | None = None) -> SpawnPlan:
    url = kernel_url.rstrip("/") + "/v1/connector-secrets/spawn-env"
    with httpx.Client(timeout=_EXCHANGE_TIMEOUT_SECONDS, trust_env=False,
                      transport=transport) as client:
        response = client.post(url, json={"spawn_token": spawn_token},
                               headers={"x-uwork-kernel-ticket": ticket})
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


def main(argv: list[str] | None = None) -> int:
    """uwork-connector-launch 入口：换 env 后 exec 真实命令（不打印任何凭证）。"""
    parser = argparse.ArgumentParser(prog=LAUNCHER_NAME)
    parser.add_argument("--kernel-url", required=True)
    parser.add_argument("--ticket", required=True)
    parser.add_argument("--capability-id", required=True)
    parser.add_argument("--spawn-token", required=True)
    args = parser.parse_args(argv)
    try:
        plan = fetch_spawn_env(kernel_url=args.kernel_url, ticket=args.ticket,
                               spawn_token=args.spawn_token)
    except (SpawnExchangeError, httpx.HTTPError, ValueError) as exc:
        print(f"{LAUNCHER_NAME}: {exc}", file=sys.stderr)
        return 2
    # 子进程继承启动器默认环境（MCP 白名单）并叠加凭证；凭证不出本进程树
    os.execvpe(plan.command, [plan.command, *plan.args], {**os.environ, **plan.env})
    return 0  # 不可达（execvpe 成功后进程映像已替换）


if __name__ == "__main__":
    sys.exit(main())