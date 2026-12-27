"""知识库建库编排（§8.19.2；US-CLI-103）：账号级向量模型解析、平台凭据与官方建库。

建库取账号级向量模型（平台向量模型经网关）并锁定于官方库记录；维度按云端目录与
官方 DimensionPolicy 校验；模型缺失/本地档未接入时显式 VECTOR_MODEL_REQUIRED 不回落。
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

from uwork_kernel.knowledge.base import (
    KB_EMBEDDING_LOCKED,
    KB_EMBEDDING_UNAVAILABLE,
    KB_NOT_FOUND,
    KbError,
    KbMeta,
)
from uwork_kernel.knowledge.importer import RAW_DIR, OfficialKbError
from uwork_kernel.model.config import (
    PLATFORM_CREDENTIAL_ID,
    VECTOR_MODEL_REQUIRED,
    ModelConfigUnavailable,
)
from uwork_kernel.model.custom_store import BYOK_MODEL_PREFIX
from uwork_kernel.model.gateway import GATEWAY_CREDENTIAL_TYPE
from uwork_kernel.transport.client import OfficialClientError


class KbProvisioner:
    """建库用例：向量模型解析、凭据就绪与官方库记录创建。"""

    def __init__(
        self,
        *,
        account_id: str,
        account_dir: Path,
        official: Any,
        kb_api: Any,
        manager: Any,
        storage: Any,
        account_models: Any,
        server_url: str,
    ) -> None:
        self._account_id = account_id
        self._account_dir = account_dir
        self._official = official
        self._kb_api = kb_api
        self._manager = manager
        self._storage = storage
        self._account_models = account_models
        self._server_url = server_url.rstrip("/")

    async def _resolve_account_embedding_model(self) -> tuple[str, int]:
        if self._account_models is None:
            raise ModelConfigUnavailable(VECTOR_MODEL_REQUIRED, "账号级向量模型解析器未装配")
        try:
            defaults = await self._account_models.read_defaults()
        except Exception as exc:
            raise ModelConfigUnavailable(VECTOR_MODEL_REQUIRED, "账号级向量模型不可用") from exc
        model_id = (defaults.embedding_model_id or "").strip()
        if not model_id:
            raise ModelConfigUnavailable(VECTOR_MODEL_REQUIRED, "账号级向量模型未配置")
        if model_id.startswith(BYOK_MODEL_PREFIX):
            raise ModelConfigUnavailable(
                VECTOR_MODEL_REQUIRED, f"本地档向量模型尚未接入，不回落其他模型：{model_id}"
            )
        dimensions = await self._account_models.read_platform_embedding_dimensions(model_id)
        policy = await self._manager.get_dimension_policy()
        if not policy.accepts(dimensions):
            raise KbError(KB_EMBEDDING_LOCKED, "嵌入维度不符合官方维度策略")
        return model_id, dimensions

    async def _ensure_platform_credential(self, model_id: str) -> str:
        config = {
            "type": GATEWAY_CREDENTIAL_TYPE,
            "credential_id": PLATFORM_CREDENTIAL_ID,
            "base_url": f"{self._server_url}/api/v1/model-gateway/v1",
            "model": model_id,
            "model_class": "",
            "parameters": {},
        }
        try:
            credential_id = await self._official.ensure_credential(config)
        except OfficialClientError as exc:
            raise KbError(KB_EMBEDDING_UNAVAILABLE, "平台向量模型凭据未就绪") from exc
        return str(credential_id)

    async def create_kb(self, name: str) -> KbMeta:
        clean = name.strip()
        if not clean:
            raise ValueError("请输入知识库名称")
        model_id, dimensions = await self._resolve_account_embedding_model()
        credential_id = await self._ensure_platform_credential(model_id)
        payload = {
            "name": clean,
            "embedding_model_config": {
                "type": GATEWAY_CREDENTIAL_TYPE,
                "credential_id": credential_id,
                "model": model_id,
                "dimensions": dimensions,
                "parameters": {},
            },
            "chunker_config": {"type": "approx_token", "parameters": {}},
        }
        try:
            kb_id = await self._kb_api.create_knowledge_base(payload)
        except OfficialKbError as exc:
            status = exc.status_code
            if status == 404:
                raise KbError(KB_NOT_FOUND, "知识库不存在或已删除") from exc
            raise KbError(
                KB_EMBEDDING_UNAVAILABLE, f"官方知识库调用失败（HTTP {status}）"
            ) from exc
        (self._account_dir / "knowledge_bases" / kb_id / RAW_DIR).mkdir(
            parents=True, exist_ok=True
        )
        record = await self._storage.get_knowledge_base(self._account_id, kb_id)
        collection = record.data.collection_name if record is not None else f"kb_{kb_id}"
        return KbMeta(
            kb_id=kb_id,
            name=clean,
            embedding_model=model_id,
            dimensions=dimensions,
            collection=collection,
            created_at=time.time(),
            description="",
        )


__all__ = ["KbProvisioner"]
