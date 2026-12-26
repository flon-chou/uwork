"""账号级个人偏好本地端点（§6.1；§11.19）：``GET/PUT /v1/personal-preference``。

薄路由：只做严格载荷解析与错误码映射，存储与校验在 ``PersonalPreferenceStore``；
仅账号运行时挂载，复用进程级票据门。
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, StrictBool, StrictStr, ValidationError

from uwork_kernel.platform.errors import error_to_http
from uwork_kernel.platform.personal_preference import (
    PERSONAL_PREFERENCE_CORRUPT,
    PERSONAL_PREFERENCE_INVALID,
    PERSONAL_PREFERENCE_INVALID_MESSAGE,
    PERSONAL_PREFERENCE_READ_FAILED,
    PERSONAL_PREFERENCE_WRITE_FAILED,
    PersonalPreferenceError,
    PersonalPreferenceStore,
)

_STATUS_BY_CODE = {
    PERSONAL_PREFERENCE_INVALID: 422,
    PERSONAL_PREFERENCE_CORRUPT: 500,
    PERSONAL_PREFERENCE_READ_FAILED: 503,
    PERSONAL_PREFERENCE_WRITE_FAILED: 503,
}


class PersonalPreferencePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: StrictBool
    content: StrictStr


def _invalid_payload() -> HTTPException:
    return HTTPException(
        status_code=422,
        detail={
            "code": PERSONAL_PREFERENCE_INVALID,
            "message": PERSONAL_PREFERENCE_INVALID_MESSAGE,
        },
    )


async def _parse_payload(request: Request) -> PersonalPreferencePayload:
    try:
        raw: object = await request.json()
    except ValueError as exc:
        raise _invalid_payload() from exc
    if not isinstance(raw, dict):
        raise _invalid_payload()
    try:
        return PersonalPreferencePayload.model_validate(raw)
    except ValidationError as exc:
        raise _invalid_payload() from exc


def build_personal_preference_router(store: PersonalPreferenceStore) -> APIRouter:
    router = APIRouter()

    @router.get("/v1/personal-preference")
    def get_personal_preference() -> dict[str, Any]:
        try:
            return store.view()
        except PersonalPreferenceError as exc:
            raise error_to_http(exc, _STATUS_BY_CODE) from exc

    @router.put("/v1/personal-preference")
    async def put_personal_preference(request: Request) -> dict[str, Any]:
        payload = await _parse_payload(request)
        try:
            return store.save(payload.enabled, payload.content)
        except PersonalPreferenceError as exc:
            raise error_to_http(exc, _STATUS_BY_CODE) from exc

    return router
