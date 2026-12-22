"""账号级记忆模型/向量模型读取与网关嵌入子类判据（§8.19.1/§9.11/§6.5.6）。"""

from __future__ import annotations

from typing import Any

import httpx
import pytest
from agentscope.credential import CredentialBase
from agentscope.embedding import EmbeddingResponse
from fastapi import HTTPException

from uwork_kernel.model import gateway as ledger
from uwork_kernel.model.config import (
    MEMORY_MODEL_REQUIRED,
    VECTOR_MODEL_REQUIRED,
    AccountMemoryModels,
    ModelConfigUnavailable,
    embedding_dimensions_of,
)
from uwork_kernel.model.gateway import (
    GatewayChatModel,
    GatewayCredential,
    GatewayEmbeddingModel,
)
from uwork_kernel.platform.runtime_auth import (
    GATEWAY_TOKEN_PLACEHOLDER,
    RuntimeAuthState,
)


@pytest.fixture(autouse=True)
def _gateway_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    from uwork_kernel.platform import runtime_auth as auth

    monkeypatch.setattr(
        auth, "current", RuntimeAuthState("login-token", "gw-token")
    )


DEFAULTS = {
    "version": 3,
    "memory_model_id": "qwen3.8-flash",
    "embedding_model_id": "openai/text-embedding-3-small",
    "updated_at": "2026-12-23T00:00:00Z",
}


def _client(
    payload: dict[str, Any] | None = None,
    *,
    status: int = 200,
    captured: list[httpx.Request] | None = None,
    error: Exception | None = None,
) -> AccountMemoryModels:
    def handler(request: httpx.Request) -> httpx.Response:
        if captured is not None:
            captured.append(request)
        if error is not None:
            raise error
        return httpx.Response(status, json=payload if payload is not None else DEFAULTS)

    return AccountMemoryModels(
        "http://cloud.test",
        transport=httpx.MockTransport(handler),
        auth_state=RuntimeAuthState("login-token", "gw-token"),
    )


async def test_resolve_builds_gateway_models_from_defaults() -> None:
    captured: list[httpx.Request] = []
    models = await _client(captured=captured).resolve()
    assert captured[0].url.path == "/api/v1/model-defaults"
    assert captured[0].headers["authorization"] == "Bearer login-token"
    assert isinstance(models.chat_model, GatewayChatModel)
    assert isinstance(models.embedding_model, GatewayEmbeddingModel)
    assert models.memory_model_id == "qwen3.8-flash"
    assert models.embedding_model_id == "openai/text-embedding-3-small"
    # 记忆模型恒 thinking_enable=False（不跟随用户思考档位）
    assert models.chat_model.parameters.thinking_enable is False
    assert models.chat_model.model == "qwen3.8-flash"
    # 平台模型经网关凭证与统一嵌入出口
    assert isinstance(models.chat_model.credential, GatewayCredential)
    assert str(models.chat_model.credential.base_url) == (
        "http://cloud.test/api/v1/model-gateway/v1"
    )
    assert models.embedding_model.dimensions == 1536
    # 两模型实例独立、归属槽位待中间件种入
    assert models.chat_model.reply_hint == "unattributed"
    assert models.embedding_model.reply_hint == "unattributed"


async def test_missing_memory_model_explicitly_rejected() -> None:
    client = _client({**DEFAULTS, "memory_model_id": None})
    with pytest.raises(ModelConfigUnavailable) as exc:
        await client.resolve()
    assert exc.value.code == MEMORY_MODEL_REQUIRED


async def test_missing_vector_model_explicitly_rejected() -> None:
    client = _client({**DEFAULTS, "embedding_model_id": None})
    with pytest.raises(ModelConfigUnavailable) as exc:
        await client.resolve()
    assert exc.value.code == VECTOR_MODEL_REQUIRED


@pytest.mark.parametrize(
    "client",
    [
        _client(error=httpx.ConnectError("unreachable")),
        _client({}, status=404),
        _client({}, status=503),
        _client({"version": "bad"}),
    ],
)
async def test_unreachable_or_malformed_defaults_fail_closed(
    client: AccountMemoryModels,
) -> None:
    with pytest.raises(ModelConfigUnavailable):
        await client.resolve()


async def test_custom_model_ids_rejected_until_next_wave() -> None:
    chat = _client({**DEFAULTS, "memory_model_id": "byok:abc"})
    with pytest.raises(ModelConfigUnavailable) as exc:
        await chat.resolve()
    assert exc.value.code == MEMORY_MODEL_REQUIRED

    emb = _client({**DEFAULTS, "embedding_model_id": "byok:abc"})
    with pytest.raises(ModelConfigUnavailable) as exc2:
        await emb.resolve()
    assert exc2.value.code == VECTOR_MODEL_REQUIRED


def test_embedding_dimensions_from_official_card_or_rejected() -> None:
    assert embedding_dimensions_of("openai/text-embedding-3-small") == 1536
    assert embedding_dimensions_of("text-embedding-3-large") == 3072
    with pytest.raises(ModelConfigUnavailable) as exc:
        embedding_dimensions_of("unknown-provider/no-such-embedding-model")
    assert exc.value.code == VECTOR_MODEL_REQUIRED


async def test_gateway_embedding_model_headers_and_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from uwork_kernel.platform import runtime_auth as auth

    state = RuntimeAuthState("login-a", "gateway-a")
    monkeypatch.setattr(auth, "current", state)
    captured: dict[str, Any] = {}

    async def fake_call_api(self: Any, inputs: Any, **kwargs: Any) -> EmbeddingResponse:
        captured.update(kwargs)
        return EmbeddingResponse(embeddings=[[0.0] * self.dimensions for _ in inputs])

    monkeypatch.setattr(ledger.OpenAIEmbeddingModel, "_call_api", fake_call_api)
    credential = GatewayCredential(
        api_key=GATEWAY_TOKEN_PLACEHOLDER, base_url="http://gateway/v1"
    )
    model = GatewayEmbeddingModel(
        credential=credential, model="text-embedding-3-small", dimensions=1536
    )
    assert model.credential.api_key.get_secret_value() == "gateway-a"
    model.reply_hint = "reply-round-9"
    response = await model(["hello"])
    assert len(response.embeddings) == 1
    headers = captured["extra_headers"]
    assert headers["X-UWork-Reply-Id"] == "reply-round-9"
    assert headers["X-UWork-Request-Id"].startswith("krq")
    assert GatewayCredential.get_embedding_model_class() is GatewayEmbeddingModel


def test_gateway_embedding_model_without_token_sends_no_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from uwork_kernel.platform import runtime_auth as auth

    monkeypatch.setattr(auth, "current", RuntimeAuthState())
    with pytest.raises(HTTPException) as exc:
        GatewayEmbeddingModel(
            credential=GatewayCredential(
                api_key=GATEWAY_TOKEN_PLACEHOLDER, base_url="http://gateway/v1"
            ),
            model="text-embedding-3-small",
            dimensions=1536,
        )
    assert exc.value.status_code == 503
    assert exc.value.detail["code"] == "KERNEL_AUTH_UNAVAILABLE"


def test_gateway_embedding_model_defaults_max_retries_to_zero(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def fake_init(self: Any, **kwargs: Any) -> None:
        captured.update(kwargs)

    monkeypatch.setattr(ledger.OpenAIEmbeddingModel, "__init__", fake_init)
    GatewayEmbeddingModel(
        credential=GatewayCredential(api_key="sk-not-placeholder"),
        model="text-embedding-3-small",
        dimensions=1536,
    )
    assert captured["max_retries"] == 0


def test_gateway_credential_is_official_credential_type() -> None:
    credential = GatewayCredential(api_key="sk-not-placeholder", base_url="http://x/v1")
    assert isinstance(credential, CredentialBase)
    assert credential.type == "uwork_gateway_credential"
