"""账号级个人偏好本地端点判据（§6.1；§11.19）。

覆盖 GET/PUT 视图契约、严格载荷 422、损坏 500、读/写 IO 失败 503、
账号运行时挂载与票据门、引导态不注册。
"""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

import uwork_kernel.model.custom as custom_models
from uwork_kernel.api.personal_preference import build_personal_preference_router
from uwork_kernel.assembly.app import build_app
from uwork_kernel.platform import runtime_paths
from uwork_kernel.platform.identity import sign_ticket
from uwork_kernel.platform.personal_preference import (
    PERSONAL_PREFERENCE_CORRUPT,
    PERSONAL_PREFERENCE_INVALID,
    PERSONAL_PREFERENCE_MAX_CHARS,
    PERSONAL_PREFERENCE_READ_FAILED,
    PERSONAL_PREFERENCE_WRITE_FAILED,
    SCHEMA_VERSION,
    PersonalPreferenceStore,
)
from uwork_kernel.platform.runtime_auth import RuntimeAuthState

ACCOUNT = "qz4m2xk7ab3c"
INVALID_DETAIL = {
    "code": PERSONAL_PREFERENCE_INVALID,
    "message": "个人偏好内容不合法，请检查后重试。",
}
CORRUPT_DETAIL = {
    "code": PERSONAL_PREFERENCE_CORRUPT,
    "message": "个人偏好读取失败，请重试。",
}
SECRET = b"personal-preference-secret-0123456789"


@pytest.fixture(autouse=True)
def _data_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "data-root"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    return root


@pytest.fixture
def account_dir(_data_root: Path) -> Path:
    return runtime_paths.account_dir(ACCOUNT)


@pytest.fixture
def store(account_dir: Path) -> PersonalPreferenceStore:
    return PersonalPreferenceStore(account_dir)


def _app(store: PersonalPreferenceStore) -> FastAPI:
    app = FastAPI()
    app.include_router(build_personal_preference_router(store))
    return app


def _client(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://kernel",
        trust_env=False,
    )


async def test_get_without_file_returns_default_view(store: PersonalPreferenceStore) -> None:
    async with _client(_app(store)) as client:
        response = await client.get("/v1/personal-preference")

    assert response.status_code == 200, response.text
    assert response.json() == {
        "enabled": True,
        "content": "",
        "max_chars": PERSONAL_PREFERENCE_MAX_CHARS,
        "updated_at": None,
    }
    assert not runtime_paths.account_personal_preference_file(ACCOUNT).exists()


async def test_put_then_get_roundtrip(store: PersonalPreferenceStore) -> None:
    async with _client(_app(store)) as client:
        saved = await client.put(
            "/v1/personal-preference",
            json={"enabled": True, "content": "回答先给结论，列依据。\r\n用中文。"},
        )
        fetched = await client.get("/v1/personal-preference")

    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["enabled"] is True
    assert body["content"] == "回答先给结论，列依据。\n用中文。"
    assert body["max_chars"] == PERSONAL_PREFERENCE_MAX_CHARS
    assert isinstance(body["updated_at"], str)
    assert fetched.status_code == 200, fetched.text
    assert fetched.json() == body


async def test_put_disabled_persists_and_stops_injection(
    store: PersonalPreferenceStore,
) -> None:
    async with _client(_app(store)) as client:
        saved = await client.put(
            "/v1/personal-preference",
            json={"enabled": False, "content": "停用前内容"},
        )
        fetched = await client.get("/v1/personal-preference")

    assert saved.status_code == 200, saved.text
    assert saved.json()["enabled"] is False
    assert fetched.json() == saved.json()
    assert store.prompt_snapshot() is None


@pytest.mark.parametrize(
    "payload",
    [
        {"enabled": True},
        {"content": "缺 enabled"},
        {"enabled": True, "content": "ok", "extra": 1},
        {"enabled": 1, "content": "ok"},
        {"enabled": "true", "content": "ok"},
        {"enabled": None, "content": "ok"},
        {"enabled": True, "content": 123},
        {"enabled": True, "content": None},
        {"enabled": True, "content": "超限" * 1001},
        {"enabled": True, "content": "含\x00控制"},
        {"enabled": True, "content": "含\x1b转义"},
    ],
)
async def test_put_invalid_payload_returns_422_contract(
    store: PersonalPreferenceStore,
    payload: object,
) -> None:
    async with _client(_app(store)) as client:
        response = await client.put("/v1/personal-preference", json=payload)

    assert response.status_code == 422, response.text
    assert response.json()["detail"] == INVALID_DETAIL
    assert not runtime_paths.account_personal_preference_file(ACCOUNT).exists()


async def test_put_non_object_body_returns_422(store: PersonalPreferenceStore) -> None:
    async with _client(_app(store)) as client:
        response = await client.put(
            "/v1/personal-preference",
            content=b"[]",
            headers={"content-type": "application/json"},
        )
        empty = await client.put(
            "/v1/personal-preference",
            content=b"",
            headers={"content-type": "application/json"},
        )

    assert response.status_code == 422, response.text
    assert response.json()["detail"] == INVALID_DETAIL
    assert empty.status_code == 422, empty.text
    assert empty.json()["detail"] == INVALID_DETAIL


async def test_get_corrupt_file_returns_500_without_path(
    account_dir: Path, store: PersonalPreferenceStore
) -> None:
    path = runtime_paths.account_personal_preference_file(ACCOUNT)
    account_dir.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(
            {
                "version": SCHEMA_VERSION + 1,
                "enabled": True,
                "content": "MARKER-SECRET",
                "updated_at": "2026-12-26T10:00:00+00:00",
            }
        ),
        encoding="utf-8",
    )

    async with _client(_app(store)) as client:
        response = await client.get("/v1/personal-preference")

    assert response.status_code == 500, response.text
    assert response.json()["detail"] == CORRUPT_DETAIL
    assert "MARKER-SECRET" not in response.text
    assert str(account_dir) not in response.text


async def test_get_read_oserror_returns_503(
    account_dir: Path, store: PersonalPreferenceStore
) -> None:
    runtime_paths.account_personal_preference_file(ACCOUNT).mkdir(parents=True)

    async with _client(_app(store)) as client:
        response = await client.get("/v1/personal-preference")

    assert response.status_code == 503, response.text
    assert response.json()["detail"]["code"] == PERSONAL_PREFERENCE_READ_FAILED
    assert str(account_dir) not in response.text


async def test_put_write_failure_returns_503_and_keeps_old_value(
    store: PersonalPreferenceStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    store.save(True, "旧值")

    def fail_replace(src: object, dst: object) -> None:
        raise OSError("disk full")

    monkeypatch.setattr("uwork_kernel.platform.personal_preference.os.replace", fail_replace)

    async with _client(_app(store)) as client:
        failed = await client.put(
            "/v1/personal-preference",
            json={"enabled": True, "content": "新值"},
        )
        fetched = await client.get("/v1/personal-preference")

    assert failed.status_code == 503, failed.text
    assert failed.json()["detail"]["code"] == PERSONAL_PREFERENCE_WRITE_FAILED
    assert fetched.status_code == 200, fetched.text
    assert fetched.json()["content"] == "旧值"


async def test_endpoint_mounted_in_account_runtime_only_with_ticket_gate(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(custom_models, "_STORE", None)
    monkeypatch.setattr(custom_models, "_SECRETS", None)
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    account_app = build_app(
        tmp_path / "data-root",
        secret=SECRET,
        server_url="http://127.0.0.1:1",
        account_id=ACCOUNT,
        auth_state=RuntimeAuthState(),
    )
    ticket = sign_ticket(SECRET, ACCOUNT)
    headers = {"x-uwork-kernel-ticket": ticket}
    async with account_app.router.lifespan_context(account_app):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=account_app),
            base_url="http://kernel",
            trust_env=False,
        ) as client:
            unauthorized = await client.get("/v1/personal-preference")
            saved = await client.put(
                "/v1/personal-preference",
                headers=headers,
                json={"enabled": True, "content": "账号运行时写入"},
            )
            fetched = await client.get("/v1/personal-preference", headers=headers)

    assert unauthorized.status_code == 401, unauthorized.text
    assert saved.status_code == 200, saved.text
    assert fetched.status_code == 200, fetched.text
    assert fetched.json()["content"] == "账号运行时写入"
    path = runtime_paths.account_personal_preference_file(ACCOUNT)
    assert json.loads(path.read_text(encoding="utf-8"))["content"] == "账号运行时写入"

    bootstrap_root = tmp_path / "bootstrap-root"
    bootstrap_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(bootstrap_root))
    bootstrap_app = build_app(
        bootstrap_root,
        secret=SECRET,
        server_url="http://127.0.0.1:1",
        account_id=None,
        auth_state=RuntimeAuthState(),
    )
    route_paths = {getattr(route, "path", "") for route in bootstrap_app.routes}
    assert "/v1/personal-preference" not in route_paths
    async with bootstrap_app.router.lifespan_context(bootstrap_app):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=bootstrap_app),
            base_url="http://kernel",
            trust_env=False,
        ) as client:
            blocked = await client.get("/v1/personal-preference", headers=headers)
    assert blocked.status_code in (401, 404), blocked.text
