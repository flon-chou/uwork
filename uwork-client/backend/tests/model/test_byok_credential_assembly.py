"""BYOK 凭证类型经官方装配与会话配置引用的判据。"""

from __future__ import annotations

from pathlib import Path

import httpx
import pytest

import uwork_kernel.model.custom as custom_models
from uwork_kernel.assembly.app import build_app
from uwork_kernel.platform.identity import sign_ticket
from uwork_kernel.platform.runtime_auth import RuntimeAuthState

SECRET = b"byok-assembly-secret-0123456789ab"
ACCOUNT = "qz4m2xk7ab3c"


async def test_session_accepts_byok_model_config(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    monkeypatch.setattr(custom_models, "_STORE", None)
    monkeypatch.setattr(custom_models, "_SECRETS", None)
    app = build_app(
        tmp_path / "data-root",
        secret=SECRET,
        server_url="http://127.0.0.1:1",
        account_id=ACCOUNT,
        auth_state=RuntimeAuthState("login-token", "gateway-token"),
    )
    headers = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://kernel",
            headers=headers,
            trust_env=False,
        ) as client:
            agent = await client.post("/agent/", json={"name": "byok-config-agent"})
            assert agent.status_code == 201, agent.text
            agent_id = agent.json()["agent_id"]
            session = await client.post(
                "/sessions/", json={"agent_id": agent_id, "name": "s"}
            )
            assert session.status_code == 201, session.text
            session_id = session.json()["session_id"]

            for protocol, credential_type, upstream_model in (
                ("openai", "uwork_byok_credential", "m-a"),
                ("anthropic", "uwork_byok_anthropic_credential", "claude-a"),
            ):
                suffix = "v1" if protocol == "openai" else "anthropic"
                credential = await client.post(
                    "/credential/",
                    json={
                        "data": {
                            "type": credential_type,
                            "api_key": "uwork-runtime-gateway-token",
                            "base_url": (
                                "http://127.0.0.1:1/api/v1/model-gateway/byok/" + suffix
                            ),
                            "name": "我的模型",
                        }
                    },
                )
                assert credential.status_code == 201, credential.text
                credential_id = credential.json()["credential_id"]
                created = await client.post(
                    "/v1/custom-models",
                    json={
                        "label": "我的模型",
                        "provider": "custom",
                        "protocol": protocol,
                        "base_url": "https://api.example.com",
                        "upstream_model": upstream_model,
                        "credential_id": credential_id,
                    },
                )
                assert created.status_code == 201, created.text
                byok_model_id = created.json()["model_id"]
                # Phase B 契约：会话切换只收 {model_id}；BYOK 密钥先入 SecretStore
                # 供 ModelConfigResolver 解析（renderer 不接触 credential config）。
                seeded = await client.put(
                    f"/v1/custom-models/{created.json()['id']}/secret",
                    json={"api_key": "uwork-runtime-gateway-token"},
                )
                assert seeded.status_code == 204, seeded.text
                switched = await client.patch(
                    f"/v1/sessions/{session_id}/model",
                    json={"model_id": byok_model_id},
                )
                assert switched.status_code == 200, switched.text
                assert switched.json()["effective"]["type"] == credential_type
                assert switched.json()["effective"]["model"] == upstream_model
                assert switched.json()["effective"]["credential_id"] == credential_id

            listed = await client.get("/credential/")
            assert listed.status_code == 200, listed.text
            types = {row["data"]["type"] for row in listed.json()["credentials"]}
            assert {"uwork_byok_credential", "uwork_byok_anthropic_credential"} <= types
