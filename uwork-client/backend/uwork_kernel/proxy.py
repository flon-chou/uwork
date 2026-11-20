"""控制面代理：/v1/auth/**、/v1/public/** → server /api/v1/**（架构 §2 控制面单通道）。

trust_env=False（本机代理环境变量不可信，F-8）；RFC 9457 错误体透传；
登录/注册成功回调创建账号目录并初始化本地双库（Task 3）。
"""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path

import httpx
from fastapi import APIRouter, Request, Response

_PROXY_HEADERS_EXCLUDED = frozenset(
    {"host", "content-length", "x-uwork-kernel-ticket", "x-user-id"}
)

ACCOUNT_READY_PATHS = frozenset({"/v1/auth/register/email", "/v1/auth/login/email"})


def build_proxy_router(
    server_url: str,
    transport: httpx.AsyncBaseTransport | None = None,
    on_account_ready: Callable[[str], None] | None = None,
) -> APIRouter:
    client = httpx.AsyncClient(base_url=server_url, trust_env=False, transport=transport)
    router = APIRouter()

    @router.api_route(
        "/v1/auth/{path:path}",
        methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    )
    @router.api_route(
        "/v1/public/{path:path}",
        methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    )
    @router.api_route("/v1/devices", methods=["POST"])
    async def proxy(request: Request, path: str = "") -> Response:
        upstream_path = "/api/v1" + request.url.path[len("/v1"):]
        body = await request.body()
        headers = {
            k: v
            for k, v in request.headers.items()
            if k.lower() not in _PROXY_HEADERS_EXCLUDED
        }
        try:
            upstream = await client.request(
                request.method,
                upstream_path,
                content=body,
                headers=headers,
                params=dict(request.query_params),
            )
        except httpx.HTTPError:
            # 上游不可达：代理产出 RFC 9457 错误体（不裸抛连接异常）
            return Response(
                content=json.dumps(
                    {
                        "title": "Bad Gateway",
                        "status": 502,
                        "detail": "服务连接失败，请稍后重试",
                    },
                    ensure_ascii=False,
                ),
                status_code=502,
                media_type="application/problem+json",
            )
        await _maybe_notify_account_ready(request.url.path, upstream, on_account_ready)
        content_type = upstream.headers.get("content-type", "application/json")
        return Response(
            content=upstream.content,
            status_code=upstream.status_code,
            media_type=content_type,
        )

    return router


async def _maybe_notify_account_ready(
    path: str,
    upstream: httpx.Response,
    on_account_ready: Callable[[str], None] | None,
) -> None:
    if on_account_ready is None or upstream.status_code != 200:
        return
    if path not in ACCOUNT_READY_PATHS:
        return
    try:
        payload = json.loads(upstream.content)
    except Exception:
        return
    account_id = payload.get("account_id") if isinstance(payload, dict) else None
    if isinstance(account_id, str) and account_id:
        on_account_ready(account_id)


def account_ready_hook(
    account_dir_of: Callable[[str], Path], init_databases: Callable[[Path], None]
) -> Callable[[str], None]:
    def hook(account_id: str) -> None:
        directory = account_dir_of(account_id)
        init_databases(directory)

    return hook
