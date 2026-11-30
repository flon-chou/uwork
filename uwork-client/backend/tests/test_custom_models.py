"""自定义模型（BYOK）本地登记判据。"""

from __future__ import annotations

import contextlib
import sqlite3
from pathlib import Path

import pytest

from uwork_kernel.db import ensure_custom_model_table, init_databases


def test_init_databases_adds_custom_model_table_to_existing_db(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    account_dir = tmp_path / "accounts" / "acct"
    account_dir.mkdir(parents=True)
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.execute("CREATE TABLE business_space (id TEXT PRIMARY KEY, icon TEXT, color TEXT)")

    init_databases(account_dir)
    init_databases(account_dir)

    with sqlite3.connect(account_dir / "platform.db") as conn:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(business_custom_model)")}
    assert {"id", "credential_id", "enabled", "base_url"} <= columns
    assert "api_key" not in columns


@contextlib.contextmanager
def _runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, *, auth_state=None):
    import httpx
    import test_official_execution_probe as probe

    import uwork_kernel.custom_models as custom_models
    from uwork_kernel.app import build_app
    from uwork_kernel.identity import sign_ticket
    from uwork_kernel.runtime_auth import RuntimeAuthState

    secret = b"c0st0m-model-secret-0123456789ab"
    account = "qz4m2xk7ab3c"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    monkeypatch.setattr(custom_models, "_STORE", None)
    monkeypatch.setattr(custom_models, "_SECRETS", None)
    app = build_app(
        tmp_path / "data-root",
        secret=secret,
        server_url="http://127.0.0.1:1",
        account_id=account,
        auth_state=auth_state or RuntimeAuthState(),
    )
    server = probe._start_server(app)
    try:
        base = f"http://127.0.0.1:{probe._get_port(server)}"
        with httpx.Client(
            base_url=base,
            trust_env=False,
            timeout=30,
            headers={"x-uwork-kernel-ticket": sign_ticket(secret, account)},
        ) as client:
            yield client
    finally:
        probe._stop_server(server)


def test_custom_model_crud_and_secret_lifecycle(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with _runtime(tmp_path, monkeypatch) as client:
        created = client.post(
            "/v1/custom-models",
            json={
                "label": "我的模型",
                "provider": "custom",
                "protocol": "openai",
                "base_url": "https://api.example.com/v1",
                "upstream_model": "m-a",
                "context_size": 128000,
                "supports_thinking": False,
                "credential_id": "cred-1",
            },
        )
        assert created.status_code == 201, created.text
        model_id = created.json()["model_id"]
        assert model_id.startswith("custom:")

        reused = client.post(
            "/v1/custom-models",
            json={
                "label": "重复",
                "provider": "custom",
                "protocol": "openai",
                "base_url": "https://api.example.com/v1",
                "upstream_model": "m-b",
                "credential_id": "cred-1",
            },
        )
        assert reused.status_code == 409
        assert reused.json()["detail"]["code"] == "CUSTOM_MODEL_CREDENTIAL_REUSED"

        invalid = client.post(
            "/v1/custom-models",
            json={
                "label": "协议非法",
                "provider": "custom",
                "protocol": "gemini",
                "base_url": "https://api.example.com/v1",
                "upstream_model": "m-c",
                "credential_id": "cred-2",
            },
        )
        assert invalid.status_code == 422

        listed = client.get("/v1/custom-models").json()["custom_models"]
        assert [row["model_id"] for row in listed] == [model_id]
        assert "api_key" not in listed[0]

        bare_id = model_id.split(":", 1)[1]
        patched = client.patch(f"/v1/custom-models/{bare_id}", json={"enabled": False})
        assert patched.status_code == 200 and patched.json()["enabled"] is False

        missing = client.put("/v1/custom-models/nothing/secret", json={"api_key": "sk"})
        assert missing.status_code == 404
        assert missing.json()["detail"]["code"] == "CUSTOM_MODEL_NOT_FOUND"

        pushed = client.put(f"/v1/custom-models/{bare_id}/secret", json={"api_key": "sk-user"})
        assert pushed.status_code == 204
        assert all(
            b"sk-user" not in path.read_bytes()
            for path in (tmp_path / "data-root").rglob("*")
            if path.is_file()
        )
        assert client.delete(f"/v1/custom-models/{bare_id}").status_code == 204
        assert client.get("/v1/custom-models").json()["custom_models"] == []


@pytest.mark.parametrize("label_payload", [{}, {"label": ""}])
def test_custom_model_empty_label_auto_names(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    label_payload: dict[str, str],
) -> None:
    with _runtime(tmp_path, monkeypatch) as client:
        payload = {
            "provider": "custom",
            "protocol": "openai",
            "base_url": "https://api.example.com/v1",
            "upstream_model": "m-a",
            "credential_id": "cred-auto-name",
        }
        payload.update(label_payload)
        created = client.post("/v1/custom-models", json=payload)
        assert created.status_code == 201, created.text
        assert created.json()["label"] == "M-A"

        listed = client.get("/v1/custom-models").json()["custom_models"]
        assert [row["label"] for row in listed] == ["M-A"]


def test_custom_model_empty_label_patch_restores_auto_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with _runtime(tmp_path, monkeypatch) as client:
        created = client.post(
            "/v1/custom-models",
            json={
                "label": "我的模型",
                "provider": "custom",
                "protocol": "openai",
                "base_url": "https://api.example.com/v1",
                "upstream_model": "m-a",
                "credential_id": "cred-reset-name",
            },
        )
        assert created.status_code == 201, created.text
        bare_id = created.json()["id"]

        patched = client.patch(f"/v1/custom-models/{bare_id}", json={"label": ""})
        assert patched.status_code == 200, patched.text
        assert patched.json()["label"] == "M-A"

        listed = client.get("/v1/custom-models").json()["custom_models"]
        assert [row["label"] for row in listed] == ["M-A"]


def test_custom_model_empty_label_patch_reuses_auto_name_length_validation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    upstream_model = "a" * 61
    payload = {
        "provider": "custom",
        "protocol": "openai",
        "base_url": "https://api.example.com/v1",
        "upstream_model": upstream_model,
    }
    with _runtime(tmp_path, monkeypatch) as client:
        rejected_create = client.post(
            "/v1/custom-models",
            json={**payload, "credential_id": "cred-auto-name-reject"},
        )
        assert rejected_create.status_code == 422, rejected_create.text
        assert rejected_create.json()["detail"]["code"] == "CUSTOM_MODEL_AUTO_NAME_TOO_LONG"

        created = client.post(
            "/v1/custom-models",
            json={**payload, "label": "手动名称", "credential_id": "cred-manual-name"},
        )
        assert created.status_code == 201, created.text
        bare_id = created.json()["id"]

        rejected_patch = client.patch(f"/v1/custom-models/{bare_id}", json={"label": ""})
        assert rejected_patch.status_code == 422, rejected_patch.text
        assert rejected_patch.json()["detail"] == rejected_create.json()["detail"]

        listed = client.get("/v1/custom-models").json()["custom_models"]
        assert [(row["label"], row["upstream_model"]) for row in listed] == [
            ("手动名称", upstream_model)
        ]


@pytest.mark.parametrize(("length", "expected_status"), [(60, 201), (61, 422)])
def test_custom_model_auto_name_length_boundary(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    length: int,
    expected_status: int,
) -> None:
    with _runtime(tmp_path, monkeypatch) as client:
        created = client.post(
            "/v1/custom-models",
            json={
                "provider": "custom",
                "protocol": "openai",
                "base_url": "https://api.example.com/v1",
                "upstream_model": "a" * length,
                "credential_id": "cred-auto-name-limit",
            },
        )
        assert created.status_code == expected_status, created.text
        if expected_status == 201:
            assert created.json()["label"] == f"A{'a' * (length - 1)}"
        else:
            assert "请手动填写显示名称" in created.json()["detail"]["message"]
            assert client.get("/v1/custom-models").json()["custom_models"] == []


def _custom_model_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    import uwork_kernel.custom_models as custom_models
    from uwork_kernel.custom_model_store import CustomModelSecretStore, CustomModelStore

    db = tmp_path / "platform.db"
    ensure_custom_model_table(db)
    store = CustomModelStore(db)
    secrets = CustomModelSecretStore()
    monkeypatch.setattr(custom_models, "_STORE", None)
    monkeypatch.setattr(custom_models, "_SECRETS", None)
    custom_models.configure_custom_models(store, secrets)
    return store, secrets


def test_byok_target_requires_row_and_secret(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from fastapi import HTTPException

    from uwork_kernel.custom_model_store import BYOK_MODEL_PREFIX
    from uwork_kernel.custom_models import (
        ByokAnthropicGatewayCredential,
        ByokGatewayCredential,
        byok_target_of,
        custom_model_views,
    )

    store, secrets = _custom_model_env(tmp_path, monkeypatch)
    row = store.create(
        label="我的模型",
        provider="custom",
        protocol="openai",
        base_url="https://api.example.com/v1",
        upstream_model="m-a",
        context_size=64000,
        supports_thinking=True,
        credential_id="cred-1",
    )

    with pytest.raises(HTTPException) as missing_key:
        byok_target_of("cred-1")
    assert missing_key.value.status_code == 409
    assert missing_key.value.detail["code"] == "CUSTOM_MODEL_SECRET_MISSING"
    with pytest.raises(HTTPException) as unknown:
        byok_target_of("cred-none")
    assert unknown.value.status_code == 404
    assert unknown.value.detail["code"] == "CUSTOM_MODEL_NOT_FOUND"

    secrets.put(row.id, "sk-user")
    assert byok_target_of("cred-1") == (row, "sk-user")

    views = custom_model_views()
    assert views[0]["model_id"] == BYOK_MODEL_PREFIX + row.id
    assert views[0]["provider"] == "custom"
    assert views[0]["icon_url"] is None
    assert views[0]["source"] == "custom"
    assert views[0]["credential_type"] == "uwork_byok_credential"
    assert views[0]["slider_bounds"] == [19200, 57600]
    assert ByokGatewayCredential.get_chat_model_class().__name__ == "ByokGatewayChatModel"
    assert (
        ByokAnthropicGatewayCredential.get_chat_model_class().__name__
        == "ByokAnthropicGatewayModel"
    )


def test_byok_models_inject_gateway_headers(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import asyncio

    import httpx
    import httpx2
    from agentscope.message import Msg, TextBlock

    from uwork_kernel.custom_models import (
        ByokAnthropicGatewayCredential,
        ByokAnthropicGatewayModel,
        ByokGatewayChatModel,
        ByokGatewayCredential,
    )

    store, secrets = _custom_model_env(tmp_path, monkeypatch)
    openai_row = store.create(
        label="OpenAI 模型",
        provider="custom",
        protocol="openai",
        base_url="https://api.example.com/v1",
        upstream_model="m-a",
        context_size=128000,
        supports_thinking=False,
        credential_id="cred-openai",
    )
    anthropic_row = store.create(
        label="Anthropic 模型",
        provider="custom",
        protocol="anthropic",
        base_url="https://api.anthropic.com",
        upstream_model="claude-a",
        context_size=200000,
        supports_thinking=True,
        credential_id="cred-anthropic",
    )
    secrets.put(openai_row.id, "sk-openai")
    secrets.put(anthropic_row.id, "sk-anthropic")
    captured: dict[str, httpx.Request | httpx2.Request] = {}

    def handler(request: httpx.Request | httpx2.Request) -> httpx.Response | httpx2.Response:
        captured[request.url.path] = request
        if request.url.path == "/v1/messages":
            return httpx2.Response(
                200,
                json={
                    "id": "msg-a",
                    "type": "message",
                    "role": "assistant",
                    "model": "claude-a",
                    "content": [{"type": "text", "text": "ok"}],
                    "stop_reason": "end_turn",
                    "stop_sequence": None,
                    "usage": {"input_tokens": 1, "output_tokens": 1},
                },
            )
        return httpx.Response(
            200,
            json={
                "id": "chatcmpl-a",
                "object": "chat.completion",
                "created": 1,
                "model": "m-a",
                "choices": [
                    {
                        "index": 0,
                        "message": {"role": "assistant", "content": "ok"},
                        "finish_reason": "stop",
                    }
                ],
                "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
            },
        )

    def message() -> Msg:
        return Msg(name="user", role="user", content=[TextBlock(type="text", text="hi")])

    async def invoke() -> None:
        async with (
            httpx.AsyncClient(transport=httpx.MockTransport(handler)) as openai_http,
            httpx2.AsyncClient(transport=httpx2.MockTransport(handler)) as anthropic_http,
        ):
            openai_model = ByokGatewayChatModel(
                credential=ByokGatewayCredential(
                    id="cred-openai", api_key="gateway-token", base_url="http://gateway/v1"
                ),
                model="m-a",
                stream=False,
                client_kwargs={"http_client": openai_http},
            )
            anthropic_model = ByokAnthropicGatewayModel(
                credential=ByokAnthropicGatewayCredential(
                    id="cred-anthropic", api_key="gateway-token", base_url="http://gateway"
                ),
                model="claude-a",
                stream=False,
                client_kwargs={"http_client": anthropic_http},
            )
            await openai_model([message()])
            await anthropic_model([message()])

    asyncio.run(invoke())
    for path, row, key in (
        ("/v1/chat/completions", openai_row, "sk-openai"),
        ("/v1/messages", anthropic_row, "sk-anthropic"),
    ):
        request = captured[path]
        assert request.headers["X-UWork-Byok-Base-Url"] == row.base_url
        assert request.headers["X-UWork-Byok-Key"] == key
        assert request.headers["X-UWork-Reply-Id"] == "unattributed"
        assert request.headers["X-UWork-Request-Id"].startswith("krq")
        assert key not in request.headers.get("authorization", "")
        assert key not in request.headers.get("x-api-key", "")


def test_models_catalog_appends_enabled_custom_models(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with _runtime(tmp_path, monkeypatch) as client:
        created = client.post(
            "/v1/custom-models",
            json={
                "label": "目录模型",
                "provider": "custom",
                "protocol": "anthropic",
                "base_url": "https://api.anthropic.com",
                "upstream_model": "claude-x",
                "context_size": 200000,
                "supports_thinking": True,
                "credential_id": "cred-9",
            },
        )
        assert created.status_code == 201, created.text
        bare_id = created.json()["id"]

        catalog = client.get("/v1/models", headers={"authorization": "Bearer t"}).json()
        custom = [row for row in catalog["models"] if row.get("source") == "custom"]
        assert [row["model_id"] for row in custom] == ["custom:" + bare_id]
        assert custom[0]["credential_type"] == "uwork_byok_anthropic_credential"
        assert custom[0]["upstream_model"] == "claude-x"
        assert all(
            row.get("source", "platform") == "platform"
            for row in catalog["models"]
            if row not in custom
        )

        disabled = client.patch(f"/v1/custom-models/{bare_id}", json={"enabled": False})
        assert disabled.status_code == 200
        catalog = client.get("/v1/models", headers={"authorization": "Bearer t"}).json()
        assert not [row for row in catalog["models"] if row.get("source") == "custom"]


def test_custom_model_round_is_local_and_not_billed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from uwork_kernel.runtime_auth import RuntimeAuthState

    auth = RuntimeAuthState("login-token", "gateway-token")
    with _runtime(tmp_path, monkeypatch, auth_state=auth) as client:
        device = client.post("/v1/device/identity", json={
            "account_id": "qz4m2xk7ab3c", "device_id": "spacesdev0001",
            "public_key_fingerprint": "ab" * 32})
        assert device.status_code == 200, device.text
        created = client.post("/v1/custom-models", json={
            "label": "免计费", "provider": "custom", "protocol": "openai",
            "base_url": "https://api.example.com/v1", "upstream_model": "m-a",
            "credential_id": "cred-r"})
        assert created.status_code == 201, created.text
        model_id = created.json()["model_id"]
        space = client.post("/v1/spaces", json={"name": "轮次空间"})
        assert space.status_code == 200, space.text
        agent = client.post("/agent/", json={"name": "byok-agent"})
        assert agent.status_code == 201, agent.text
        session = client.post("/sessions/", json={
            "agent_id": agent.json()["agent_id"], "name": "s"})
        assert session.status_code == 201, session.text
        session_id = session.json()["session_id"]
        bound = client.post(
            f"/v1/sessions/{session_id}/bind", json={"space_id": space.json()["id"]}
        )
        assert bound.status_code == 200, bound.text
        opened = client.post(f"/v1/chat/{session_id}/round", json={"model_id": model_id})
        assert opened.status_code == 200, opened.text
        assert opened.json()["model_id"] == model_id
        assert opened.json()["billable"] is False
        assert "rules_version" not in opened.json()
        repeated = client.post(f"/v1/chat/{session_id}/round", json={"model_id": model_id})
        assert repeated.status_code == 200, repeated.text
        assert repeated.json()["reply_id"] == opened.json()["reply_id"]
        assert repeated.json()["billable"] is False
