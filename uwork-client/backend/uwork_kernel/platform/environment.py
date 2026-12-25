"""设备环境事实（时区与所在地）唯一真源：官方 InjectionConfig 的装配输入（ADR-041）。

- 时区由主进程推送：Electron ``Intl`` 是跨平台权威，Python 侧无可靠的 Windows 探测；
- 所在地经云端按调用方 IP 粗定位，取不到即缺省——不编造、不写「未知」占位、不保留陈旧值；
- 刷新只在本轮装配前按 TTL 触发，读路径永不阻塞。
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from agentscope.agent import InjectionConfig

from uwork_kernel.platform import runtime_auth
from uwork_kernel.platform.observability import trace_event_hooks

KERNEL_ENVIRONMENT_INVALID = "KERNEL_ENVIRONMENT_INVALID"

# 与官方 InjectionConfig.time_interval（0.5 小时）对齐：注入刷新周期不长于取数周期，
# 保证每次注入携带的所在地陈旧度不超过一个周期。
LOCATION_TTL_SECONDS = 1800.0
# 云端不可达时本轮装配最多多等这么久，随后按缺省注入。
FETCH_TIMEOUT_SECONDS = 2.0
_ENVIRONMENT_PATH = "/api/v1/me/environment"
_LOCATION_CAVEAT = "（按网络 IP 粗略推断，可能与实际不符；需要精确位置时请向用户确认）"


class EnvironmentInvalid(ValueError):
    """环境推送载荷非法。"""


@dataclass(frozen=True)
class EnvironmentSnapshot:
    timezone: str | None
    location: str | None


class EnvironmentState:
    """进程级环境事实；时区与所在地各自独立更新。"""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._lock = threading.Lock()
        self._clock = clock
        self._server_url = ""
        self._timezone: str | None = None
        self._location: str | None = None
        # 负无穷作初值：进程刚启动、单调时钟还很小的时候也必须判为「已过期」，
        # 否则第一轮会跳过取数。
        self._fetched_at = float("-inf")

    def configure(self, server_url: str) -> None:
        with self._lock:
            self._server_url = server_url

    def set_timezone(self, value: str) -> str:
        """只接受可解析的 IANA 时区名：官方解析失败会静默回落 UTC，这里先拦掉。"""
        if not value or len(value) > 64:
            raise EnvironmentInvalid(KERNEL_ENVIRONMENT_INVALID)
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError) as exc:
            raise EnvironmentInvalid(KERNEL_ENVIRONMENT_INVALID) from exc
        with self._lock:
            self._timezone = value
        return value

    def snapshot(self) -> EnvironmentSnapshot:
        with self._lock:
            return EnvironmentSnapshot(self._timezone, self._location)

    def server_url(self) -> str:
        with self._lock:
            return self._server_url

    def fresh(self) -> bool:
        with self._lock:
            return self._clock() - self._fetched_at < LOCATION_TTL_SECONDS

    def remember(self, location: str | None) -> None:
        """记录一次取数结果（含失败）：失败也盖时间戳，避免每轮装配重试拖慢。"""
        with self._lock:
            self._location = location
            self._fetched_at = self._clock()


current = EnvironmentState()


def configure_environment(server_url: str) -> None:
    current.configure(server_url)


def _location_text(payload: Any) -> str | None:
    if not isinstance(payload, dict):
        return None
    location = payload.get("location")
    if not isinstance(location, dict):
        return None
    parts = [
        value.strip()
        for key in ("country", "province", "city")
        if isinstance(value := location.get(key), str) and value.strip()
    ]
    if not parts:
        return None
    return "·".join(parts) + _LOCATION_CAVEAT


async def refresh_if_stale(transport: httpx.AsyncBaseTransport | None = None) -> None:
    """本轮装配前调用：TTL 内直接返回；取数失败即丢弃所在地。"""
    server_url = current.server_url()
    authorization = runtime_auth.current.authorization()
    if not server_url or authorization is None or current.fresh():
        return
    location: str | None = None
    try:
        async with httpx.AsyncClient(
            base_url=server_url,
            trust_env=False,
            timeout=FETCH_TIMEOUT_SECONDS,
            transport=transport,
            event_hooks=trace_event_hooks(),
        ) as client:
            response = await client.get(
                _ENVIRONMENT_PATH, headers={"Authorization": authorization}
            )
        if response.status_code == 200:
            location = _location_text(response.json())
    except (httpx.HTTPError, ValueError):
        location = None
    current.remember(location)


def build_injection_config() -> InjectionConfig:
    """官方注入配置：时区未知即整体停用（官方默认 UTC 会给出错误时间）。"""
    snapshot = current.snapshot()
    if snapshot.timezone is None:
        return InjectionConfig(inject_runtime_state=False)
    extra_fields = {"location": snapshot.location} if snapshot.location else {}
    return InjectionConfig(timezone=snapshot.timezone, extra_fields=extra_fields)
