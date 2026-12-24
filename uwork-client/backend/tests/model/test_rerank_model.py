"""内核重排网关模型适配（官方 RAGMiddleware.rerank_model 公开契约；§6.5.7）。"""

from __future__ import annotations

from typing import Any

import httpx
import pytest
from agentscope.message import DataBlock, Msg, TextBlock
from agentscope.model import StructuredResponse
from fastapi import HTTPException

from uwork_kernel.model import gateway as gateway_module
from uwork_kernel.model.gateway import GatewayCredential, GatewayRerankModel
from uwork_kernel.platform.runtime_auth import (
    GATEWAY_TOKEN_PLACEHOLDER,
    RuntimeAuthState,
)


def _official_messages() -> list[Msg]:
    prompt = (
        "<rerank-task>\nRank the candidates below by their relevance to the "
        "user query, and return the ids of the 2 most relevant one(s) in "
        "descending relevance order.\n</rerank-task>\n\n"
        "<user-query>\n问题文本\n</user-query>"
    )
    return [
        Msg(
            name="user",
            role="user",
            content=[
                TextBlock(text=prompt),
                TextBlock(
                    text='<candidate id="c1" source="doc1">\n第一段内容\n</candidate>'
                ),
                TextBlock(
                    text='<candidate id="c2" source="doc2">\n第二段内容\n</candidate>'
                ),
            ],
        )
    ]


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
            del args, kwargs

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

    monkeypatch.setattr(gateway_module.httpx, "AsyncClient", FakeClient)


@pytest.fixture(autouse=True)
def _gateway_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    from uwork_kernel.platform import runtime_auth as auth

    monkeypatch.setattr(
        auth, "current", RuntimeAuthState("login-token", "gateway-token")
    )


async def test_official_message_parse_request_json_headers_and_index_mapping(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}
    _install_fake_http(
        monkeypatch,
        captured,
        _FakeResponse(
            200,
            {
                "results": [
                    {"index": 1, "relevance_score": 0.9},
                    {"index": 0, "relevance_score": 0.2},
                ],
                "usage": {"total_tokens": 12},
            },
        ),
    )
    model = GatewayRerankModel(
        credential=GatewayCredential(
            api_key=GATEWAY_TOKEN_PLACEHOLDER, base_url="http://gateway/v1"
        ),
        model="dashscope/qwen3-rerank",
    )
    assert model.credential.api_key.get_secret_value() == "gateway-token"
    model.reply_hint = "reply-rerank-1"

    response = await model.generate_structured_output(
        _official_messages(), structured_model=None
    )

    assert isinstance(response, StructuredResponse)
    assert response.content == {"ids": ["c2", "c1"]}
    assert captured["url"] == "http://gateway/v1/reranks"
    assert captured["headers"]["Authorization"] == "Bearer gateway-token"
    assert captured["headers"]["X-UWork-Reply-Id"] == "reply-rerank-1"
    assert captured["headers"]["X-UWork-Request-Id"].startswith("krq")
    assert captured["json"] == {
        "model": "dashscope/qwen3-rerank",
        "query": "问题文本",
        "documents": ["第一段内容", "第二段内容"],
        "top_n": 2,
    }


async def test_non_text_candidate_is_skipped_and_not_sent_upstream(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}
    _install_fake_http(
        monkeypatch,
        captured,
        _FakeResponse(200, {"results": [{"index": 0, "relevance_score": 0.5}]}),
    )
    messages = [
        Msg(
            name="user",
            role="user",
            content=[
                TextBlock(
                    text=(
                        "<rerank-task>return the ids of the 2 most relevant</rerank-task>"
                        "<user-query>\n问题\n</user-query>"
                    )
                ),
                TextBlock(
                    text='<candidate id="c1" source="s1">\n文本一\n</candidate>'
                ),
                TextBlock(text='<candidate id="c2" source="s2">'),
                DataBlock(
                    source={
                        "type": "base64",
                        "data": "AA==",
                        "media_type": "image/png",
                    }
                ),
                TextBlock(text="</candidate>"),
                TextBlock(
                    text='<candidate id="c3" source="s3">\n文本三\n</candidate>'
                ),
            ],
        )
    ]
    query, candidates, skipped = GatewayRerankModel.parse_rerank_messages(messages)
    assert query == "问题"
    assert [cid for cid, _ in candidates] == ["c1", "c3"]
    assert skipped == ["c2"]

    model = GatewayRerankModel(
        credential=GatewayCredential(
            api_key=GATEWAY_TOKEN_PLACEHOLDER, base_url="http://gateway/v1"
        ),
        model="dashscope/qwen3-rerank",
    )
    response = await model.generate_structured_output(messages)
    assert response.content == {"ids": ["c1"]}
    assert captured["json"]["documents"] == ["文本一", "文本三"]
    assert captured["json"]["top_n"] == 2


async def test_missing_token_raises_503_without_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from uwork_kernel.platform import runtime_auth as auth

    monkeypatch.setattr(auth, "current", RuntimeAuthState())
    with pytest.raises(HTTPException) as exc:
        GatewayRerankModel(
            credential=GatewayCredential(
                api_key=GATEWAY_TOKEN_PLACEHOLDER, base_url="http://gateway/v1"
            ),
            model="dashscope/qwen3-rerank",
        )
    assert exc.value.status_code == 503
    assert exc.value.detail["code"] == "KERNEL_AUTH_UNAVAILABLE"


async def test_upstream_error_or_malformed_response_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}
    model = GatewayRerankModel(
        credential=GatewayCredential(
            api_key=GATEWAY_TOKEN_PLACEHOLDER, base_url="http://gateway/v1"
        ),
        model="dashscope/qwen3-rerank",
    )
    _install_fake_http(monkeypatch, captured, _FakeResponse(503, {}))
    with pytest.raises(RuntimeError, match="HTTP 503"):
        await model.generate_structured_output(_official_messages())

    _install_fake_http(monkeypatch, captured, _FakeResponse(200, {"wrong": []}))
    with pytest.raises(ValueError, match="results"):
        await model.generate_structured_output(_official_messages())

    _install_fake_http(
        monkeypatch, captured, _FakeResponse(200, httpx.DecodingError("bad"))
    )
    with pytest.raises(ValueError, match="非 JSON"):
        await model.generate_structured_output(_official_messages())
