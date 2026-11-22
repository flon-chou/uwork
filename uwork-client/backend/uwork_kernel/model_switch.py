"""会话中切换模型（T-c04；US-CLI-29；§8.13/§9.3 PATCH 例外）。

偏好不走 PATCH（§9.3），模型切换是唯一例外：经官方 ``PATCH /sessions/{id}``
部分更新（2.0.12 实证：``exclude_unset`` 语义——省略=保持不变，非整对象
替换四字段必填；运行中会话锁 409、合并后 ``SessionConfig.model_validate``
失败 422——P-10b 核证 2026-11-23）。产品约定回传 **完整** ChatModelConfig
（type/credential_id/model/parameters＋model_class 默认 ""）——与部分更新
语义兼容的安全超集。

- 失败不改本地状态（无中间写），界面显示「切换未生效」；
- 409 显示「待应用」不做自动重试（运行结束持久化期间会话锁仍被持有）；
- 422 属校验失败非在途冲突，不复用冲突重试分支；
- 下一轮开始前端以本端点回传的 ``effective`` 显示实际生效值。

实现走官方机制（不自研平行 PATCH）：同进程经 ASGI 转发到官方路由，票据
原样透传（TicketMiddleware 重放校验并注入 x-user-id）。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import httpx
from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field, ValidationError

SWITCH_STATUS_APPLIED = "applied"
SWITCH_STATUS_CONFLICT = "conflict"
SWITCH_STATUS_INVALID = "invalid"
SWITCH_STATUS_FAILED = "failed"
SWITCH_STATUS_NOT_FOUND = "not_found"

_MESSAGES = {
    SWITCH_STATUS_APPLIED: "切换成功，下一轮开始生效",
    SWITCH_STATUS_CONFLICT: "会话运行中：切换待应用（结束后需重新发起，不自动重试）",
    SWITCH_STATUS_INVALID: "配置校验失败：切换未生效（422，非在途冲突，不复用重试）",
    SWITCH_STATUS_FAILED: "切换未生效（本地状态未改变）",
    SWITCH_STATUS_NOT_FOUND: "会话或凭证不可见：切换未生效",
}


@dataclass(frozen=True)
class SwitchResult:
    """产品语义的切换结果（status＋面向界面的中文提示＋实际生效配置）。"""

    status: str
    http_status: int
    message: str
    effective: dict[str, Any] | None = None


class ChatModelConfigPayload(BaseModel):
    """完整聊天模型配置（四核心字段必填；model_class 缺省空串）。"""

    type: str
    credential_id: str
    model: str
    model_class: str = ""
    parameters: dict[str, Any] = Field(default_factory=dict)


class SwitchModelRequest(BaseModel):
    agent_id: str
    config: ChatModelConfigPayload


class SwitchModelResponse(BaseModel):
    status: str
    message: str
    effective: dict[str, Any] | None = None


def build_model_switch_router() -> APIRouter:
    """``PATCH /v1/sessions/{session_id}/model``（§8.13 登记；票据门后）。"""

    router = APIRouter()

    @router.patch("/v1/sessions/{session_id}/model")
    async def switch_model(session_id: str, request: Request) -> Response:
        # 手工解析＋校验：产品自身的 422 也走 invalid 分支语义（校验失败文案，
        # 不复用冲突重试）——不用全局异常处理器，避免影响官方端点 422 形制
        try:
            body = SwitchModelRequest.model_validate(await request.json())
        except ValidationError:
            return _json_result(
                SwitchResult(
                    status=SWITCH_STATUS_INVALID,
                    http_status=422,
                    message=_MESSAGES[SWITCH_STATUS_INVALID],
                )
            )
        result = await forward_switch(
            request.app,
            session_id,
            body.agent_id,
            body.config,
            # 票据原样透传：内部转发同样过 TicketMiddleware（重放校验并注入
            # x-user-id）；已验证主体的 x-user-id 一并带上（双保险）
            ticket=request.headers.get("x-uwork-kernel-ticket"),
            user_id=request.headers.get("x-user-id"),
        )
        return _json_result(result)

    return router


def _json_result(result: SwitchResult) -> Response:
    from fastapi.responses import JSONResponse

    return JSONResponse(
        status_code=result.http_status,
        content=SwitchModelResponse(
            status=result.status, message=result.message, effective=result.effective
        ).model_dump(),
    )


async def forward_switch(
    app: Any,
    session_id: str,
    agent_id: str,
    config: ChatModelConfigPayload,
    ticket: str | None = None,
    user_id: str | None = None,
) -> SwitchResult:
    """经官方 PATCH 转发完整配置并映射四分支（200/409/422/其他）。"""
    payload = {
        "chat_model_config": {
            "type": config.type,
            "credential_id": config.credential_id,
            "model": config.model,
            "model_class": config.model_class,
            "parameters": config.parameters,
        }
    }
    headers: dict[str, str] = {}
    if ticket:
        headers["x-uwork-kernel-ticket"] = ticket
    if user_id:
        headers["x-user-id"] = user_id
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://kernel", trust_env=False
    ) as client:
        response = await client.patch(
            f"/sessions/{session_id}",
            params={"agent_id": agent_id},
            json=payload,
            headers=headers,
        )
    if response.status_code == 200:
        record = response.json()
        effective = (record.get("config") or {}).get("chat_model_config")
        return SwitchResult(
            status=SWITCH_STATUS_APPLIED,
            http_status=200,
            message=_MESSAGES[SWITCH_STATUS_APPLIED],
            effective=effective,
        )
    if response.status_code == 409:
        return SwitchResult(
            status=SWITCH_STATUS_CONFLICT,
            http_status=409,
            message=_MESSAGES[SWITCH_STATUS_CONFLICT],
        )
    if response.status_code == 422:
        return SwitchResult(
            status=SWITCH_STATUS_INVALID,
            http_status=422,
            message=_MESSAGES[SWITCH_STATUS_INVALID],
        )
    if response.status_code == 404:
        return SwitchResult(
            status=SWITCH_STATUS_NOT_FOUND,
            http_status=404,
            message=_MESSAGES[SWITCH_STATUS_NOT_FOUND],
        )
    return SwitchResult(
        status=SWITCH_STATUS_FAILED,
        http_status=502,
        message=_MESSAGES[SWITCH_STATUS_FAILED],
    )
