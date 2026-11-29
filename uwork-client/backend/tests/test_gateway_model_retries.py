"""网关模型客户端关闭 SDK 自动重试（软件设计 §6.3.3 重放契约的前提）。"""

from __future__ import annotations

from typing import Any

import pytest

from uwork_kernel import billing_round, custom_models
from uwork_kernel.billing_round import GatewayChatModel, GatewayCredential


def test_gateway_chat_model_defaults_max_retries_to_zero(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def fake_init(self: Any, **kwargs: Any) -> None:
        captured.update(kwargs)

    monkeypatch.setattr(billing_round.OpenAIChatModel, "__init__", fake_init)
    GatewayChatModel(credential=GatewayCredential(api_key="sk-not-placeholder"), model_name="m")
    assert captured["max_retries"] == 0


def test_gateway_chat_model_keeps_explicit_max_retries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def fake_init(self: Any, **kwargs: Any) -> None:
        captured.update(kwargs)

    monkeypatch.setattr(billing_round.OpenAIChatModel, "__init__", fake_init)
    GatewayChatModel(
        credential=GatewayCredential(api_key="sk-not-placeholder"), model_name="m", max_retries=2
    )
    assert captured["max_retries"] == 2


def test_byok_anthropic_gateway_model_defaults_max_retries_to_zero(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}
    monkeypatch.setattr(custom_models, "_row_of", lambda _id: _StubRow())

    def fake_init(self: Any, **kwargs: Any) -> None:
        captured.update(kwargs)

    monkeypatch.setattr(custom_models.AnthropicChatModel, "__init__", fake_init)
    credential = custom_models.ByokAnthropicGatewayCredential(api_key="sk-not-placeholder")  # type: ignore[call-arg]
    custom_models.ByokAnthropicGatewayModel(credential=credential)
    assert captured["max_retries"] == 0


class _StubRow:
    context_size = 100000
    id = "row-1"
