"""运行时认证状态（Q12；US-CLI-52；§7.1.1）。"""

from __future__ import annotations

import os
import threading
from dataclasses import dataclass

KERNEL_AUTH_INVALID = "KERNEL_AUTH_INVALID"
KERNEL_AUTH_UNAVAILABLE = "KERNEL_AUTH_UNAVAILABLE"
GATEWAY_TOKEN_PLACEHOLDER = "uwork-runtime-gateway-token"
_MISSING = object()


class RuntimeAuthInvalid(ValueError):
    """认证更新载荷非法。"""


@dataclass(frozen=True)
class AuthSnapshot:
    login_token: str | None
    gateway_token: str | None
    revision: int


class RuntimeAuthState:
    """登录令牌与网关令牌唯一来源；双字段锁内原子更新。"""

    def __init__(self, login_token: str | None = None, gateway_token: str | None = None) -> None:
        self._lock = threading.Lock()
        self._login_token = login_token
        self._gateway_token = gateway_token
        self._revision = 0

    @classmethod
    def from_env(cls) -> RuntimeAuthState:
        login_token = os.environ.pop("UWORK_KERNEL_BEARER", None) or None
        gateway_token = os.environ.pop("UWORK_GATEWAY_TOKEN", None) or None
        return cls(login_token, gateway_token)

    def snapshot(self) -> AuthSnapshot:
        with self._lock:
            return AuthSnapshot(self._login_token, self._gateway_token, self._revision)

    def authorization(self) -> str | None:
        token = self.snapshot().login_token
        if not token:
            return None
        return token if " " in token else f"Bearer {token}"

    def update(
        self,
        login_token: str | None | object = _MISSING,
        gateway_token: str | None | object = _MISSING,
    ) -> int:
        values = (login_token, gateway_token)
        if all(value is _MISSING for value in values):
            raise RuntimeAuthInvalid(KERNEL_AUTH_INVALID)
        for value in values:
            if value is not _MISSING and (not isinstance(value, str) or not value.strip()):
                raise RuntimeAuthInvalid(KERNEL_AUTH_INVALID)
        with self._lock:
            if isinstance(login_token, str):
                self._login_token = login_token
            if isinstance(gateway_token, str):
                self._gateway_token = gateway_token
            self._revision += 1
            return self._revision


current = RuntimeAuthState.from_env()


def configure_auth(state: RuntimeAuthState) -> None:
    """换绑进程级当前态（装配时把应用持有的状态设为唯一真源）。

    消费方一律经模块属性按调用时读取，不在导入时快照——否则换绑只对
    持有快照的模块生效，网关模型仍读旧态。
    """
    global current
    current = state
