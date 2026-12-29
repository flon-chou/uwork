"""内核票据签发/校验；验签后注入 x-user-id 并剥离入站明文头。"""

from __future__ import annotations

import base64
import hashlib
import hmac
import time

from fastapi.middleware import Middleware
from starlette.types import ASGIApp, Receive, Scope, Send

_TICKET_HEADER = "x-uwork-kernel-ticket"
_USER_HEADER = b"x-user-id"

DEFAULT_OPEN_PREFIXES = ("/v1/auth", "/v1/public", "/v1/cli-spawn-env")


def sign_ticket(secret: bytes, account_id: str, ttl_seconds: int = 300) -> str:
    subject = base64.b64encode(account_id.encode("utf-8")).decode("ascii")
    expiry = str(int(time.time()) + ttl_seconds)
    payload = f"{subject}.{expiry}"
    signature = hmac.new(secret, payload.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{payload}.{signature}"


def verify_ticket(secret: bytes, ticket: str | None) -> str | None:
    if not ticket:
        return None
    parts = ticket.split(".")
    if len(parts) != 3:
        return None
    subject, expiry, signature = parts
    payload = f"{subject}.{expiry}"
    expected = hmac.new(secret, payload.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, signature):
        return None
    if not expiry.isdigit() or int(expiry) < time.time():
        return None
    try:
        return base64.b64decode(subject, validate=True).decode("utf-8")
    except Exception:
        return None


class TicketMiddleware:
    """票据门：账号运行时校验主体，引导运行时封锁官方业务面。"""

    def __init__(
        self,
        app: ASGIApp,
        secret: bytes,
        open_prefixes: tuple[str, ...] = DEFAULT_OPEN_PREFIXES,
        expected_account: str | None = None,
        official_blocked: bool = False,
    ) -> None:
        self.app = app
        self.secret = secret
        self.open_prefixes = tuple(open_prefixes)
        self.expected_account = expected_account
        self.official_blocked = official_blocked

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = list(scope.get("headers", []))
        scope["headers"] = [(k, v) for k, v in headers if k.lower() != _USER_HEADER]
        path = scope.get("path", "")
        if not path.startswith(self.open_prefixes):
            if self.official_blocked and not (
                path.startswith(("/v1/device", "/v1/devices")) or path == "/health"
            ):
                # 引导运行时：官方业务执行面不开放（§3.2）；/health 探针与设备通道可用
                await _send_unauthorized(send)
                return
            ticket = None
            for key, value in headers:
                if key.lower() == _TICKET_HEADER.encode("ascii"):
                    ticket = value.decode("latin-1")
                    break
            account_id = verify_ticket(self.secret, ticket)
            if account_id is None:
                await _send_unauthorized(send)
                return
            if (
                self.expected_account is not None
                and account_id != self.expected_account
            ):
                # 账号运行时：他账号票据一律拒绝（官方业务面与设备透传面同样绑定，§3.2）
                await _send_unauthorized(send)
                return
            scope["headers"].append((_USER_HEADER, account_id.encode("utf-8")))
        await self.app(scope, receive, send)


async def _send_unauthorized(send: Send) -> None:
    import json

    body = json.dumps(
        {"title": "Unauthorized", "status": 401, "detail": "缺少有效内核票据"},
        ensure_ascii=False,
    ).encode("utf-8")
    await send(
        {
            "type": "http.response.start",
            "status": 401,
            "headers": [
                (b"content-type", b"application/json; charset=utf-8"),
                (b"content-length", str(len(body)).encode("ascii")),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})


def ticket_middleware_entry(
    secret: bytes, expected_account: str | None = None
) -> Middleware:
    """引导运行时（expected_account=None）同时封锁官方业务执行面（§3.2）。"""
    return Middleware(
        TicketMiddleware,
        secret=secret,
        expected_account=expected_account,
        official_blocked=expected_account is None,
    )
