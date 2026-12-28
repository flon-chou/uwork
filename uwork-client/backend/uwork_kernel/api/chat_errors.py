"""聊天域薄路由错误映射与载荷解析（§8.14 登记）。

发送链路域错误统一收敛于此：空间域/模型域/官方调用失败/载荷与不存在均转带 `code`
的 HTTP 响应；未知异常不在此吞掉（交应用级 HTTP 异常处理器记安全诊断并按 500 返回）。
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from fastapi import HTTPException, Request
from pydantic import BaseModel, ValidationError

from uwork_kernel.attachment.store import AttachmentStoreError
from uwork_kernel.capability.hooks_runtime import HooksDeniedError
from uwork_kernel.capability.references import ReferenceError
from uwork_kernel.dispatch.branch import (
    CHAT_BRANCH_TARGET_INVALID,
    ChatBranchRejected,
)
from uwork_kernel.dispatch.edit import ChatEditRejected
from uwork_kernel.dispatch.send import SendPayloadConflict, SendPayloadInvalid
from uwork_kernel.hitl.mode import (
    PERMISSION_MODE_CONFLICT,
    PERMISSION_MODE_FAILED,
    PERMISSION_MODE_INVALID,
    PermissionModeApplyError,
    PermissionModeResult,
)
from uwork_kernel.model.config import ModelConfigUnavailable, model_config_http_error
from uwork_kernel.platform.errors import SPACE_SESSION_UNBOUND, error_to_http
from uwork_kernel.space.crud import STATUS_BY_CODE as SPACE_STATUS_BY_CODE
from uwork_kernel.space.crud import SpaceError
from uwork_kernel.space.folders import FOLDER_STATUS_BY_CODE
from uwork_kernel.transport.client import OfficialClientError

# 聊天域发送链路错误码（§8.14 唯一登记）
CHAT_DISPATCH_INVALID = "CHAT_DISPATCH_INVALID"
CHAT_OFFICIAL_UNAVAILABLE = "CHAT_OFFICIAL_UNAVAILABLE"
CHAT_NOT_FOUND = "CHAT_NOT_FOUND"

_SPACE_STATUS_BY_CODE = SPACE_STATUS_BY_CODE | FOLDER_STATUS_BY_CODE


async def parse_request[ModelT: BaseModel](
    request: Request, model: type[ModelT], *, code: str | None = None
) -> ModelT:
    try:
        payload: Any = await request.json()
    except ValueError:
        payload = None  # 空body/非法 JSON 统一走载荷校验失败（422）
    try:
        return model.model_validate(payload)
    except ValidationError as exc:
        detail: dict[str, object] = {
            "message": f"{model.__name__} 载荷校验失败（{exc.error_count()} 处）"
        }
        if code is not None:
            detail["code"] = code
        raise HTTPException(422, detail=detail) from exc


async def mapped[T](operation: Callable[[], Awaitable[T]]) -> T:
    """发送链路统一错误映射入口（§8.14）：域错误一律转带 code 的 HTTP 响应。"""
    try:
        return await operation()
    except (
        ChatBranchRejected, ChatEditRejected, ReferenceError, HooksDeniedError,
        SendPayloadConflict, SendPayloadInvalid, AttachmentStoreError,
        PermissionModeApplyError, SpaceError, ModelConfigUnavailable,
        OfficialClientError, LookupError,
    ) as exc:
        raise chat_http_error(exc) from exc


def chat_http_error(exc: Exception) -> HTTPException:
    """发送/编辑/对账域错误 → HTTP（空间域/模型域/官方调用失败均带已登记码）。"""
    if isinstance(exc, ChatBranchRejected):
        status = 422 if exc.code == CHAT_BRANCH_TARGET_INVALID else 409
        return HTTPException(status, detail={"code": exc.code, "message": exc.message})
    if isinstance(exc, ChatEditRejected):
        return HTTPException(409, detail={"code": exc.code, "message": exc.message})
    if isinstance(exc, ReferenceError):
        status = 422 if exc.code == "CAPABILITY_REFERENCE_INVALID" else 409
        return HTTPException(status, detail={"code": exc.code, "message": exc.message})
    if isinstance(exc, HooksDeniedError):
        return HTTPException(403, detail={"code": exc.code, "message": exc.message})
    if isinstance(exc, SendPayloadConflict):
        return HTTPException(
            409, detail={"code": "CHAT_DISPATCH_CONFLICT", "message": str(exc)}
        )
    if isinstance(exc, SendPayloadInvalid):
        return HTTPException(
            422, detail={"code": CHAT_DISPATCH_INVALID, "message": str(exc)}
        )
    if isinstance(exc, AttachmentStoreError):
        status = 409 if exc.code == "ATTACHMENT_LIMIT" else 422
        return HTTPException(status, detail={"code": exc.code, "message": exc.message})
    if isinstance(exc, PermissionModeApplyError):
        return HTTPException(exc.status_code, detail={"code": exc.code, "message": str(exc)})
    if isinstance(exc, SpaceError):
        return error_to_http(exc, _SPACE_STATUS_BY_CODE)
    if isinstance(exc, ModelConfigUnavailable):
        return model_config_http_error(exc)
    if isinstance(exc, OfficialClientError):
        return official_http(exc)
    return not_found()


def official_http(exc: OfficialClientError) -> HTTPException:
    """官方调用失败映射：404 同形不泄露；其余按上游不可用 502。"""
    if exc.status_code == 404:
        return not_found()
    return HTTPException(
        502, detail={"code": CHAT_OFFICIAL_UNAVAILABLE, "message": str(exc)}
    )


def permission_mode_http(result: PermissionModeResult) -> HTTPException:
    """权限档五态 → HTTP（kernel 既有 detail={code,message} 风格）。"""
    mapping: dict[str, Callable[[], HTTPException]] = {
        "invalid": lambda: HTTPException(
            422, detail={"code": PERMISSION_MODE_INVALID, "message": result.message}
        ),
        "not_found": not_found,
        "unbound": lambda: HTTPException(
            409, detail={"code": SPACE_SESSION_UNBOUND, "message": result.message}
        ),
        "conflict": lambda: HTTPException(
            409, detail={"code": PERMISSION_MODE_CONFLICT, "message": result.message}
        ),
        "failed": lambda: HTTPException(
            502, detail={"code": PERMISSION_MODE_FAILED, "message": result.message}
        ),
    }
    builder = mapping.get(result.status)
    if builder is None:  # 未知状态按 failed 收口，不静默 200
        return HTTPException(
            502, detail={"code": PERMISSION_MODE_FAILED, "message": result.message}
        )
    return builder()


def not_found() -> HTTPException:
    return HTTPException(
        404,
        detail={
            "code": CHAT_NOT_FOUND,
            "message": "会话或 dispatch 不存在或不属于当前账号",
        },
    )
