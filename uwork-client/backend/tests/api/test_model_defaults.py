"""账号级模型默认配置只读端点判据（GET /v1/model-defaults；§9.11；US-CLI-104）。

- 平台默认模型只读解析：展示名/来源/维度（维度取云端目录 embedding_dimensions），
  不构造模型实例、不触发额外云端调用；
- 云端不可达、未登录、非 2xx、形状非法与未配置：如实返回 null／available=false＋reason，
  不编造默认值、不回落假模型名；
- 自定义对话/向量模型：按本机登记（启用态/用途/密钥/维度/本地档依赖）判定可用性；
- 账号运行时装配面已挂载该端点。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI

import uwork_kernel.api.model_defaults as model_defaults
import uwork_kernel.model.custom as custom_models
from tests.support.schema import create_platform_schema
from uwork_kernel.api.model_defaults import (
    DEFAULTS_UNREACHABLE_REASON,
    build_model_defaults_router,
)
from uwork_kernel.model.custom_store import CustomModelSecretStore, CustomModelStore
from uwork_kernel.platform.runtime_auth import RuntimeAuthState

DEFAULTS: dict[str, Any] = {
    "version": 3,
    "memory_model_id": "qwen3.8-flash",
    "embedding_model_id": "openai/text-embedding-3-small",
    "rerank_model_id": "dashscope/qwen3-rerank",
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
    },
    {
        "model_id": "dashscope/qwen3-rerank",
        "is_available": True,
        "model_purpose": "rerank",
        "billing_profile": "rerank_input",
        "capabilities": ["rerank"],
    },
]

AUTH = RuntimeAuthState("login-token", "gw-token")


def _store(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> tuple[CustomModelStore, CustomModelSecretStore]:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    store = CustomModelStore(db)
    secrets = CustomModelSecretStore()
    monkeypatch.setattr(custom_models, "_STORE", store)
    monkeypatch.setattr(custom_models, "_SECRETS", secrets)
    return store, secrets


def _app(
    payload: dict[str, Any] | None = None,
    *,
    status: int = 200,
    catalog: list[dict[str, Any]] | None = None,
    catalog_status: int = 200,
    error: Exception | None = None,
    auth_state: RuntimeAuthState | None = None,
) -> tuple[FastAPI, list[httpx.Request]]:
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        if error is not None:
            raise error
        if request.url.path == "/api/v1/models":
            return httpx.Response(
                catalog_status,
                json=catalog if catalog is not None else CATALOG,
            )
        return httpx.Response(status, json=payload if payload is not None else DEFAULTS)

    app = FastAPI()
    app.include_router(
        build_model_defaults_router(
            "http://cloud.test",
            auth_state=auth_state if auth_state is not None else AUTH,
            transport=httpx.MockTransport(handler),
        )
    )
    return app, captured


async def _get(app: FastAPI) -> dict[str, Any]:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://kernel", trust_env=False
    ) as client:
        response = await client.get("/v1/model-defaults")
    assert response.status_code == 200, response.text
    return response.json()


async def test_platform_defaults_resolved_read_only() -> None:
    app, captured = _app()
    body = await _get(app)
    assert body["version"] == 3
    assert body["updated_at"] == "2026-12-23T00:00:00Z"
    assert body["memory_model"] == {
        "model_id": "qwen3.8-flash",
        "label": "Qwen3.8-Flash",
        "source": "platform",
        "available": True,
        "reason": None,
    }
    assert body["embedding_model"] == {
        "model_id": "openai/text-embedding-3-small",
        "label": "Openai/text-Embedding-3-Small",
        "source": "platform",
        "available": True,
        "reason": None,
        "dimensions": 1536,
    }
    assert body["rerank_model"] == {
        "model_id": "dashscope/qwen3-rerank",
        "label": "Dashscope/qwen3-Rerank",
        "source": "platform",
        "available": True,
        "reason": None,
    }
    # 只读解析：读取默认配置与云端目录（维度取目录 embedding_dimensions），不构造模型实例
    assert [str(request.url.path) for request in captured] == [
        "/api/v1/model-defaults",
        "/api/v1/models",
    ]


async def test_unconfigured_defaults_report_missing_without_fake_names() -> None:
    app, _ = _app(
        {"version": 0, "memory_model_id": None, "embedding_model_id": None,
         "rerank_model_id": None, "updated_at": None}
    )
    body = await _get(app)
    assert body["version"] == 0
    assert body["updated_at"] is None
    assert body["memory_model"] == {
        "model_id": None,
        "label": None,
        "source": None,
        "available": False,
        "reason": "账号级记忆模型未配置",
    }
    assert body["embedding_model"] == {
        "model_id": None,
        "label": None,
        "source": None,
        "available": False,
        "reason": "账号级向量模型未配置",
        "dimensions": None,
    }
    assert body["rerank_model"] == {
        "model_id": None,
        "label": None,
        "source": None,
        "available": False,
        "reason": "账号级默认重排模型未配置",
    }
    assert body["decision_model"] == {
        "model_id": None,
        "label": None,
        "source": None,
        "available": False,
        "reason": "账号级默认决策模型未配置",
    }


@pytest.mark.parametrize(
    ("kwargs"),
    [
        {"error": httpx.ConnectError("unreachable")},
        {"status": 503, "payload": {}},
        {"payload": {"version": "bad"}},
        {"auth_state": RuntimeAuthState()},
    ],
)
async def test_unreachable_or_invalid_defaults_report_unavailable(kwargs: dict[str, Any]) -> None:
    app, _ = _app(**kwargs)
    body = await _get(app)
    assert body["version"] == 0
    assert body["updated_at"] is None
    expected = {
        "model_id": None,
        "label": None,
        "source": None,
        "available": False,
        "reason": DEFAULTS_UNREACHABLE_REASON,
    }
    assert body["memory_model"] == expected
    assert body["embedding_model"] == {**expected, "dimensions": None}
    assert body["rerank_model"] == expected
    assert body["decision_model"] == expected


DECISION_CATALOG: list[dict[str, Any]] = [
    {
        "model_id": "dashscope/decision-model",
        "is_available": True,
        "model_purpose": "decision",
        "billing_profile": "decision_input",
    },
]


async def test_platform_decision_model_status_by_descriptor() -> None:
    unconfigured, _ = _app()
    body = await _get(unconfigured)
    assert body["decision_model"] == {
        "model_id": None,
        "label": None,
        "source": None,
        "available": False,
        "reason": "账号级默认决策模型未配置",
    }

    ready, _ = _app(
        {**DEFAULTS, "decision_model_id": "dashscope/decision-model"},
        catalog=[*CATALOG, *DECISION_CATALOG],
    )
    ready_body = await _get(ready)
    assert ready_body["decision_model"] == {
        "model_id": "dashscope/decision-model",
        "label": "Dashscope/decision-Model",
        "source": "platform",
        "available": True,
        "reason": None,
    }

    wrong_purpose, _ = _app(
        {**DEFAULTS, "decision_model_id": "openai/text-embedding-3-small"},
        catalog=[*CATALOG, *DECISION_CATALOG],
    )
    wrong_body = await _get(wrong_purpose)
    assert wrong_body["decision_model"]["available"] is False
    assert wrong_body["decision_model"]["reason"] == (
        "模型用途或计价形态不是决策模型：openai/text-embedding-3-small"
    )

    unavailable, _ = _app(
        {**DEFAULTS, "decision_model_id": "dashscope/decision-model"},
        catalog=[
            *CATALOG,
            {**DECISION_CATALOG[0], "is_available": False},
        ],
    )
    down = await _get(unavailable)
    assert down["decision_model"]["available"] is False
    assert down["decision_model"]["reason"] == "决策模型不可用：dashscope/decision-model"


async def test_custom_decision_model_status_reflects_registry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store, secrets = _store(tmp_path, monkeypatch)
    row = store.create(
        label="内网决策模型",
        provider="custom",
        protocol="systemone",
        base_url="https://decision.intra.example/systemone",
        upstream_model="decision-model",
        context_size=8192,
        supports_thinking=False,
        credential_id="cred-decision",
        purpose="decision",
    )
    model_id = f"byok:{row.id}"
    app, _ = _app({**DEFAULTS, "decision_model_id": model_id})

    missing_secret = await _get(app)
    assert missing_secret["decision_model"] == {
        "model_id": model_id,
        "label": "内网决策模型",
        "source": "custom",
        "available": False,
        "reason": f"自定义决策模型密钥尚未就绪：{model_id}",
    }

    secrets.put(row.id, "sk-user")
    ready = await _get(app)
    assert ready["decision_model"] == {
        "model_id": model_id,
        "label": "内网决策模型",
        "source": "custom",
        "available": True,
        "reason": None,
    }

    store.update(row.id, enabled=False)
    disabled = await _get(app)
    assert disabled["decision_model"]["available"] is False
    assert disabled["decision_model"]["reason"] == f"自定义决策模型不可用：{model_id}"


async def test_enabled_custom_decision_overrides_platform_default(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store, secrets = _store(tmp_path, monkeypatch)
    row = store.create(
        label="内网决策模型",
        provider="custom",
        protocol="systemone",
        base_url="https://decision.intra.example/systemone",
        upstream_model="decision-model",
        context_size=8192,
        supports_thinking=False,
        credential_id="cred-decision-override",
        purpose="decision",
    )
    secrets.put(row.id, "sk-user")
    custom_id = f"byok:{row.id}"
    app, _ = _app(
        {**DEFAULTS, "decision_model_id": "dashscope/decision-model"},
        catalog=[*CATALOG, *DECISION_CATALOG],
    )
    body = await _get(app)
    assert body["decision_model"] == {
        "model_id": custom_id,
        "label": "内网决策模型",
        "source": "custom",
        "available": True,
        "reason": None,
    }

    store.update(row.id, enabled=False)
    fallback = await _get(app)
    assert fallback["decision_model"] == {
        "model_id": "dashscope/decision-model",
        "label": "Dashscope/decision-Model",
        "source": "platform",
        "available": True,
        "reason": None,
    }


async def test_custom_decision_with_non_systemone_protocol_reports_unavailable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store, secrets = _store(tmp_path, monkeypatch)
    row = store.create(
        label="协议不符决策模型",
        provider="custom",
        protocol="openai",
        base_url="https://decision.intra.example/systemone",
        upstream_model="decision-model",
        context_size=8192,
        supports_thinking=False,
        credential_id="cred-decision-protocol",
        purpose="decision",
    )
    secrets.put(row.id, "sk-user")
    model_id = f"byok:{row.id}"
    app, _ = _app({**DEFAULTS, "decision_model_id": model_id})
    body = await _get(app)
    assert body["decision_model"]["available"] is False
    assert body["decision_model"]["reason"] == f"自定义决策模型不可用：{model_id}"


async def test_custom_chat_model_status_reflects_registry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store, secrets = _store(tmp_path, monkeypatch)
    row = store.create(
        label="我的对话模型",
        provider="custom",
        protocol="openai",
        base_url="https://api.example.com/v1",
        upstream_model="m-a",
        context_size=128000,
        supports_thinking=False,
        credential_id="cred-chat",
        purpose="chat",
    )
    model_id = f"byok:{row.id}"
    app, _ = _app({**DEFAULTS, "memory_model_id": model_id})

    missing_secret = await _get(app)
    assert missing_secret["memory_model"] == {
        "model_id": model_id,
        "label": "我的对话模型",
        "source": "custom",
        "available": False,
        "reason": f"自定义记忆模型密钥尚未就绪：{model_id}",
    }

    secrets.put(row.id, "sk-user")
    ready = await _get(app)
    assert ready["memory_model"] == {
        "model_id": model_id,
        "label": "我的对话模型",
        "source": "custom",
        "available": True,
        "reason": None,
    }

    store.update(row.id, enabled=False)
    disabled = await _get(app)
    assert disabled["memory_model"]["available"] is False
    assert disabled["memory_model"]["reason"] == f"自定义记忆模型不可用：{model_id}"


async def test_unknown_custom_model_reports_unavailable_without_label(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _store(tmp_path, monkeypatch)
    app, _ = _app({**DEFAULTS, "memory_model_id": "byok:missing"})
    body = await _get(app)
    assert body["memory_model"] == {
        "model_id": "byok:missing",
        "label": None,
        "source": "custom",
        "available": False,
        "reason": "自定义记忆模型不可用：byok:missing",
    }


async def test_local_tier_embedding_model_reports_dimensions_and_dependency(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store, _ = _store(tmp_path, monkeypatch)
    local = store.create(
        label="本机向量",
        provider="custom",
        protocol="openai",
        base_url="http://127.0.0.1:11434",
        upstream_model="nomic-embed-text",
        context_size=128000,
        supports_thinking=False,
        credential_id="cred-local",
        purpose="embedding",
        dimensions=768,
    )
    model_id = f"byok:{local.id}"
    app, _ = _app({**DEFAULTS, "embedding_model_id": model_id})

    monkeypatch.setattr(model_defaults, "_ollama_available", lambda: True)
    ready = await _get(app)
    assert ready["embedding_model"] == {
        "model_id": model_id,
        "label": "本机向量",
        "source": "custom",
        "available": True,
        "reason": None,
        "dimensions": 768,
    }

    monkeypatch.setattr(model_defaults, "_ollama_available", lambda: False)
    missing_dep = await _get(app)
    assert missing_dep["embedding_model"] == {
        "model_id": model_id,
        "label": "本机向量",
        "source": "custom",
        "available": False,
        "reason": "本地档向量模型运行依赖缺失：ollama",
        "dimensions": 768,
    }

    store.update(local.id, purpose="chat", dimensions=None)
    wrong_purpose = await _get(app)
    assert wrong_purpose["embedding_model"]["available"] is False
    assert wrong_purpose["embedding_model"]["reason"] == f"自定义向量模型不可用：{model_id}"


async def test_custom_embedding_without_registry_reports_unavailable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app, _ = _app({**DEFAULTS, "embedding_model_id": "byok:any"})
    monkeypatch.setattr(custom_models, "_STORE", None)
    monkeypatch.setattr(custom_models, "_SECRETS", None)
    unready = await _get(app)
    assert unready["embedding_model"] == {
        "model_id": "byok:any",
        "label": None,
        "source": "custom",
        "available": False,
        "reason": "自定义模型登记未就绪",
        "dimensions": None,
    }


async def test_platform_embedding_without_catalog_entry_reports_reason() -> None:
    app, _ = _app({**DEFAULTS, "embedding_model_id": "unknown/model-x"})
    body = await _get(app)
    assert body["embedding_model"] == {
        "model_id": "unknown/model-x",
        "label": "Unknown/model-X",
        "source": "platform",
        "available": False,
        "reason": "向量模型不在平台目录：unknown/model-x",
        "dimensions": None,
    }


async def test_platform_embedding_dimension_reflects_catalog_value() -> None:
    app, _ = _app(
        catalog=[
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
    )
    body = await _get(app)
    assert body["embedding_model"]["available"] is True
    assert body["embedding_model"]["dimensions"] == 1024


async def test_platform_embedding_missing_dimension_reports_reason() -> None:
    app, _ = _app(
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
    )
    body = await _get(app)
    assert body["embedding_model"] == {
        "model_id": "openai/text-embedding-3-small",
        "label": "Openai/text-Embedding-3-Small",
        "source": "platform",
        "available": False,
        "reason": "向量模型缺少维度信息：openai/text-embedding-3-small",
        "dimensions": None,
    }


async def test_platform_embedding_unavailable_or_catalog_unreachable_reports_reason() -> None:
    unavailable_app, _ = _app(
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
    )
    unavailable = await _get(unavailable_app)
    assert unavailable["embedding_model"]["available"] is False
    assert unavailable["embedding_model"]["reason"] == (
        "向量模型不可用：openai/text-embedding-3-small"
    )
    # 目录维度已补齐时不因不可用而丢失展示值（如实反映目录值）
    assert unavailable["embedding_model"]["dimensions"] == 1536

    unreachable_app, _ = _app(catalog_status=503, catalog=[])
    unreachable = await _get(unreachable_app)
    assert unreachable["embedding_model"]["available"] is False
    assert unreachable["embedding_model"]["reason"] == "云端模型目录不可达（HTTP 503）"
    assert unreachable["embedding_model"]["dimensions"] is None


async def test_platform_rerank_model_status_by_descriptor() -> None:
    app, _ = _app()
    body = await _get(app)
    assert body["rerank_model"]["available"] is True

    wrong_purpose, _ = _app(
        {**DEFAULTS, "rerank_model_id": "openai/text-embedding-3-small"}
    )
    wrong = await _get(wrong_purpose)
    assert wrong["rerank_model"]["available"] is False
    assert wrong["rerank_model"]["reason"] == (
        "模型用途或计价形态不是重排模型：openai/text-embedding-3-small"
    )

    missing, _ = _app({**DEFAULTS, "rerank_model_id": "dashscope/absent"})
    absent = await _get(missing)
    assert absent["rerank_model"]["reason"] == "重排模型不在平台目录：dashscope/absent"

    unavailable_app, _ = _app(
        catalog=[
            {
                "model_id": "dashscope/qwen3-rerank",
                "is_available": False,
                "model_purpose": "rerank",
                "billing_profile": "rerank_input",
            }
        ]
    )
    unavailable = await _get(unavailable_app)
    assert unavailable["rerank_model"]["reason"] == "重排模型不可用：dashscope/qwen3-rerank"

    unreachable_app, _ = _app(catalog_status=503, catalog=[])
    unreachable = await _get(unreachable_app)
    assert unreachable["rerank_model"]["reason"] == "云端模型目录不可达（HTTP 503）"


async def test_endpoint_assembled_in_account_runtime(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from uwork_kernel.assembly.app import build_app
    from uwork_kernel.platform.identity import sign_ticket

    secret = b"model-defaults-secret-0123456789ab"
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
            response = await client.get("/v1/model-defaults")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["version"] == 0
    assert body["memory_model"]["available"] is False
    assert body["memory_model"]["reason"] == DEFAULTS_UNREACHABLE_REASON
    assert body["embedding_model"]["available"] is False
    assert body["embedding_model"]["reason"] == DEFAULTS_UNREACHABLE_REASON
