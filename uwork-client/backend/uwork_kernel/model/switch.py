"""会话中切换模型（Task 5 Phase B；US-CLI-29；§8.14 PATCH 例外）。

请求体只收 ``{model_id}``：配置由 ``ModelConfigResolver.resolve`` 生成
（platform 网关凭证占位 / BYOK 本地解析），agent_id 经官方会话列表从会话
归属解析，再走 ``official_client.patch_session`` 官方整对象 PATCH。renderer
不再接触 credential config（credential 往返在内核内完成）。

五态产品语义保留：
- applied(200)：切换成功，下一轮生效，回传 effective；
- conflict(409)：官方会话锁持有期间「待应用」，不自动重试；
- invalid(422)：配置校验失败非在途冲突，不复用冲突重试；
- not_found(404)：会话不存在/模型不可用；
- failed(502)：其他官方失败，本地状态未变。

失败不改本地状态（无中间写）；运行中会话锁 409 与校验失败 422 按 P-10b
核证语义（2026-11-23）分派。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from fastapi import Response
from pydantic import BaseModel, ConfigDict, Field

from uwork_kernel.model.config import ModelConfigUnavailable

SWITCH_STATUS_APPLIED = "applied"
SWITCH_STATUS_CONFLICT = "conflict"
SWITCH_STATUS_INVALID = "invalid"
SWITCH_STATUS_FAILED = "failed"
SWITCH_STATUS_NOT_FOUND = "not_found"
SWITCH_STATUS_DENIED = "denied"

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


class SwitchModelRequest(BaseModel):
    """切换请求只指定 model_id；配置解析与凭证确保在内核内完成。"""

    model_config = ConfigDict(extra="forbid")

    model_id: str = Field(min_length=1)


class SwitchModelResponse(BaseModel):
    status: str
    message: str
    effective: dict[str, Any] | None = None


def _session_model_of(view: dict[str, Any]) -> str | None:
    """官方会话当前 chat_model_config.model（切换前 from_model 来源）。"""
    session = view.get("session", view)
    config = session.get("config") if isinstance(session, dict) else None
    chat = config.get("chat_model_config") if isinstance(config, dict) else None
    model = chat.get("model") if isinstance(chat, dict) else None
    return model if isinstance(model, str) and model else None


class ModelSwitchService:
    """model_id→配置解析→会话归属解析→官方 PATCH 的编排；无 credential 往返。"""

    def __init__(self, *, official: Any, models: Any, hooks: Any = None) -> None:
        self._official = official
        self._models = models
        self._hooks = hooks

    async def switch(self, session_id: str, model_id: str) -> SwitchResult:
        try:
            resolved = self._models.resolve(model_id)
        except ModelConfigUnavailable as exc:
            if exc.status_code == 404:
                return SwitchResult(
                    SWITCH_STATUS_NOT_FOUND, 404, f"模型不可用：{exc}"
                )
            return SwitchResult(SWITCH_STATUS_INVALID, 422, f"模型不可用：{exc}")
        view = await self._official.locate_session(session_id)
        if view is None:
            return SwitchResult(
                SWITCH_STATUS_NOT_FOUND, 404, _MESSAGES[SWITCH_STATUS_NOT_FOUND]
            )
        from_model = _session_model_of(view)
        if self._hooks is not None:
            denied = await self._hooks.pre_model_switch(
                session_id, from_model=from_model, to_model=model_id
            )
            if denied is not None:
                return SwitchResult(
                    SWITCH_STATUS_DENIED, 403, f"hooks 拒绝切换模型：{denied}"
                )
        try:
            credential_id = await self._official.ensure_credential(resolved["credential_data"])
        except Exception as exc:
            return SwitchResult(
                SWITCH_STATUS_FAILED, 502, f"{_MESSAGES[SWITCH_STATUS_FAILED]}：{exc}"
            )
        config = {**resolved["config"], "credential_id": credential_id}
        try:
            record = await self._official.patch_session(
                str(view["agent_id"]), session_id, config
            )
        except Exception as exc:
            return self._official_failure(exc)
        effective = (record.get("config") or {}).get("chat_model_config")
        if self._hooks is not None:
            await self._hooks.post_model_switch(
                session_id, from_model=from_model, to_model=model_id
            )
        return SwitchResult(
            SWITCH_STATUS_APPLIED,
            200,
            _MESSAGES[SWITCH_STATUS_APPLIED],
            effective=effective,
        )

    def _official_failure(self, exc: Exception) -> SwitchResult:
        status_code = getattr(exc, "status_code", None)
        if status_code == 409:
            return SwitchResult(
                SWITCH_STATUS_CONFLICT, 409, _MESSAGES[SWITCH_STATUS_CONFLICT]
            )
        if status_code == 422:
            return SwitchResult(
                SWITCH_STATUS_INVALID, 422, _MESSAGES[SWITCH_STATUS_INVALID]
            )
        if status_code == 404:
            return SwitchResult(
                SWITCH_STATUS_NOT_FOUND, 404, _MESSAGES[SWITCH_STATUS_NOT_FOUND]
            )
        return SwitchResult(
            SWITCH_STATUS_FAILED, 502, _MESSAGES[SWITCH_STATUS_FAILED]
        )


def _json_result(result: SwitchResult) -> Response:
    from fastapi.responses import JSONResponse

    return JSONResponse(
        status_code=result.http_status,
        content=SwitchModelResponse(
            status=result.status, message=result.message, effective=result.effective
        ).model_dump(),
    )
