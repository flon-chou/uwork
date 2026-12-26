"""自定义模型（BYOK）凭证与模型类：密钥只在内存，逐调用以请求头带给网关。"""

from __future__ import annotations

from typing import Any, Literal

from agentscope.credential import AnthropicCredential, TypeSafeCredential
from agentscope.model import AnthropicChatModel
from fastapi import HTTPException
from pydantic import SecretStr

from uwork_kernel.model.catalog import custom_model_capabilities
from uwork_kernel.model.custom_store import (
    BYOK_MODEL_PREFIX,
    CUSTOM_MODEL_NOT_FOUND,
    CUSTOM_MODEL_SECRET_MISSING,
    CustomModelRow,
    CustomModelSecretStore,
    CustomModelStore,
    credential_type_of,
)
from uwork_kernel.model.gateway import GatewayChatModel, GatewayCredential, gateway_headers
from uwork_kernel.model.level_params import PLATFORM_LEVELS, byok_level_map
from uwork_kernel.model.preference import window_bounds
from uwork_kernel.model.window import default_window_tokens as compute_default_window_tokens
from uwork_kernel.platform import runtime_auth as auth
from uwork_kernel.platform.assembly_timing import mark_assembly
from uwork_kernel.platform.runtime_auth import (
    GATEWAY_TOKEN_PLACEHOLDER,
    KERNEL_AUTH_UNAVAILABLE,
)
from uwork_kernel.turn.provider_error import ProviderErrorCapture

_STORE: CustomModelStore | None = None
_SECRETS: CustomModelSecretStore | None = None


def configure_custom_models(
    store: CustomModelStore, secrets: CustomModelSecretStore
) -> None:
    global _STORE, _SECRETS
    _STORE = store
    _SECRETS = secrets


def _require_store() -> tuple[CustomModelStore, CustomModelSecretStore]:
    if _STORE is None or _SECRETS is None:
        raise HTTPException(
            status_code=503,
            detail={"code": CUSTOM_MODEL_SECRET_MISSING, "message": "自定义模型登记未就绪"},
        )
    return _STORE, _SECRETS


def configured_custom_models() -> tuple[CustomModelStore, CustomModelSecretStore] | None:
    """账号运行时已装配的登记与密钥存储；未装配返回 None（由调用方按域码拒绝）。"""
    if _STORE is None or _SECRETS is None:
        return None
    return _STORE, _SECRETS


def _row_of(credential_id: str) -> CustomModelRow:
    store, _ = _require_store()
    row = store.by_credential_id(credential_id)
    if row is None:
        raise HTTPException(
            status_code=404,
            detail={"code": CUSTOM_MODEL_NOT_FOUND, "message": "自定义模型不存在或已删除"},
        )
    return row


def byok_target_of(credential_id: str) -> tuple[CustomModelRow, str]:
    row = _row_of(credential_id)
    _, secrets = _require_store()
    api_key = secrets.get(row.id)
    if not api_key:
        raise HTTPException(
            status_code=409,
            detail={
                "code": CUSTOM_MODEL_SECRET_MISSING,
                "message": "自定义模型密钥尚未就绪，请在设置中重新保存",
            },
        )
    return row, api_key


def _byok_headers(credential_id: str) -> dict[str, str]:
    row, api_key = byok_target_of(credential_id)
    return {"X-UWork-Byok-Base-Url": row.base_url, "X-UWork-Byok-Key": api_key}


def custom_model_views() -> list[dict[str, Any]]:
    """本机启用的自定义模型，追加在平台合并视图之后。"""
    if _STORE is None:
        return []
    views: list[dict[str, Any]] = []
    for row in _STORE.list(enabled_only=True):
        views.append(
            {
                "model_id": BYOK_MODEL_PREFIX + row.id,
                "model_class": "",
                "label": row.label,
                "status": "active",
                "context_size": row.context_size,
                "output_size": None,
                "supports_thinking": row.supports_thinking,
                "thinking_forced": False,
                "is_available": True,
                "unavailable_reason": None,
                "display_group": "自定义",
                "sort_order": 0,
                "default_level": "medium",
                "thinking_levels": list(PLATFORM_LEVELS) if row.supports_thinking else None,
                # 自定义模型默认窗口与平台同规则：小模型取最大安全窗口（§9.4）
                "default_window_tokens": compute_default_window_tokens(row.context_size),
                # 视图只暴露档位键（按协议实际运行参数类）；运行时参数表由装配方解析
                "level_map": {lv: {} for lv in byok_level_map(row.supports_thinking, row.protocol)},
                "price": None,
                "slider_bounds": list(window_bounds(row.context_size)),
                "has_official_card": False,
                "provider": row.provider,
                "icon_url": None,
                "source": "custom",
                "purpose": row.purpose,
                "dimensions": row.dimensions,
                "capabilities": custom_model_capabilities(row.purpose),
                "credential_id": row.credential_id,
                "credential_type": credential_type_of(row.protocol),
                "upstream_model": row.upstream_model,
            }
        )
    return views


class ByokGatewayCredential(GatewayCredential):
    """BYOK 凭证（OpenAI 兼容）：api_key 存占位串，真实令牌构造模型时解析。"""

    model_config = {"title": "UWork BYOK Model Gateway"}

    type: Literal["uwork_byok_credential"] = "uwork_byok_credential"  # type: ignore[assignment]

    @classmethod
    def get_chat_model_class(cls) -> Any:
        return ByokGatewayChatModel


class ByokSystemOneCredential(TypeSafeCredential):
    """BYOK 决策模型凭证（System One 协议）：继承官方凭证字段面，仅作登记占位。"""

    type: Literal["uwork_byok_systemone_credential"] = "uwork_byok_systemone_credential"  # type: ignore[assignment]


class ByokAnthropicGatewayCredential(AnthropicCredential):
    """BYOK 凭证（Anthropic 原生协议）：继承官方凭证以复用其字段面。"""

    type: Literal["uwork_byok_anthropic_credential"] = "uwork_byok_anthropic_credential"  # type: ignore[assignment]

    @classmethod
    def get_chat_model_class(cls) -> Any:
        return ByokAnthropicGatewayModel


class ByokGatewayChatModel(GatewayChatModel):
    type: Literal["uwork_byok_model"] = "uwork_byok_model"  # type: ignore[assignment]
    preference_key: str = ""

    def __init__(self, **kwargs: Any) -> None:
        row = _row_of(getattr(kwargs.get("credential"), "id", ""))
        kwargs.setdefault("context_size", row.context_size)
        super().__init__(**kwargs)
        self.preference_key = BYOK_MODEL_PREFIX + row.id

    def _gateway_headers(self) -> dict[str, str]:
        return {**super()._gateway_headers(), **_byok_headers(self.credential.id)}


class ByokAnthropicGatewayModel(ProviderErrorCapture, AnthropicChatModel):
    type: Literal["uwork_byok_anthropic_model"] = "uwork_byok_anthropic_model"  # type: ignore[assignment]
    reply_hint: str = "unattributed"
    preference_key: str = ""

    def __init__(self, **kwargs: Any) -> None:
        mark_assembly("model")
        credential = kwargs.get("credential")
        row = _row_of(getattr(credential, "id", ""))
        if (
            isinstance(credential, AnthropicCredential)
            and credential.api_key.get_secret_value() == GATEWAY_TOKEN_PLACEHOLDER
        ):
            token = auth.current.snapshot().gateway_token
            if not token:
                raise HTTPException(
                    status_code=503,
                    detail={"code": KERNEL_AUTH_UNAVAILABLE, "message": "内核未持有网关令牌"},
                )
            kwargs["credential"] = credential.model_copy(update={"api_key": SecretStr(token)})
        kwargs.setdefault("context_size", row.context_size)
        # 重放契约（§6.3.3）：关闭 SDK 自动重试，重试只留内核自身一层
        kwargs.setdefault("max_retries", 0)
        super().__init__(**kwargs)
        self.preference_key = BYOK_MODEL_PREFIX + row.id

    def _gateway_headers(self) -> dict[str, str]:
        return {**gateway_headers(self.reply_hint), **_byok_headers(self.credential.id)}

    async def __call__(
        self, messages: Any, tools: Any = None, tool_choice: Any = None, **kwargs: Any
    ) -> Any:
        return await super().__call__(
            messages,
            tools=tools,
            tool_choice=tool_choice,
            extra_headers=self._gateway_headers(),
            **kwargs,
        )

    async def generate_structured_output(
        self, messages: Any, structured_model: Any, **kwargs: Any
    ) -> Any:
        return await super().generate_structured_output(
            messages,
            structured_model,
            extra_headers=self._gateway_headers(),
            **kwargs,
        )
