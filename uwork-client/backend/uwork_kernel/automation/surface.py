"""官方调度面对产品关闭（§10.1）：`/schedule` 前缀一律 404。

官方 `SchedulerManager` 与 `/schedule` 路由仍随 `create_app` 挂载；本中间件在装配层
统一拦截，产品面与 Agent 都拿不到官方调度入口——定时任务只经
`business_automation_task_definition` 与 `/v1/automation` 端点创建（§10.10）。
"""

from __future__ import annotations

import json

from starlette.types import ASGIApp, Receive, Scope, Send

BLOCKED_PREFIX = "/schedule"


class ScheduleSurfaceBlocker:
    """ASGI 中间件：对 `/schedule` 及其子路径返回 404，不转发到官方路由。"""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not _is_schedule_path(scope.get("path", "")):
            await self.app(scope, receive, send)
            return
        await _send_not_found(send)


def _is_schedule_path(path: str) -> bool:
    return path == BLOCKED_PREFIX or path.startswith(BLOCKED_PREFIX + "/")


async def _send_not_found(send: Send) -> None:
    # 不回任何官方面信息：产品面按「不存在」处理，避免暴露调度接口形态。
    body = json.dumps({"detail": "未找到"}, ensure_ascii=False).encode("utf-8")
    await send(
        {
            "type": "http.response.start",
            "status": 404,
            "headers": [
                (b"content-type", b"application/json; charset=utf-8"),
                (b"content-length", str(len(body)).encode("ascii")),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})
