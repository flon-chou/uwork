"""平台与 BYOK 模型解析器：由 model_id 生成完整官方 ChatModelConfig，不回传密钥。"""

from __future__ import annotations

import os
from typing import Any

from uwork_kernel.model.config import (
    PLATFORM_CREDENTIAL_ID,
    ModelConfigUnavailable,
    platform_credential_data,
)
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
