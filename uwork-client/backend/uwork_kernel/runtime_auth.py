"""运行时认证状态与本地更新端点（Q12；US-CLI-52；§7.1.1）。"""

from __future__ import annotations

import os
import threading
from dataclasses import dataclass
from typing import Any

from fastapi import APIRouter, HTTPException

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
        return cls(os.environ.get("UWORK_KERNEL_BEARER") or None,
                   os.environ.get("UWORK_GATEWAY_TOKEN") or None)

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


runtime_auth = RuntimeAuthState.from_env()


def build_runtime_auth_router(state: RuntimeAuthState) -> APIRouter:
    router = APIRouter()

    @router.put("/v1/kernel/auth")
    async def update_auth(payload: dict[str, Any]) -> dict[str, int]:
        if set(payload) - {"login_token", "gateway_token"}:
            raise HTTPException(status_code=422, detail={"code": KERNEL_AUTH_INVALID})
        try:
            revision = state.update(payload.get("login_token", _MISSING),
                                    payload.get("gateway_token", _MISSING))
        except RuntimeAuthInvalid as exc:
            raise HTTPException(status_code=422, detail={"code": str(exc)}) from exc
        return {"revision": revision}

    return router
