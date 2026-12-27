"""网关模型客户端关闭 SDK 自动重试（软件设计 §6.3.3 重放契约的前提）。"""

from __future__ import annotations

from typing import Any

import pytest

from uwork_kernel.model import custom
from uwork_kernel.model import gateway as ledger
from uwork_kernel.model.gateway import GatewayChatModel, GatewayCredential


def test_gateway_chat_model_defaults_max_retries_to_zero(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def fake_init(self: Any, **kwargs: Any) -> None:
        captured.update(kwargs)

    monkeypatch.setattr(ledger.OpenAIChatModel, "__init__", fake_init)
    GatewayChatModel(credential=GatewayCredential(api_key="sk-not-placeholder"), model_name="m")
    assert captured["max_retries"] == 0


def test_gateway_chat_model_keeps_explicit_max_retries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def fake_init(self: Any, **kwargs: Any) -> None:
        captured.update(kwargs)

    monkeypatch.setattr(ledger.OpenAIChatModel, "__init__", fake_init)
    GatewayChatModel(
        credential=GatewayCredential(api_key="sk-not-placeholder"), model_name="m", max_retries=2
    )
    assert captured["max_retries"] == 2


def test_gateway_chat_model_disables_sdk_retries_via_client_kwargs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def fake_init(self: Any, **kwargs: Any) -> None:
        captured.update(kwargs)

    monkeypatch.setattr(ledger.OpenAIChatModel, "__init__", fake_init)
    GatewayChatModel(
        credential=GatewayCredential(api_key="sk-not-placeholder"),
        model="m",
        client_kwargs={"timeout": 5},
    )
    assert captured["max_retries"] == 0
    assert captured["client_kwargs"] == {"timeout": 5, "max_retries": 0}


async def test_gateway_chat_model_uses_fresh_request_id_per_attempt(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: list[str] = []

    async def fake_call_api(
        self: Any,
        model_name: str,
        messages: Any,
        tools: Any = None,
        tool_choice: Any = None,
        **kwargs: Any,
    ) -> str:
        captured.append(kwargs["extra_headers"]["X-UWork-Request-Id"])
        return "ok"

    monkeypatch.setattr(ledger.OpenAIChatModel, "_call_api", fake_call_api)
    model = GatewayChatModel(
        credential=GatewayCredential(api_key="sk-not-placeholder"), model="m"
    )
    assert await model._call_api("m", []) == "ok"
    assert await model._call_api("m", []) == "ok"
    assert len(captured) == 2
    assert captured[0] != captured[1]
    assert all(item.startswith("krq") for item in captured)


def test_byok_anthropic_gateway_model_defaults_max_retries_to_zero(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}
    monkeypatch.setattr(custom, "_row_of", lambda _id: _StubRow())

    def fake_init(self: Any, **kwargs: Any) -> None:
        captured.update(kwargs)

    monkeypatch.setattr(custom.AnthropicChatModel, "__init__", fake_init)
    credential = custom.ByokAnthropicGatewayCredential(api_key="sk-not-placeholder")  # type: ignore[call-arg]
    custom.ByokAnthropicGatewayModel(credential=credential)
    assert captured["max_retries"] == 0
    assert captured["client_kwargs"] == {"max_retries": 0}


class _StubRow:
    context_size = 100000
    id = "row-1"
