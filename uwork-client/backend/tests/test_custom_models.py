"""自定义模型（BYOK）本地登记判据。"""

from __future__ import annotations

import contextlib
import sqlite3
from pathlib import Path

import pytest

from uwork_kernel.db import init_databases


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

    from uwork_kernel.app import build_app
    from uwork_kernel.identity import sign_ticket
    from uwork_kernel.runtime_auth import RuntimeAuthState

    secret = b"c0st0m-model-secret-0123456789ab"
    account = "qz4m2xk7ab3c"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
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
