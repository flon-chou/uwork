"""platform/BYOK 共用模型解析；密钥只供官方运行时构造凭证。"""

from __future__ import annotations

import os
from typing import Any

from fastapi import HTTPException

from uwork_kernel.model.custom_store import (
    BYOK_MODEL_PREFIX,
    CUSTOM_MODEL_NOT_FOUND,
    CUSTOM_MODEL_SECRET_MISSING,
    CustomModelSecretStore,
    CustomModelStore,
    credential_type_of,
)
from uwork_kernel.model.gateway import GATEWAY_CREDENTIAL_TYPE
from uwork_kernel.platform.runtime_auth import GATEWAY_TOKEN_PLACEHOLDER

PLATFORM_CREDENTIAL_ID = "uwork-platform-gateway"


class ModelConfigUnavailable(RuntimeError):
    """模型或凭证不可用，沿用已登记产品错误码。"""

    def __init__(self, code: str, message: str, *, status_code: int = 409) -> None:
        super().__init__(message)
        self.code = code
        self.status_code = status_code


class ModelConfigResolver:
    """由 model_id 生成完整官方 ChatModelConfig，不回传密钥。"""

    def __init__(
        self,
        models: CustomModelStore,
        secrets: CustomModelSecretStore,
        server_url: str | None = None,
    ) -> None:
        self._models = models
        self._secrets = secrets
        root = server_url or os.environ.get("UWORK_SERVER_URL") or "http://127.0.0.1:8080"
        self._server_url = root.rstrip("/")

    def resolve(self, model_id: str) -> dict[str, Any]:
        if not model_id.startswith(BYOK_MODEL_PREFIX):
            config: dict[str, Any] = {
                "type": GATEWAY_CREDENTIAL_TYPE,
                "credential_id": PLATFORM_CREDENTIAL_ID,
                "model": model_id,
                "model_class": "",
                "parameters": {},
            }
            credential_data = platform_credential_data(
                config["credential_id"], f"{self._server_url}/api/v1/model-gateway/v1"
            )
            return {
                **config,
                "config": config,
                "credential_data": credential_data,
                "billable": True,
            }
        row = self._models.get(model_id.removeprefix(BYOK_MODEL_PREFIX))
        if row is None or not row.enabled:
            raise ModelConfigUnavailable(
                CUSTOM_MODEL_NOT_FOUND, "自定义模型不存在或已停用", status_code=404
            )
        if not self._secrets.get(row.id):
            raise ModelConfigUnavailable(CUSTOM_MODEL_SECRET_MISSING, "自定义模型密钥尚未就绪")
        config = {
            "type": credential_type_of(row.protocol),
            "credential_id": row.credential_id,
            "model": row.upstream_model,
            "model_class": "",
            "parameters": {},
        }
        protocol_path = "anthropic" if row.protocol == "anthropic" else "v1"
        credential_data = {
            "type": credential_type_of(row.protocol),
            "credential_id": row.credential_id,
            "name": "UWork BYOK Model Gateway",
            "api_key": GATEWAY_TOKEN_PLACEHOLDER,
            "base_url": f"{self._server_url}/api/v1/model-gateway/byok/{protocol_path}",
        }
        return {
            **config,
            "config": config,
            "credential_data": credential_data,
            "billable": False,
        }


def platform_credential_data(credential_id: str, base_url: str) -> dict[str, Any]:
    """平台占位凭证；真实网关令牌由 GatewayChatModel 运行时解析。"""
    return {
        "type": GATEWAY_CREDENTIAL_TYPE,
        "credential_id": credential_id,
        "name": "UWork Model Gateway",
        "api_key": GATEWAY_TOKEN_PLACEHOLDER,
        "base_url": base_url,
    }


def model_config_http_error(error: ModelConfigUnavailable) -> HTTPException:
    return HTTPException(
        status_code=error.status_code, detail={"code": error.code, "message": str(error)}
    )
