"""内核供应商托管决策模型子类与账号级默认决策模型解析（§6.5.8 / §9.12 / ADR-044）。"""

from __future__ import annotations

from typing import Any

import httpx
import pytest
from agentscope.classifier import (
    BinaryAnswer,
    BinaryCriteria,
    BinaryQuestion,
    ChoiceAnswer,
    ChoiceQuestion,
    ClassifierResponse,
    ScoreAnswer,
    ScoreQuestion,
)
from fastapi import HTTPException

from uwork_kernel.model import gateway_decision as decision_module
from uwork_kernel.model.catalog import REASON_DEFAULTS_UNREACHABLE
from uwork_kernel.model.config import AccountMemoryModels, ModelConfigUnavailable
from uwork_kernel.model.descriptor import (
    REASON_MODEL_UNAVAILABLE,
    parse_billing_profile,
    parse_purpose,
)
from uwork_kernel.model.gateway import GatewayCredential
from uwork_kernel.model.gateway_decision import GatewayDecisionClassifierModel
from uwork_kernel.platform.runtime_auth import (
    GATEWAY_TOKEN_PLACEHOLDER,
    RuntimeAuthState,
)


@pytest.fixture(autouse=True)
def _gateway_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    from uwork_kernel.platform import runtime_auth as auth

    monkeypatch.setattr(
        auth, "current", RuntimeAuthState("login-token", "gateway-token")
    )


class _FakeResponse:
    def __init__(self, status_code: int, body: Any) -> None:
        self.status_code = status_code
        self._body = body

    def json(self) -> Any:
        if isinstance(self._body, Exception):
            raise self._body
        return self._body


def _install_fake_http(
    monkeypatch: pytest.MonkeyPatch,
    captured: dict[str, Any],
    response: _FakeResponse,
) -> None:
    class FakeClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            captured["timeout"] = kwargs.get("timeout")
            captured["init_args"] = args

        async def __aenter__(self) -> FakeClient:
            return self

        async def __aexit__(self, *args: Any) -> bool:
            del args
            return False

        async def post(
            self,
            url: str,
            *,
            json: Any = None,
            headers: dict[str, str] | None = None,
        ) -> _FakeResponse:
            captured["url"] = url
            captured["json"] = json
            captured["headers"] = headers or {}
            return response

    monkeypatch.setattr(decision_module.httpx, "AsyncClient", FakeClient)


def _questions() -> dict[str, Any]:
    return {
        "q1": BinaryQuestion(
            instructions="是否相关",
            criteria=BinaryCriteria(true="相关", false="无关"),
        ),
        "q2": ChoiceQuestion(instructions="分类", criteria={"a": "甲", "b": "乙"}),
        "q3": ScoreQuestion(instructions="打分", criteria=["低", "中", "高"]),
    }


def _response_body() -> dict[str, Any]:
    return {
        "model": "decision-model",
        "answers": {
            "q1": {"type": "noul", "noul": 0.83},
            "q2": {
                "type": "choice",
                "choice": "a",
                "confidence": 0.9,
                "probabilities": {"a": 0.9, "b": 0.1},
            },
            "q3": {
                "type": "score",
                "score": 2.1,
                "confidence": 0.7,
                "legend": {"0": "低", "1": "中", "2": "高"},
                "probabilities": {"0": 0.1, "1": 0.2, "2": 0.7},
            },
        },
        "usage": {"input_tokens": 125},
        "latency_ms": 12,
    }


async def test_gateway_decision_model_serializes_questions_and_parses_answers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}
    _install_fake_http(monkeypatch, captured, _FakeResponse(200, _response_body()))
    model = GatewayDecisionClassifierModel(
        credential=GatewayCredential(
            api_key=GATEWAY_TOKEN_PLACEHOLDER, base_url="http://gateway/v1"
        ),
        model="dashscope/decision-model",
    )
    assert model.credential.api_key.get_secret_value() == "gateway-token"
    model.reply_hint = "reply-dec-1"

    response = await model(
        {"query": "问题", "candidates": {"c1": "片段"}},
        _questions(),
    )

    assert isinstance(response, ClassifierResponse)
    assert response.model == "decision-model"
    answer1 = response.content["q1"]
    answer2 = response.content["q2"]
    answer3 = response.content["q3"]
    assert isinstance(answer1, BinaryAnswer)
    assert answer1.probability == pytest.approx(0.83)
    assert isinstance(answer2, ChoiceAnswer)
    assert answer2.choice == "a"
    assert answer2.confidence == pytest.approx(0.9)
    assert answer2.probabilities == {"a": pytest.approx(0.9), "b": pytest.approx(0.1)}
    assert isinstance(answer3, ScoreAnswer)
    assert answer3.score == pytest.approx(2.1)
    assert answer3.confidence == pytest.approx(0.7)
    assert answer3.legend == {0: "低", 1: "中", 2: "高"}
    assert answer3.probabilities == {
        0: pytest.approx(0.1),
        1: pytest.approx(0.2),
        2: pytest.approx(0.7),
    }
    assert response.usage is not None
    assert response.usage.input_tokens == 125
    assert response.usage.output_tokens == 0
    assert response.usage.time >= 0

    assert captured["url"] == "http://gateway/v1/decisions"
    assert captured["headers"]["Authorization"] == "Bearer gateway-token"
    assert captured["headers"]["X-UWork-Reply-Id"] == "reply-dec-1"
    assert captured["headers"]["X-UWork-Request-Id"].startswith("krq")
    assert captured["json"]["model"] == "dashscope/decision-model"
    assert captured["json"]["state"] == {"query": "问题", "candidates": {"c1": "片段"}}
    sent_questions = captured["json"]["questions"]
    assert sent_questions["q1"] == {
        "type": "noul",
        "instructions": "是否相关",
        "criteria": {"true": "相关", "false": "无关"},
    }
    assert sent_questions["q2"] == {
        "type": "choice",
        "instructions": "分类",
        "criteria": {"a": "甲", "b": "乙"},
    }
    assert sent_questions["q3"] == {
        "type": "score",
        "instructions": "打分",
        "criteria": ["低", "中", "高"],
    }
    assert captured["timeout"] == 2.0


async def test_gateway_decision_model_missing_token_raises_503(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from uwork_kernel.platform import runtime_auth as auth

    monkeypatch.setattr(auth, "current", RuntimeAuthState())
    with pytest.raises(HTTPException) as exc:
        GatewayDecisionClassifierModel(
            credential=GatewayCredential(
                api_key=GATEWAY_TOKEN_PLACEHOLDER, base_url="http://gateway/v1"
            ),
            model="dashscope/decision-model",
        )
    assert exc.value.status_code == 503
    assert exc.value.detail["code"] == "KERNEL_AUTH_UNAVAILABLE"


async def test_gateway_decision_model_rejects_non_json_or_missing_answers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}
    model = GatewayDecisionClassifierModel(
        credential=GatewayCredential(
            api_key=GATEWAY_TOKEN_PLACEHOLDER, base_url="http://gateway/v1"
        ),
        model="dashscope/decision-model",
    )
    _install_fake_http(monkeypatch, captured, _FakeResponse(503, {}))
    with pytest.raises(RuntimeError, match="HTTP 503"):
        await model("s", _questions())
    _install_fake_http(monkeypatch, captured, _FakeResponse(200, {"model": "m"}))
    with pytest.raises(ValueError, match="answers"):
        await model("s", _questions())
    _install_fake_http(
        monkeypatch, captured, _FakeResponse(200, httpx.DecodingError("bad"))
    )
    with pytest.raises(ValueError, match="非 JSON"):
        await model("s", _questions())


def test_parse_purpose_and_billing_profile_accept_decision() -> None:
    assert parse_purpose("decision") == "decision"
    assert parse_billing_profile("decision_input") == "decision_input"
    assert parse_purpose("not-a-purpose") == "unknown"
    assert parse_billing_profile("not-a-profile") == "unknown"


def _client(
    payload: dict[str, Any] | None = None,
    *,
    status: int = 200,
    catalog: list[dict[str, Any]] | None = None,
    error: Exception | None = None,
) -> AccountMemoryModels:
    defaults: dict[str, Any] = {
        "version": 1,
        "memory_model_id": "qwen3.8-flash",
        "embedding_model_id": "openai/text-embedding-3-small",
        "rerank_model_id": None,
        "decision_model_id": None,
        "updated_at": "2026-12-23T00:00:00Z",
    }
    if payload is not None:
        defaults.update(payload)

    def handler(request: httpx.Request) -> httpx.Response:
        if error is not None:
            raise error
        if request.url.path == "/api/v1/models":
            return httpx.Response(200, json=catalog or [])
        return httpx.Response(status, json=defaults)

    return AccountMemoryModels(
        "http://cloud.test",
        transport=httpx.MockTransport(handler),
        auth_state=RuntimeAuthState("login-token", "gw-token"),
    )


async def test_resolve_decision_model_unconfigured_returns_none() -> None:
    assert await _client().resolve_decision_model() is None


async def test_resolve_decision_model_validates_and_builds_gateway_model() -> None:
    decision_id = "dashscope/decision-model"
    catalog = [
        {
            "model_id": decision_id,
            "is_available": True,
            "model_purpose": "decision",
            "billing_profile": "decision_input",
        }
    ]
    models = _client({"decision_model_id": decision_id}, catalog=catalog)
    model = await models.resolve_decision_model()
    assert isinstance(model, GatewayDecisionClassifierModel)
    assert model.model == decision_id
    assert str(model.credential.base_url) == "http://cloud.test/api/v1/model-gateway/v1"

    wrong_purpose = _client(
        {"decision_model_id": decision_id},
        catalog=[
            {
                "model_id": decision_id,
                "is_available": True,
                "model_purpose": "chat",
                "billing_profile": "chat_token",
            }
        ],
    )
    with pytest.raises(ModelConfigUnavailable) as wrong:
        await wrong_purpose.resolve_decision_model()
    assert wrong.value.reason == REASON_MODEL_UNAVAILABLE

    unavailable = _client(
        {"decision_model_id": decision_id},
        catalog=[{**catalog[0], "is_available": False}],
    )
    with pytest.raises(ModelConfigUnavailable) as down:
        await unavailable.resolve_decision_model()
    assert down.value.reason == REASON_MODEL_UNAVAILABLE

    with pytest.raises(ModelConfigUnavailable) as unreachable:
        await _client(
            {"decision_model_id": decision_id}, error=httpx.ConnectError("unreachable")
        ).resolve_decision_model()
    assert unreachable.value.reason == REASON_DEFAULTS_UNREACHABLE

    assert await _client({"decision_model_id": " "}).resolve_decision_model() is None
