"""platform/BYOK 共用模型解析；密钥只供官方运行时构造凭证。"""

from __future__ import annotations

import importlib.util
from dataclasses import dataclass
from typing import Any

import httpx
from agentscope.classifier import ClassifierModelBase
from agentscope.credential import OllamaCredential
from agentscope.embedding import EmbeddingModelBase, OllamaEmbeddingModel
from agentscope.model import ChatModelBase
from fastapi import HTTPException
from pydantic import SecretStr

from uwork_kernel.model import catalog as model_catalog
from uwork_kernel.model import descriptor as model_descriptor
from uwork_kernel.model.custom import (
    ByokAnthropicGatewayCredential,
    ByokAnthropicGatewayModel,
    ByokGatewayChatModel,
    ByokGatewayCredential,
    configured_custom_models,
)
from uwork_kernel.model.custom_store import BYOK_MODEL_PREFIX
from uwork_kernel.model.gateway import GATEWAY_CREDENTIAL_TYPE
from uwork_kernel.platform import runtime_auth as auth
from uwork_kernel.platform.observability import trace_event_hooks
from uwork_kernel.platform.runtime_auth import (
    GATEWAY_TOKEN_PLACEHOLDER,
    RuntimeAuthState,
)

PLATFORM_CREDENTIAL_ID = "uwork-platform-gateway"
MODEL_DEFAULTS_PATH = "/api/v1/model-defaults"
MEMORY_MODEL_REQUIRED = "MEMORY_MODEL_REQUIRED"
VECTOR_MODEL_REQUIRED = "VECTOR_MODEL_REQUIRED"
RERANK_MODEL_UNAVAILABLE = "RERANK_MODEL_UNAVAILABLE"
DECISION_MODEL_UNAVAILABLE = "DECISION_MODEL_UNAVAILABLE"
OLLAMA_CREDENTIAL_TYPE = "ollama_credential"
LOCAL_EMBEDDING_CREDENTIAL_PREFIX = "uwork-local-embedding-"


def ollama_available() -> bool:
    """本地档嵌入依赖官方 OllamaEmbeddingModel 运行期所需的 ``ollama`` 包。"""
    return importlib.util.find_spec("ollama") is not None


def local_embedding_credential_id(row_id: str) -> str:
    return f"{LOCAL_EMBEDDING_CREDENTIAL_PREFIX}{row_id}"


def _decision_unavailable(message: str, reason: str) -> ModelConfigUnavailable:
    return ModelConfigUnavailable(DECISION_MODEL_UNAVAILABLE, message, reason=reason)


def enabled_custom_model_id(purpose: str) -> str | None:
    """本机启用的自定义模型 ID；同一用途最多启用一条，未启用返回 None。"""
    accessor = configured_custom_models()
    if accessor is None:
        return None
    store, _ = accessor
    rows = [row for row in store.list(enabled_only=True) if row.purpose == purpose]
    return f"{BYOK_MODEL_PREFIX}{rows[0].id}" if rows else None


class ModelConfigUnavailable(RuntimeError):
    """模型或凭证不可用，沿用已登记产品错误码；reason 供装配降级审计分类。"""

    def __init__(
        self, code: str, message: str, *, status_code: int = 409, reason: str | None = None
    ) -> None:
        super().__init__(message)
        self.code = code
        self.status_code = status_code
        self.reason = reason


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


@dataclass(frozen=True)
class AccountModelDefaults:
    """账号级默认模型配置（GET /api/v1/model-defaults 响应投影）。"""

    version: int
    memory_model_id: str | None
    embedding_model_id: str | None
    updated_at: str | None
    rerank_model_id: str | None = None
    decision_model_id: str | None = None


@dataclass(frozen=True)
class MemoryModels:
    """一次记忆实例构造所需的账号级模型对（实例独立、固定于构造）。"""

    chat_model: ChatModelBase
    embedding_model: EmbeddingModelBase[Any]
    memory_model_id: str
    embedding_model_id: str


class _DefaultsUnavailable(RuntimeError):
    """账号级默认配置不可达或不可解析（内部原因，不直接外露）。"""


class AccountMemoryModels:
    """账号级记忆模型与向量模型解析器（平台模型走网关，自定义模型走本机登记）。

    自定义对话模型沿用既有 BYOK 通道；自定义向量模型（本地档）本机直连。
    """

    def __init__(
        self,
        server_url: str,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        auth_state: RuntimeAuthState | None = None,
    ) -> None:
        self._server_url = server_url.rstrip("/")
        self._client = httpx.AsyncClient(
            base_url=self._server_url,
            trust_env=False,
            transport=transport,
            timeout=15,
            event_hooks=trace_event_hooks(),
        )
        self._auth = auth_state or auth.current

    async def read_defaults(self) -> AccountModelDefaults:
        """读取账号级默认配置；不可达/非 2xx/形状非法一律显式失败。"""
        authorization = self._auth.authorization()
        if not authorization:
            raise _DefaultsUnavailable("内核未持有登录态")
        try:
            response = await self._client.get(
                MODEL_DEFAULTS_PATH, headers={"Authorization": authorization}
            )
        except httpx.HTTPError as exc:
            raise _DefaultsUnavailable("账号级模型默认配置不可达") from exc
        if response.status_code != 200:
            raise _DefaultsUnavailable(
                f"账号级模型默认配置读取失败（HTTP {response.status_code}）"
            )
        try:
            body = response.json()
        except ValueError as exc:
            raise _DefaultsUnavailable("账号级模型默认配置非 JSON") from exc
        if not isinstance(body, dict):
            raise _DefaultsUnavailable("账号级模型默认配置形状非法")
        version = body.get("version")
        memory_model_id = body.get("memory_model_id")
        embedding_model_id = body.get("embedding_model_id")
        rerank_model_id = body.get("rerank_model_id")
        decision_model_id = body.get("decision_model_id")
        updated_at = body.get("updated_at")
        if (not isinstance(version, int) or isinstance(version, bool) or any(
                value is not None and not isinstance(value, str)
                for value in (memory_model_id, embedding_model_id, rerank_model_id,
                              decision_model_id, updated_at))):
            raise _DefaultsUnavailable("账号级模型默认配置形状非法")
        return AccountModelDefaults(
            version=version,
            memory_model_id=memory_model_id,
            embedding_model_id=embedding_model_id,
            updated_at=updated_at,
            rerank_model_id=rerank_model_id,
            decision_model_id=decision_model_id,
        )

    async def resolve(self) -> MemoryModels:
        """解析并构造一对独立记忆模型实例；缺失/不可用按域码显式拒绝。"""
        try:
            defaults = await self.read_defaults()
        except _DefaultsUnavailable as exc:
            raise ModelConfigUnavailable(
                MEMORY_MODEL_REQUIRED,
                f"账号级记忆模型未配置或不可用：{exc}",
                reason=model_catalog.REASON_DEFAULTS_UNREACHABLE,
            ) from exc
        memory_model_id = (defaults.memory_model_id or "").strip()
        embedding_model_id = (defaults.embedding_model_id or "").strip()
        if not memory_model_id:
            raise ModelConfigUnavailable(
                MEMORY_MODEL_REQUIRED,
                "账号级记忆模型未配置",
                reason=model_catalog.REASON_DEFAULTS_UNCONFIGURED,
            )
        if not embedding_model_id:
            raise ModelConfigUnavailable(
                VECTOR_MODEL_REQUIRED,
                "账号级向量模型未配置",
                reason=model_catalog.REASON_DEFAULTS_UNCONFIGURED,
            )

        chat_model = await self._build_chat_model(memory_model_id)
        embedding_model = await self._build_embedding_model(embedding_model_id)
        return MemoryModels(
            chat_model=chat_model,
            embedding_model=embedding_model,
            memory_model_id=memory_model_id,
            embedding_model_id=embedding_model_id,
        )

    async def read_models_catalog(self) -> list[dict[str, Any]]:
        """读取云端模型目录快照（GET /api/v1/models）；不可达抛 ModelCatalogUnavailable。"""
        return await model_catalog.fetch_platform_catalog(
            self._client, self._auth.authorization()
        )

    async def resolve_platform_rerank_model(self) -> Any | None:
        """平台默认重排模型：未配置返回 None；不可用或目录不可达显式抛错。"""
        try:
            defaults = await self.read_defaults()
        except _DefaultsUnavailable as exc:
            raise ModelConfigUnavailable(
                RERANK_MODEL_UNAVAILABLE,
                f"账号级默认重排模型配置不可达：{exc}",
                reason=model_catalog.REASON_DEFAULTS_UNREACHABLE,
            ) from exc
        model_id = (defaults.rerank_model_id or "").strip()
        if not model_id:
            return None
        if model_id.startswith(BYOK_MODEL_PREFIX):
            raise ModelConfigUnavailable(
                RERANK_MODEL_UNAVAILABLE,
                f"默认重排模型仅支持平台模型：{model_id}",
                reason=model_descriptor.REASON_MODEL_UNAVAILABLE,
            )
        try:
            rows = await self.read_models_catalog()
        except model_catalog.ModelCatalogUnavailable as exc:
            raise ModelConfigUnavailable(
                RERANK_MODEL_UNAVAILABLE,
                f"云端模型目录不可达（{exc}）",
                reason=model_catalog.REASON_DEFAULTS_UNREACHABLE,
            ) from exc
        try:
            model_descriptor.require_rerank_model(rows, model_id)
        except model_descriptor.PlatformModelError as exc:
            raise ModelConfigUnavailable(
                RERANK_MODEL_UNAVAILABLE, str(exc), reason=exc.reason
            ) from exc
        return model_catalog.build_gateway_rerank_model(
            self._server_url, model_id
        )

    async def resolve_decision_model(self) -> ClassifierModelBase | None:
        """账号级决策模型：本机启用自定义模型优先，否则平台默认；均未配置返回 None。"""
        custom_model_id = enabled_custom_model_id("decision")
        if custom_model_id is not None:
            return self._custom_decision_model(custom_model_id)
        try:
            defaults = await self.read_defaults()
        except _DefaultsUnavailable as exc:
            raise _decision_unavailable(f"账号级默认决策模型配置不可达：{exc}",
                                        model_catalog.REASON_DEFAULTS_UNREACHABLE) from exc
        model_id = (defaults.decision_model_id or "").strip()
        if not model_id:
            return None
        if model_id.startswith(BYOK_MODEL_PREFIX):
            return self._custom_decision_model(model_id)
        try:
            rows = await self.read_models_catalog()
        except model_catalog.ModelCatalogUnavailable as exc:
            raise _decision_unavailable(f"云端模型目录不可达（{exc}）",
                                        model_catalog.REASON_DEFAULTS_UNREACHABLE) from exc
        try:
            model_descriptor.require_decision_model(rows, model_id)
        except model_descriptor.PlatformModelError as exc:
            raise _decision_unavailable(str(exc), exc.reason) from exc
        return model_catalog.build_gateway_decision_model(  # type: ignore[no-any-return]
            self._server_url, model_id)

    def _custom_decision_model(self, model_id: str) -> ClassifierModelBase:
        accessor = configured_custom_models()
        if accessor is None:
            raise _decision_unavailable("自定义模型登记未就绪",
                                         model_descriptor.REASON_MODEL_UNAVAILABLE)
        store, secrets = accessor
        row = store.get(model_id.removeprefix(BYOK_MODEL_PREFIX))
        if (row is None or not row.enabled or row.purpose != "decision"
                or row.protocol != "systemone"):
            raise _decision_unavailable(f"自定义决策模型不可用：{model_id}",
                                         model_descriptor.REASON_MODEL_UNAVAILABLE)
        api_key = secrets.get(row.id)
        if not api_key:
            raise _decision_unavailable(f"自定义决策模型密钥尚未就绪：{model_id}",
                                         model_descriptor.REASON_MODEL_UNAVAILABLE)
        from uwork_kernel.model.gateway_decision import CustomDecisionClassifierModel
        return CustomDecisionClassifierModel(base_url=row.base_url, api_key=api_key,
                                              model=row.upstream_model)

    async def read_platform_embedding_dimensions(self, model_id: str) -> int:
        """平台向量模型维度取云端目录下发 embedding_dimensions（不猜维度）。"""
        try:
            rows = await self.read_models_catalog()
        except model_catalog.ModelCatalogUnavailable as exc:
            # 目录与默认配置同属云端默认模型解析面：不可达归 defaults_unreachable
            raise ModelConfigUnavailable(
                VECTOR_MODEL_REQUIRED,
                f"云端模型目录不可达（{exc}）",
                reason=model_catalog.REASON_DEFAULTS_UNREACHABLE,
            ) from exc
        try:
            return model_descriptor.require_embedding_dimensions(rows, model_id)
        except model_descriptor.PlatformModelError as exc:
            raise ModelConfigUnavailable(
                VECTOR_MODEL_REQUIRED, str(exc), reason=exc.reason
            ) from exc

    async def resolve_chat_model(
        self, *, stream: bool = True
    ) -> tuple[ChatModelBase, str]:
        """只解析账号级对话模型（记忆模型），不构造向量模型。"""
        try:
            defaults = await self.read_defaults()
        except _DefaultsUnavailable as exc:
            raise ModelConfigUnavailable(
                MEMORY_MODEL_REQUIRED,
                f"账号级记忆模型未配置或不可用：{exc}",
                reason=model_catalog.REASON_DEFAULTS_UNREACHABLE,
            ) from exc
        model_id = (defaults.memory_model_id or "").strip()
        if not model_id:
            raise ModelConfigUnavailable(
                MEMORY_MODEL_REQUIRED,
                "账号级记忆模型未配置",
                reason=model_catalog.REASON_DEFAULTS_UNCONFIGURED,
            )
        return await self._build_chat_model(model_id, stream=stream), model_id

    async def _build_chat_model(self, model_id: str, *, stream: bool = True) -> ChatModelBase:
        if model_id.startswith(BYOK_MODEL_PREFIX):
            return self._custom_chat_model(model_id)
        context_size = await self._platform_chat_context_window(model_id)
        return model_catalog.build_gateway_chat_model(
            self._server_url, model_id, stream=stream, context_size=context_size
        )

    async def _platform_chat_context_window(self, model_id: str) -> int | None:
        """平台记忆模型上下文窗口取云端目录真实值（不可达时不阻断，回落网关默认值）。"""
        try:
            rows = await self.read_models_catalog()
        except model_catalog.ModelCatalogUnavailable:
            return None
        return model_descriptor.platform_context_window(rows, model_id)

    async def _build_embedding_model(self, model_id: str) -> EmbeddingModelBase[Any]:
        if model_id.startswith(BYOK_MODEL_PREFIX):
            return self._custom_embedding_model(model_id)
        dimensions = await self.read_platform_embedding_dimensions(model_id)
        return model_catalog.build_gateway_embedding_model(
            self._server_url, model_id, dimensions=dimensions
        )

    def _custom_chat_model(self, model_id: str) -> ChatModelBase:
        """自定义记忆模型：按既有 BYOK 通道（云端中继）构造，恒关闭思考。"""
        accessor = configured_custom_models()
        if accessor is None:
            raise ModelConfigUnavailable(
                MEMORY_MODEL_REQUIRED,
                "自定义模型登记未就绪",
                reason=model_descriptor.REASON_MODEL_UNAVAILABLE,
            )
        store, secrets = accessor
        row = store.get(model_id.removeprefix(BYOK_MODEL_PREFIX))
        if row is None or not row.enabled or row.purpose != "chat":
            raise ModelConfigUnavailable(
                MEMORY_MODEL_REQUIRED,
                f"自定义记忆模型不可用：{model_id}",
                reason=model_descriptor.REASON_MODEL_UNAVAILABLE,
            )
        if not secrets.get(row.id):
            raise ModelConfigUnavailable(
                MEMORY_MODEL_REQUIRED,
                f"自定义记忆模型密钥尚未就绪：{model_id}",
                reason=model_descriptor.REASON_MODEL_UNAVAILABLE,
            )
        protocol_path = "anthropic" if row.protocol == "anthropic" else "v1"
        relay_url = f"{self._server_url}/api/v1/model-gateway/byok/{protocol_path}"
        if row.protocol == "anthropic":
            return ByokAnthropicGatewayModel(
                credential=ByokAnthropicGatewayCredential(
                    id=row.credential_id,
                    api_key=SecretStr(GATEWAY_TOKEN_PLACEHOLDER),
                    base_url=relay_url,
                ),
                model=row.upstream_model,
                parameters=ByokAnthropicGatewayModel.Parameters(thinking_enable=False),
            )
        return ByokGatewayChatModel(
            credential=ByokGatewayCredential(
                id=row.credential_id,
                api_key=SecretStr(GATEWAY_TOKEN_PLACEHOLDER),
                base_url=relay_url,
            ),
            model=row.upstream_model,
            parameters=ByokGatewayChatModel.Parameters(thinking_enable=False),
        )

    def local_embedding_row(self, model_id: str) -> Any:
        """本地档向量模型登记行校验（启用态/用途/维度）；不可用显式拒绝不回落。"""
        return self._custom_embedding_row(model_id)

    def _custom_embedding_row(self, model_id: str) -> Any:
        accessor = configured_custom_models()
        if accessor is None:
            raise ModelConfigUnavailable(
                VECTOR_MODEL_REQUIRED,
                "自定义模型登记未就绪",
                reason=model_descriptor.REASON_MODEL_UNAVAILABLE,
            )
        store, _ = accessor
        row = store.get(model_id.removeprefix(BYOK_MODEL_PREFIX))
        if row is None or not row.enabled or row.purpose != "embedding":
            raise ModelConfigUnavailable(
                VECTOR_MODEL_REQUIRED,
                f"自定义向量模型不可用：{model_id}",
                reason=model_descriptor.REASON_MODEL_UNAVAILABLE,
            )
        if row.dimensions is None or row.dimensions <= 0:
            raise ModelConfigUnavailable(
                VECTOR_MODEL_REQUIRED,
                f"向量模型缺少维度信息：{model_id}",
                reason=model_descriptor.REASON_DIMENSION_MISSING,
            )
        return row

    def _custom_embedding_model(self, model_id: str) -> EmbeddingModelBase[Any]:
        """本地档向量模型：官方 OllamaCredential＋OllamaEmbeddingModel 本机直连。"""
        row = self._custom_embedding_row(model_id)
        dimensions = int(row.dimensions)
        credential = OllamaCredential(host=row.base_url)
        try:
            model: EmbeddingModelBase[Any] = OllamaEmbeddingModel(
                credential=credential,
                model=row.upstream_model,
                dimensions=dimensions,
            )
        except ModuleNotFoundError as exc:
            if exc.name != "ollama":
                raise
            raise ModelConfigUnavailable(
                VECTOR_MODEL_REQUIRED,
                "本地档向量模型运行依赖缺失：ollama",
                reason=model_descriptor.REASON_MODEL_UNAVAILABLE,
            ) from exc
        return model
