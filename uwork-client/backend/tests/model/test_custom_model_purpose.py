"""自定义模型用途维度与能力标签判据（§8.19.3/§9.11）。"""

from __future__ import annotations

import contextlib
from collections.abc import AsyncIterator
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

import uwork_kernel.model.custom as custom_models
from tests.support.schema import create_platform_schema
from uwork_kernel.model.catalog import custom_model_capabilities, merged_models
from uwork_kernel.model.custom import custom_model_views
from uwork_kernel.model.custom_store import (
    CUSTOM_MODEL_PURPOSE_INVALID,
    CustomModelDimensionsInvalid,
    CustomModelSecretStore,
    CustomModelStore,
)


def _configure_store(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> tuple[CustomModelStore, CustomModelSecretStore]:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    store = CustomModelStore(db)
    secrets = CustomModelSecretStore()
    monkeypatch.setattr(custom_models, "_STORE", store)
    monkeypatch.setattr(custom_models, "_SECRETS", secrets)
    return store, secrets


@contextlib.asynccontextmanager
async def _api_client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[httpx.AsyncClient]:
    from uwork_kernel.assembly.app import build_app
    from uwork_kernel.platform.identity import sign_ticket
    from uwork_kernel.platform.runtime_auth import RuntimeAuthState

    secret = b"custom-purpose-secret-0123456789ab"
    account = "qz4m2xk7ab3c"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    monkeypatch.setattr(custom_models, "_STORE", None)
    monkeypatch.setattr(custom_models, "_SECRETS", None)
    app = build_app(
        tmp_path / "data-root",
        secret=secret,
        server_url="http://127.0.0.1:1",
        account_id=account,
        auth_state=RuntimeAuthState(),
    )
    headers = {"x-uwork-kernel-ticket": sign_ticket(secret, account)}
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://kernel",
            headers={**headers, "x-user-id": account},
            trust_env=False,
        ) as client:
            yield client


def _payload(**overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "provider": "custom",
        "protocol": "openai",
        "base_url": "https://api.example.com/v1",
        "upstream_model": "m-a",
        "credential_id": "cred-purpose",
    }
    payload.update(overrides)
    return payload


async def test_create_defaults_chat_and_views_expose_purpose(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with _api_client(tmp_path, monkeypatch) as client:
        created = await client.post("/v1/custom-models", json=_payload())
        assert created.status_code == 201, created.text
        assert created.json()["purpose"] == "chat"

        embedding = await client.post(
            "/v1/custom-models",
            json=_payload(
                credential_id="cred-embedding",
                upstream_model="nomic-embed-text",
                purpose="embedding",
                dimensions=768,
            ),
        )
        assert embedding.status_code == 201, embedding.text
        assert embedding.json()["purpose"] == "embedding"
        assert embedding.json()["dimensions"] == 768

        listed = (await client.get("/v1/custom-models")).json()["custom_models"]
        assert sorted((row["purpose"], row["dimensions"]) for row in listed) == [
            ("chat", None),
            ("embedding", 768),
        ]


@pytest.mark.parametrize(
    "overrides",
    [
        {
            "purpose": "embedding",
            "protocol": "anthropic",
            "base_url": "https://api.anthropic.com",
            "dimensions": 768,
        },
        {"purpose": "rerank", "protocol": "openai"},
        {"purpose": "", "protocol": "openai"},
        {"purpose": "embedding"},
        {"purpose": "embedding", "dimensions": 0},
        {"purpose": "embedding", "dimensions": -768},
        {"dimensions": 1536},
    ],
)
async def test_create_rejects_invalid_purpose_without_write(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    overrides: dict[str, object],
) -> None:
    async with _api_client(tmp_path, monkeypatch) as client:
        rejected = await client.post("/v1/custom-models", json=_payload(**overrides))
        assert rejected.status_code == 422, rejected.text
        assert rejected.json()["detail"]["code"] == CUSTOM_MODEL_PURPOSE_INVALID
        listed = (await client.get("/v1/custom-models")).json()["custom_models"]
        assert listed == []


async def test_patch_purpose_validates_and_persists(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with _api_client(tmp_path, monkeypatch) as client:
        openai_row = await client.post("/v1/custom-models", json=_payload())
        assert openai_row.status_code == 201, openai_row.text
        openai_id = openai_row.json()["id"]

        missing_dimension = await client.patch(
            f"/v1/custom-models/{openai_id}", json={"purpose": "embedding"}
        )
        assert missing_dimension.status_code == 422, missing_dimension.text
        assert (
            missing_dimension.json()["detail"]["code"] == CUSTOM_MODEL_PURPOSE_INVALID
        )

        patched = await client.patch(
            f"/v1/custom-models/{openai_id}",
            json={"purpose": "embedding", "dimensions": 768},
        )
        assert patched.status_code == 200, patched.text
        assert patched.json()["purpose"] == "embedding"
        assert patched.json()["dimensions"] == 768

        invalid = await client.patch(
            f"/v1/custom-models/{openai_id}", json={"purpose": "bogus"}
        )
        assert invalid.status_code == 422, invalid.text
        assert invalid.json()["detail"]["code"] == CUSTOM_MODEL_PURPOSE_INVALID

        invalid_dimension = await client.patch(
            f"/v1/custom-models/{openai_id}", json={"dimensions": 0}
        )
        assert invalid_dimension.status_code == 422, invalid_dimension.text
        assert (
            invalid_dimension.json()["detail"]["code"] == CUSTOM_MODEL_PURPOSE_INVALID
        )

        chat_with_dimensions = await client.patch(
            f"/v1/custom-models/{openai_id}", json={"purpose": "chat"}
        )
        assert chat_with_dimensions.status_code == 422, chat_with_dimensions.text
        assert (
            chat_with_dimensions.json()["detail"]["code"] == CUSTOM_MODEL_PURPOSE_INVALID
        )

        cleared = await client.patch(
            f"/v1/custom-models/{openai_id}",
            json={"purpose": "chat", "dimensions": None},
        )
        assert cleared.status_code == 200, cleared.text
        assert cleared.json()["purpose"] == "chat"
        assert cleared.json()["dimensions"] is None

        listed = (await client.get("/v1/custom-models")).json()["custom_models"]
        assert [(row["id"], row["purpose"], row["dimensions"]) for row in listed] == [
            (openai_id, "chat", None)
        ]

        anthropic_row = await client.post(
            "/v1/custom-models",
            json=_payload(
                credential_id="cred-anthropic",
                protocol="anthropic",
                base_url="https://api.anthropic.com",
            ),
        )
        assert anthropic_row.status_code == 201, anthropic_row.text
        anthropic_id = anthropic_row.json()["id"]
        rejected = await client.patch(
            f"/v1/custom-models/{anthropic_id}",
            json={"purpose": "embedding", "dimensions": 768},
        )
        assert rejected.status_code == 422, rejected.text
        assert rejected.json()["detail"]["code"] == CUSTOM_MODEL_PURPOSE_INVALID
        listed = {
            row["id"]: (row["purpose"], row["dimensions"])
            for row in (await client.get("/v1/custom-models")).json()["custom_models"]
        }
        assert listed[anthropic_id] == ("chat", None)


def test_store_enforces_dimension_purpose_invariant(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    store = CustomModelStore(db)
    base = {
        "label": "本地向量",
        "provider": "custom",
        "protocol": "openai",
        "base_url": "http://127.0.0.1:11434",
        "upstream_model": "nomic-embed-text",
        "context_size": 8192,
        "supports_thinking": False,
        "credential_id": "cred-store-dim",
    }
    with pytest.raises(CustomModelDimensionsInvalid):
        store.create(**base, purpose="embedding")
    with pytest.raises(CustomModelDimensionsInvalid):
        store.create(**base, purpose="embedding", dimensions=0)
    with pytest.raises(CustomModelDimensionsInvalid):
        store.create(**base, dimensions=1536)
    row = store.create(**base, purpose="embedding", dimensions=768)
    assert row.dimensions == 768
    with pytest.raises(CustomModelDimensionsInvalid):
        store.update(row.id, purpose="chat")
    updated = store.update(row.id, purpose="chat", dimensions=None)
    assert updated.purpose == "chat"
    assert updated.dimensions is None


def test_custom_views_map_capabilities_and_source_by_purpose(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store, _ = _configure_store(tmp_path, monkeypatch)
    chat_row = store.create(
        label="对话模型",
        provider="custom",
        protocol="openai",
        base_url="https://api.example.com/v1",
        upstream_model="m-chat",
        context_size=64000,
        supports_thinking=False,
        credential_id="cred-chat-view",
    )
    embedding_row = store.create(
        label="本地向量",
        provider="custom",
        protocol="openai",
        base_url="http://127.0.0.1:11434",
        upstream_model="nomic-embed-text",
        context_size=8192,
        supports_thinking=False,
        credential_id="cred-local-view",
        purpose="embedding",
        dimensions=768,
    )
    assert custom_model_capabilities(embedding_row.purpose) == ["embedding"]
    decision_row = store.create(
        label="内网决策",
        provider="custom",
        protocol="systemone",
        base_url="https://decision.intra.example/systemone",
        upstream_model="decision-model",
        context_size=8192,
        supports_thinking=False,
        credential_id="cred-decision-view",
        purpose="decision",
    )
    assert custom_model_capabilities(decision_row.purpose) == []
    views = {view["model_id"]: view for view in custom_model_views()}
    chat_view = views["byok:" + chat_row.id]
    embedding_view = views["byok:" + embedding_row.id]
    decision_view = views["byok:" + decision_row.id]
    assert chat_view["purpose"] == "chat"
    assert chat_view["dimensions"] is None
    assert chat_view["capabilities"] == ["text"]
    assert chat_view["source"] == "custom"
    assert embedding_view["purpose"] == "embedding"
    assert embedding_view["dimensions"] == 768
    assert embedding_view["capabilities"] == ["embedding"]
    assert "text" not in embedding_view["capabilities"]
    assert embedding_view["source"] == "custom"
    assert decision_view["purpose"] == "decision"
    assert decision_view["dimensions"] is None
    assert decision_view["capabilities"] == []
    assert decision_view["source"] == "custom"

    platform = merged_models(
        [{"model_id": "openai/text-embedding-3-small", "capabilities": ["embedding"]}],
        [],
    )[0]
    assert platform.capabilities == ["embedding"]
    assert embedding_view["source"] != "platform"


async def test_models_endpoint_distinguishes_platform_and_local_tier(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from uwork_kernel.api.models import build_models_router

    store, _ = _configure_store(tmp_path, monkeypatch)
    local_row = store.create(
        label="本地向量",
        provider="custom",
        protocol="openai",
        base_url="http://127.0.0.1:11434",
        upstream_model="nomic-embed-text",
        context_size=8192,
        supports_thinking=False,
        credential_id="cred-local-catalog",
        purpose="embedding",
        dimensions=768,
    )

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json=[
                {
                    "model_id": "openai/text-embedding-3-small",
                    "capabilities": ["embedding"],
                }
            ],
        )

    app = FastAPI()
    app.include_router(
        build_models_router("http://cloud.test", transport=httpx.MockTransport(handler))
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://kernel"
    ) as client:
        response = await client.get("/v1/models")
    assert response.status_code == 200
    rows = {row["model_id"]: row for row in response.json()["models"]}
    platform = rows["openai/text-embedding-3-small"]
    local = rows["byok:" + local_row.id]
    assert platform["source"] == "platform"
    assert platform["capabilities"] == ["embedding"]
    assert local["source"] == "custom"
    assert local["purpose"] == "embedding"
    assert local["dimensions"] == 768
    assert local["capabilities"] == ["embedding"]


async def test_create_decision_model_requires_systemone_and_no_dimensions(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with _api_client(tmp_path, monkeypatch) as client:
        created = await client.post(
            "/v1/custom-models",
            json=_payload(
                credential_id="cred-decision",
                protocol="systemone",
                base_url="https://decision.intra.example/systemone",
                upstream_model="decision-model",
                purpose="decision",
            ),
        )
        assert created.status_code == 201, created.text
        assert created.json()["purpose"] == "decision"
        assert created.json()["protocol"] == "systemone"
        assert created.json()["credential_type"] == "uwork_byok_systemone_credential"
        assert created.json()["dimensions"] is None

        for overrides in (
            {"purpose": "decision", "protocol": "openai"},
            {"purpose": "decision", "protocol": "anthropic"},
            {
                "purpose": "decision",
                "protocol": "systemone",
                "credential_id": "cred-decision-dim",
                "dimensions": 1536,
            },
        ):
            rejected = await client.post("/v1/custom-models", json=_payload(**overrides))
            assert rejected.status_code == 422, rejected.text
            assert rejected.json()["detail"]["code"] == CUSTOM_MODEL_PURPOSE_INVALID

        listed = (await client.get("/v1/custom-models")).json()["custom_models"]
        assert [(row["purpose"], row["protocol"]) for row in listed] == [
            ("decision", "systemone")
        ]

        openai_row = await client.post(
            "/v1/custom-models",
            json=_payload(credential_id="cred-chat", upstream_model="m-chat"),
        )
        assert openai_row.status_code == 201, openai_row.text
        rejected_patch = await client.patch(
            f"/v1/custom-models/{openai_row.json()['id']}",
            json={"purpose": "decision"},
        )
        assert rejected_patch.status_code == 422, rejected_patch.text
        assert rejected_patch.json()["detail"]["code"] == CUSTOM_MODEL_PURPOSE_INVALID
