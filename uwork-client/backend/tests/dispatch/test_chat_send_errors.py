"""发送链路统一错误映射（§8.14）：空间/模型/官方调用失败带 code，未知异常保留 500 并补安全诊断。"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from tests.support.schema import create_platform_schema
from uwork_kernel.api.chat import build_chat_router
from uwork_kernel.api.chat_errors import (
    CHAT_DISPATCH_INVALID,
    CHAT_NOT_FOUND,
    CHAT_OFFICIAL_UNAVAILABLE,
)
from uwork_kernel.model.config import ModelConfigUnavailable
from uwork_kernel.platform import observability
from uwork_kernel.space.crud import (
    SPACE_DEFAULT_DIRECTORY_UNAVAILABLE,
    SpaceError,
)
from uwork_kernel.transport.client import OfficialClientError

ACCOUNT = "account-send-errors"
CMID = "33333333-3333-4333-8333-333333333333"
MISSING_CMID = "44444444-4444-4444-8444-444444444444"


class ExplodingSpaces:
    def __init__(self, error: Exception) -> None:
        self.error = error

    def prepare_session_binding(
        self, space_id: str | None, *, owner_key: str, workspace_id: str
    ) -> object:
        raise self.error

    def discard_prepared(self, prepared: object) -> None:
        return None


class StaticModels:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error

    def resolve(self, model_id: str) -> dict[str, Any]:
        if self.error is not None:
            raise self.error
        return {
            "type": "uwork_gateway_model",
            "credential_id": "cred-platform",
            "model": model_id,
            "model_class": "",
            "parameters": {},
        }


class FailingOfficial:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error

    async def ensure_agent(self, name: str) -> str:
        if self.error is not None:
            raise self.error
        return "agent-1"

    async def ensure_credential(self, config: dict[str, Any]) -> str:
        if self.error is not None:
            raise self.error
        return "cred-platform"

    async def ensure_session(
        self, agent_id: str, config: dict[str, Any], workspace_id: str | None = None
    ) -> str:
        if self.error is not None:
            raise self.error
        return "session-1"


def _send_body() -> dict[str, Any]:
    return {
        "client_message_id": CMID,
        "owner_type": "draft",
        "owner_id": "draft-1",
        "payload": {"text": "你好", "model_id": "model-1", "space_id": "space-1"},
    }


def _app(
    tmp_path: Path,
    *,
    spaces: Any = None,
    models: Any = None,
    official: Any = None,
) -> FastAPI:
    db_path = tmp_path / "platform.db"
    create_platform_schema(db_path)
    app = FastAPI()
    app.include_router(
        build_chat_router(
            account_id=ACCOUNT,
            db_path=db_path,
            official=official or FailingOfficial(),
            spaces=spaces or ExplodingSpaces(RuntimeError("不应触达")),
            models=models or StaticModels(),
        )
    )
    return app


def test_send_maps_space_domain_error_with_registered_code(tmp_path: Path) -> None:
    spaces = ExplodingSpaces(
        SpaceError(SPACE_DEFAULT_DIRECTORY_UNAVAILABLE, "默认任务目录位于系统目录，不可使用：/etc")
    )
    client = TestClient(_app(tmp_path, spaces=spaces))
    response = client.post("/v1/chat/send", json=_send_body())
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert detail["code"] == SPACE_DEFAULT_DIRECTORY_UNAVAILABLE
    assert "默认任务目录" in detail["message"]


def test_send_maps_model_domain_error_with_registered_code(tmp_path: Path) -> None:
    models = StaticModels(
        ModelConfigUnavailable(
            "CUSTOM_MODEL_NOT_FOUND", "自定义模型不存在或已停用", status_code=404
        )
    )
    client = TestClient(_app(tmp_path, models=models))
    response = client.post("/v1/chat/send", json=_send_body())
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "CUSTOM_MODEL_NOT_FOUND"


def test_send_maps_official_failure_to_official_unavailable_code(tmp_path: Path) -> None:
    official = FailingOfficial(OfficialClientError("官方调用返回 502", status_code=502))
    client = TestClient(_app(tmp_path, official=official))
    response = client.post("/v1/chat/send", json=_send_body())
    assert response.status_code == 502
    assert response.json()["detail"]["code"] == CHAT_OFFICIAL_UNAVAILABLE


def test_send_invalid_payload_returns_dispatch_invalid_code(tmp_path: Path) -> None:
    client = TestClient(_app(tmp_path))
    response = client.post(
        "/v1/chat/send", json={**_send_body(), "client_message_id": "not-a-uuid"}
    )
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == CHAT_DISPATCH_INVALID


def test_dispatch_read_and_reconcile_missing_return_not_found_code(tmp_path: Path) -> None:
    client = TestClient(_app(tmp_path))
    read = client.get(f"/v1/chat/dispatches/{MISSING_CMID}")
    assert read.status_code == 404
    assert read.json()["detail"]["code"] == CHAT_NOT_FOUND
    reconcile = client.post(f"/v1/chat/dispatches/{MISSING_CMID}/reconcile")
    assert reconcile.status_code == 404
    assert reconcile.json()["detail"]["code"] == CHAT_NOT_FOUND


def test_unknown_send_exception_returns_500_with_safe_diagnostics(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    spaces = ExplodingSpaces(RuntimeError("secret-body-marker"))
    app = _app(tmp_path, spaces=spaces)
    observability.install_http_exception_handler(app)
    client = TestClient(app, raise_server_exceptions=False)
    with caplog.at_level(logging.ERROR, logger="uwork_kernel.platform.observability"):
        response = client.post("/v1/chat/send", json=_send_body())
    assert response.status_code == 500
    messages = [record.getMessage() for record in caplog.records]
    assert any(
        "kernel.http_unhandled" in message
        and "RuntimeError" in message
        and "prepare_session_binding" in message
        for message in messages
    )
    assert all("secret-body-marker" not in message for message in messages)
