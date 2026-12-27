"""账号级记忆模型/向量模型读取与网关嵌入子类判据（§8.19.1/§9.11/§6.5.6）。"""

from __future__ import annotations

import sys
from typing import Any

import httpx
import pytest
from agentscope.credential import CredentialBase
from agentscope.embedding import EmbeddingResponse
from fastapi import HTTPException

from uwork_kernel.model import gateway as ledger
from uwork_kernel.model import gateway_embedding as embedding_side
from uwork_kernel.model.catalog import (
    REASON_DEFAULTS_UNCONFIGURED,
    REASON_DEFAULTS_UNREACHABLE,
)
from uwork_kernel.model.config import (
    MEMORY_MODEL_REQUIRED,
    VECTOR_MODEL_REQUIRED,
    AccountMemoryModels,
    ModelConfigUnavailable,
)
from uwork_kernel.model.descriptor import (
    REASON_DIMENSION_MISSING,
    REASON_MODEL_UNAVAILABLE,
    parse_embedding_dimensions,
)
from uwork_kernel.model.gateway import (
    GatewayChatModel,
    GatewayCredential,
)
from uwork_kernel.model.gateway_embedding import GatewayEmbeddingModel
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
    "rerank_model_id": None,
    "updated_at": "2026-12-23T00:00:00Z",
}

CATALOG: list[dict[str, Any]] = [
    {
        "model_id": "openai/text-embedding-3-small",
        "is_available": True,
        "embedding_dimensions": 1536,
        "model_purpose": "embedding",
        "billing_profile": "embedding_input",
        "embedding_dimension_options": [512, 1024, 1536],
        "embedding_dimension_default": 1536,
        "capabilities": ["embedding"],
    }
]


def _client(
    payload: dict[str, Any] | None = None,
    *,
    status: int = 200,
    catalog: list[dict[str, Any]] | None = None,
    captured: list[httpx.Request] | None = None,
    error: Exception | None = None,
) -> AccountMemoryModels:
    def handler(request: httpx.Request) -> httpx.Response:
        if captured is not None:
            captured.append(request)
        if error is not None:
            raise error
        if request.url.path == "/api/v1/models":
            return httpx.Response(200, json=catalog if catalog is not None else CATALOG)
        return httpx.Response(status, json=payload if payload is not None else DEFAULTS)

    return AccountMemoryModels(
        "http://cloud.test",
        transport=httpx.MockTransport(handler),
        auth_state=RuntimeAuthState("login-token", "gw-token"),
    )


async def test_resolve_builds_gateway_models_from_defaults() -> None:
    captured: list[httpx.Request] = []
    models = await _client(captured=captured).resolve()
    assert [request.url.path for request in captured] == [
        "/api/v1/model-defaults",
        "/api/v1/models",
        "/api/v1/models",
    ]
    assert captured[0].headers["authorization"] == "Bearer login-token"
    assert isinstance(models.chat_model, GatewayChatModel)
    assert isinstance(models.embedding_model, GatewayEmbeddingModel)
    assert models.memory_model_id == "qwen3.8-flash"
    assert models.embedding_model_id == "openai/text-embedding-3-small"
    # 记忆模型恒 thinking_enable=False（不跟随用户思考档位）
    assert models.chat_model.parameters.thinking_enable is False
    assert models.chat_model.model == "qwen3.8-flash"
    # 平台模型经网关凭证与统一嵌入出口；维度取云端目录 embedding_dimensions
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
    assert exc.value.reason == REASON_DEFAULTS_UNCONFIGURED


async def test_missing_vector_model_explicitly_rejected() -> None:
    client = _client({**DEFAULTS, "embedding_model_id": None})
    with pytest.raises(ModelConfigUnavailable) as exc:
        await client.resolve()
    assert exc.value.code == VECTOR_MODEL_REQUIRED
    assert exc.value.reason == REASON_DEFAULTS_UNCONFIGURED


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
    with pytest.raises(ModelConfigUnavailable) as exc:
        await client.resolve()
    assert exc.value.reason == REASON_DEFAULTS_UNREACHABLE


async def test_custom_model_ids_rejected_without_configured_registry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import uwork_kernel.model.custom as custom_models

    monkeypatch.setattr(custom_models, "_STORE", None)
    monkeypatch.setattr(custom_models, "_SECRETS", None)
    chat = _client({**DEFAULTS, "memory_model_id": "byok:abc"})
    with pytest.raises(ModelConfigUnavailable) as exc:
        await chat.resolve()
    assert exc.value.code == MEMORY_MODEL_REQUIRED
    assert exc.value.reason == REASON_MODEL_UNAVAILABLE

    emb = _client({**DEFAULTS, "embedding_model_id": "byok:abc"})
    with pytest.raises(ModelConfigUnavailable) as exc2:
        await emb.resolve()
    assert exc2.value.code == VECTOR_MODEL_REQUIRED
    assert exc2.value.reason == REASON_MODEL_UNAVAILABLE


def _configure_custom_registry(
    tmp_path,
    monkeypatch: pytest.MonkeyPatch,
):
    import uwork_kernel.model.custom as custom_models
    from tests.support.schema import create_platform_schema
    from uwork_kernel.model.custom_store import CustomModelSecretStore, CustomModelStore

    db = tmp_path / "platform.db"
    create_platform_schema(db)
    store = CustomModelStore(db)
    secrets = CustomModelSecretStore()
    monkeypatch.setattr(custom_models, "_STORE", store)
    monkeypatch.setattr(custom_models, "_SECRETS", secrets)
    return store, secrets


@pytest.mark.parametrize(
    ("protocol", "base_url", "upstream_model", "model_class_name", "credential_base"),
    [
        ("openai", "https://api.example.com/v1", "m-mem", "ByokGatewayChatModel", "v1"),
        (
            "anthropic",
            "https://api.anthropic.com",
            "claude-mem",
            "ByokAnthropicGatewayModel",
            "anthropic",
        ),
    ],
)
async def test_custom_chat_memory_model_uses_existing_byok_channel(
    tmp_path,
    monkeypatch: pytest.MonkeyPatch,
    protocol: str,
    base_url: str,
    upstream_model: str,
    model_class_name: str,
    credential_base: str,
) -> None:
    from uwork_kernel.model.custom_store import BYOK_MODEL_PREFIX

    store, secrets = _configure_custom_registry(tmp_path, monkeypatch)
    row = store.create(
        label="记忆模型",
        provider="custom",
        protocol=protocol,
        base_url=base_url,
        upstream_model=upstream_model,
        context_size=64000,
        supports_thinking=True,
        credential_id=f"cred-memory-{protocol}",
    )
    secrets.put(row.id, "sk-user")
    models = await _client(
        {
            **DEFAULTS,
            "memory_model_id": BYOK_MODEL_PREFIX + row.id,
        }
    ).resolve()
    assert type(models.chat_model).__name__ == model_class_name
    assert models.chat_model.parameters.thinking_enable is False
    assert models.chat_model.model == upstream_model
    assert models.chat_model.preference_key == BYOK_MODEL_PREFIX + row.id
    assert models.chat_model.credential.id == row.credential_id
    assert str(models.chat_model.credential.base_url) == (
        f"http://cloud.test/api/v1/model-gateway/byok/{credential_base}"
    )
    # 凭证占位符由网关令牌解析，真实 BYOK 密钥只在逐调用请求头注入
    assert models.chat_model.credential.api_key.get_secret_value() == "gw-token"
    assert isinstance(models.embedding_model, GatewayEmbeddingModel)


async def test_custom_chat_memory_model_rejects_missing_secret_or_wrong_purpose(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from uwork_kernel.model.custom_store import BYOK_MODEL_PREFIX

    store, _ = _configure_custom_registry(tmp_path, monkeypatch)
    row = store.create(
        label="无密钥",
        provider="custom",
        protocol="openai",
        base_url="https://api.example.com/v1",
        upstream_model="m-mem",
        context_size=64000,
        supports_thinking=False,
        credential_id="cred-nosecret",
    )
    with pytest.raises(ModelConfigUnavailable) as exc:
        await _client(
            {**DEFAULTS, "memory_model_id": BYOK_MODEL_PREFIX + row.id}
        ).resolve()
    assert exc.value.code == MEMORY_MODEL_REQUIRED
    assert exc.value.reason == REASON_MODEL_UNAVAILABLE

    embedding_row = store.create(
        label="向量用途",
        provider="custom",
        protocol="openai",
        base_url="http://127.0.0.1:11434",
        upstream_model="nomic-embed-text",
        context_size=8192,
        supports_thinking=False,
        credential_id="cred-embedding-purpose",
        purpose="embedding",
        dimensions=768,
    )
    with pytest.raises(ModelConfigUnavailable) as exc2:
        await _client(
            {**DEFAULTS, "memory_model_id": BYOK_MODEL_PREFIX + embedding_row.id}
        ).resolve()
    assert exc2.value.code == MEMORY_MODEL_REQUIRED
    assert exc2.value.reason == REASON_MODEL_UNAVAILABLE


async def test_custom_embedding_model_uses_official_ollama_direct_connection(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import sqlite3
    from types import SimpleNamespace

    from agentscope.credential import OllamaCredential
    from agentscope.embedding import OllamaEmbeddingModel

    from uwork_kernel.model.custom_store import BYOK_MODEL_PREFIX

    store, _ = _configure_custom_registry(tmp_path, monkeypatch)
    row = store.create(
        label="本地向量",
        provider="custom",
        protocol="openai",
        base_url="http://127.0.0.1:11434",
        upstream_model="nomic-embed-text",
        context_size=8192,
        supports_thinking=False,
        credential_id="cred-local-embedding",
        purpose="embedding",
        dimensions=768,
    )
    from types import ModuleType

    fake_clients: list[Any] = []

    class FakeOllamaClient:
        def __init__(self, host: str | None = None) -> None:
            self.host = host
            self._client = SimpleNamespace(base_url=host or "http://localhost:11434")
            self.embed_calls: list[dict[str, Any]] = []

        async def embed(self, **kwargs: Any) -> Any:
            self.embed_calls.append(kwargs)
            return SimpleNamespace(
                embeddings=[[0.1] * int(kwargs["dimensions"])],
                prompt_eval_count=2,
            )

    def fake_async_client(host: str | None = None) -> FakeOllamaClient:
        client = FakeOllamaClient(host)
        fake_clients.append(client)
        return client

    fake_ollama = ModuleType("ollama")
    fake_ollama.AsyncClient = fake_async_client  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "ollama", fake_ollama)

    requests: list[httpx.Request] = []
    models = await _client(
        {**DEFAULTS, "embedding_model_id": BYOK_MODEL_PREFIX + row.id},
        captured=requests,
    ).resolve()
    # 解析只读账号默认配置与模型目录（窗口）；不经网关、不触发预检或建轮
    assert [request.url.path for request in requests] == [
        "/api/v1/model-defaults",
        "/api/v1/models",
    ]
    assert isinstance(models.embedding_model, OllamaEmbeddingModel)
    assert not isinstance(models.embedding_model, GatewayEmbeddingModel)
    credential = models.embedding_model.credential
    assert isinstance(credential, OllamaCredential)
    assert not isinstance(credential, GatewayCredential)
    assert credential.host == "http://127.0.0.1:11434"
    assert models.embedding_model.model == "nomic-embed-text"
    assert models.embedding_model.dimensions == 768
    assert not hasattr(models.embedding_model, "_gateway_headers")

    assert len(fake_clients) == 1
    fake_client = fake_clients[0]
    assert fake_client.host == "http://127.0.0.1:11434"
    response = await models.embedding_model(["hello"])
    assert len(response.embeddings) == 1
    # 本机直连请求只带 Ollama 参数，不含网关/BYOK/轮归属头
    assert fake_client.embed_calls == [
        {
            "input": ["hello"],
            "model": "nomic-embed-text",
            "dimensions": 768,
        }
    ]
    with sqlite3.connect(tmp_path / "platform.db") as conn:
        assert conn.execute(
            "SELECT COUNT(*) FROM business_pending_reply"
        ).fetchone()[0] == 0
        assert conn.execute(
            "SELECT COUNT(*) FROM business_settle_outbox"
        ).fetchone()[0] == 0


async def test_custom_embedding_model_rejects_missing_or_invalid_dimension(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import sqlite3

    from uwork_kernel.model.custom_store import BYOK_MODEL_PREFIX

    store, _ = _configure_custom_registry(tmp_path, monkeypatch)
    db = tmp_path / "platform.db"
    with sqlite3.connect(db) as conn:
        conn.execute(
            "INSERT INTO business_custom_model (id, label, provider, protocol, base_url,"
            " upstream_model, context_size, supports_thinking, purpose, dimensions, enabled,"
            " credential_id, created_at, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                "legacyembed",
                "存量无维度",
                "custom",
                "openai",
                "http://127.0.0.1:11434",
                "nomic-embed-text",
                8192,
                0,
                "embedding",
                None,
                1,
                "cred-legacy-embed",
                "2026-12-23T00:00:00+00:00",
                "2026-12-23T00:00:00+00:00",
            ),
        )
        conn.commit()
    with pytest.raises(ModelConfigUnavailable) as exc:
        await _client(
            {**DEFAULTS, "embedding_model_id": BYOK_MODEL_PREFIX + "legacyembed"}
        ).resolve()
    assert exc.value.code == VECTOR_MODEL_REQUIRED
    assert exc.value.reason == REASON_DIMENSION_MISSING

    with sqlite3.connect(db) as conn:
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO business_custom_model (id, label, provider, protocol, base_url,"
                " upstream_model, context_size, supports_thinking, purpose, dimensions,"
                " enabled, credential_id, created_at, updated_at)"
                " VALUES ('badzero', '非法维度', 'custom', 'openai',"
                " 'http://127.0.0.1:11434', 'nomic-embed-text', 8192, 0, 'embedding', 0,"
                " 1, 'cred-bad-zero', '2026-12-23T00:00:00+00:00',"
                " '2026-12-23T00:00:00+00:00')"
            )

    with pytest.raises(ModelConfigUnavailable) as missing:
        await _client(
            {**DEFAULTS, "embedding_model_id": BYOK_MODEL_PREFIX + "no-such-row"}
        ).resolve()
    assert missing.value.code == VECTOR_MODEL_REQUIRED
    assert missing.value.reason == REASON_MODEL_UNAVAILABLE

    chat_row = store.create(
        label="对话用途",
        provider="custom",
        protocol="openai",
        base_url="https://api.example.com/v1",
        upstream_model="m-chat",
        context_size=64000,
        supports_thinking=False,
        credential_id="cred-chat-as-embedding",
    )
    with pytest.raises(ModelConfigUnavailable) as wrong_purpose:
        await _client(
            {**DEFAULTS, "embedding_model_id": BYOK_MODEL_PREFIX + chat_row.id}
        ).resolve()
    assert wrong_purpose.value.code == VECTOR_MODEL_REQUIRED
    assert wrong_purpose.value.reason == REASON_MODEL_UNAVAILABLE


async def test_platform_embedding_dimensions_come_from_catalog_not_official_card() -> None:
    """平台维度取目录 embedding_dimensions：非官方卡值优先，缺失不猜维度。"""
    catalog = [
        {
            "model_id": "openai/text-embedding-3-small",
            "is_available": True,
            "embedding_dimensions": 1024,
            "model_purpose": "embedding",
            "billing_profile": "embedding_input",
            "embedding_dimension_options": [512, 1024],
            "embedding_dimension_default": 1024,
        }
    ]
    models = await _client(catalog=catalog).resolve()
    assert models.embedding_model.dimensions == 1024  # 非官方卡 1536

    with pytest.raises(ModelConfigUnavailable) as exc:
        await _client(
            catalog=[
                {
                    "model_id": "openai/text-embedding-3-small",
                    "is_available": False,
                    "embedding_dimensions": None,
                    "model_purpose": "embedding",
                    "billing_profile": "embedding_input",
                    "embedding_dimension_options": [512, 1024],
                    "embedding_dimension_default": 1024,
                }
            ]
        ).resolve()
    assert exc.value.code == VECTOR_MODEL_REQUIRED
    assert exc.value.reason == REASON_DIMENSION_MISSING


async def test_platform_embedding_missing_from_catalog_rejected_even_with_official_card() -> None:
    """移除官方嵌入卡作为维度来源：目录无该模型即不可用，不回落卡片维度。"""
    with pytest.raises(ModelConfigUnavailable) as exc:
        await _client(
            {**DEFAULTS, "embedding_model_id": "text-embedding-3-large"},
            catalog=[],
        ).resolve()
    assert exc.value.code == VECTOR_MODEL_REQUIRED
    assert exc.value.reason == REASON_MODEL_UNAVAILABLE

    with pytest.raises(ModelConfigUnavailable) as unavailable:
        await _client(
            catalog=[
                {
                    "model_id": "openai/text-embedding-3-small",
                    "is_available": False,
                    "embedding_dimensions": 1536,
                    "model_purpose": "embedding",
                    "billing_profile": "embedding_input",
                    "embedding_dimension_options": [512, 1536],
                    "embedding_dimension_default": 1536,
                }
            ]
        ).resolve()
    assert unavailable.value.code == VECTOR_MODEL_REQUIRED
    assert unavailable.value.reason == REASON_MODEL_UNAVAILABLE


async def test_resolve_platform_rerank_model_unconfigured_returns_none() -> None:
    models = _client()
    assert await models.resolve_platform_rerank_model() is None


async def test_resolve_platform_rerank_model_validates_and_builds_gateway_model() -> None:
    rerank_id = "dashscope/qwen3-rerank"
    catalog = [
        *CATALOG,
        {
            "model_id": rerank_id,
            "is_available": True,
            "model_purpose": "rerank",
            "billing_profile": "rerank_input",
        },
    ]
    models = _client({**DEFAULTS, "rerank_model_id": rerank_id}, catalog=catalog)
    rerank = await models.resolve_platform_rerank_model()
    assert isinstance(rerank, ledger.GatewayRerankModel)
    assert rerank.model == rerank_id
    assert rerank.max_retries == 0

    wrong_purpose = _client(
        {**DEFAULTS, "rerank_model_id": "openai/text-embedding-3-small"},
        catalog=CATALOG,
    )
    with pytest.raises(ModelConfigUnavailable) as wrong:
        await wrong_purpose.resolve_platform_rerank_model()
    assert wrong.value.reason == REASON_MODEL_UNAVAILABLE

    unavailable = _client(
        {**DEFAULTS, "rerank_model_id": rerank_id},
        catalog=[{**catalog[1], "is_available": False}],
    )
    with pytest.raises(ModelConfigUnavailable) as down:
        await unavailable.resolve_platform_rerank_model()
    assert down.value.reason == REASON_MODEL_UNAVAILABLE

    with pytest.raises(ModelConfigUnavailable) as unreachable:
        await _client(
            {**DEFAULTS, "rerank_model_id": rerank_id},
            error=httpx.ConnectError("unreachable"),
        ).resolve_platform_rerank_model()
    assert unreachable.value.reason == REASON_DEFAULTS_UNREACHABLE


def test_parse_embedding_dimensions_accepts_positive_int_only() -> None:
    assert parse_embedding_dimensions(1536) == 1536
    for raw in (None, 0, -1, True, "1536", 15.5):
        assert parse_embedding_dimensions(raw) is None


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

    monkeypatch.setattr(embedding_side.OpenAIEmbeddingModel, "_call_api", fake_call_api)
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

    monkeypatch.setattr(embedding_side.OpenAIEmbeddingModel, "__init__", fake_init)
    model = GatewayEmbeddingModel(
        credential=GatewayCredential(api_key="sk-not-placeholder"),
        model="text-embedding-3-small",
        dimensions=1536,
    )
    assert captured["max_retries"] == 0
    assert model.client.max_retries == 0


def test_gateway_credential_is_official_credential_type() -> None:
    credential = GatewayCredential(api_key="sk-not-placeholder", base_url="http://x/v1")
    assert isinstance(credential, CredentialBase)
    assert credential.type == "uwork_gateway_credential"


async def test_platform_memory_model_uses_catalog_context_window() -> None:
    catalog = [
        {
            "model_id": "qwen3.8-flash",
            "is_available": True,
            "capabilities": ["text"],
            "context_window": 65536,
        },
        *CATALOG,
    ]
    models = await _client(
        {**DEFAULTS, "memory_model_id": "qwen3.8-flash"},
        catalog=catalog,
    ).resolve()
    assert isinstance(models.chat_model, GatewayChatModel)
    assert models.chat_model.context_size == 65536
