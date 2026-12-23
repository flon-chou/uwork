"""GatewayRerankModel 适配与官方 rerank 消息解析判据（§6.5.7/§9.11）。

- 官方 rerank 消息形态：``<user-query>`` 与 ``<candidate id="cN" source="...">`` 文本块；
- 仅文本候选进入 documents，非文本候选跳过；
- 经网关统一重排出口调用并带轮归属头，响应 results 按 index 映射回候选 id。
"""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
from agentscope.message import DataBlock, Msg, TextBlock, URLSource
from agentscope.model import StructuredResponse
from pydantic import BaseModel, SecretStr

from uwork_kernel.model.catalog import build_gateway_rerank_model
from uwork_kernel.model.gateway import (
    GatewayCredential,
    GatewayRerankModel,
    extract_rerank_inputs,
)
from uwork_kernel.platform.runtime_auth import RuntimeAuthState


class _RerankOutput(BaseModel):
    ids: list[str]


def _official_messages(query: str = "如何重置密码") -> list[Msg]:
    prompt = (
        "<rerank-task>\nRank the candidates below by their relevance to the user query.\n"
        "</rerank-task>\n\n"
        f"<user-query>\n{query}\n</user-query>"
    )
    content = [
        TextBlock(text=prompt),
        TextBlock(text='<candidate id="c1" source="a.md">\n第一段内容\n</candidate>'),
        TextBlock(text='<candidate id="c2" source="b.md">\n第二段内容\n</candidate>'),
    ]
    return [Msg(name="user", role="user", content=content)]


def _model(
    handler: Any, *, token: str = "gw-token", reply_hint: str = "reply-1"
) -> GatewayRerankModel:
    credential = GatewayCredential(
        api_key=SecretStr(token),
        base_url="http://cloud.test/api/v1/model-gateway/v1",
    )
    model = GatewayRerankModel(
        credential=credential,
        model="dashscope/qwen3-rerank",
        transport=httpx.MockTransport(handler),
    )
    model.reply_hint = reply_hint
    return model


async def test_gateway_rerank_model_posts_to_gateway_and_maps_ids_by_index() -> None:
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(
            200,
            json={
                "results": [
                    {"index": 1, "relevance_score": 0.9},
                    {"index": 0, "relevance_score": 0.2},
                ],
                "usage": {"total_tokens": 12},
            },
        )

    model = _model(handler, reply_hint="reply-rerank-9")
    response = await model.generate_structured_output(
        messages=_official_messages(), structured_model=_RerankOutput
    )

    assert isinstance(response, StructuredResponse)
    assert response.content == {"ids": ["c2", "c1"]}
    assert len(captured) == 1
    request = captured[0]
    assert request.method == "POST"
    assert request.url.path == "/api/v1/model-gateway/v1/reranks"
    assert request.headers["authorization"] == "Bearer gw-token"
    assert request.headers["x-uwork-reply-id"] == "reply-rerank-9"
    assert request.headers["x-uwork-request-id"].startswith("krq")
    body = json.loads(request.content)
    assert body == {
        "model": "dashscope/qwen3-rerank",
        "query": "如何重置密码",
        "documents": ["第一段内容", "第二段内容"],
    }


async def test_extract_rerank_inputs_skips_non_text_candidates() -> None:
    prompt = "<rerank-task>x</rerank-task>\n\n<user-query>\n查询词\n</user-query>"
    content: list[Any] = [
        TextBlock(text=prompt),
        TextBlock(text='<candidate id="c1" source="a.md">\n纯文本一\n</candidate>'),
        TextBlock(text='<candidate id="c2" source="b.png">'),
        DataBlock(
            source=URLSource(url="https://example.test/b.png", media_type="image/png")
        ),
        TextBlock(text="</candidate>"),
        TextBlock(text='<candidate id="c3" source="c.md">\n纯文本三\n</candidate>'),
    ]
    query, candidates = extract_rerank_inputs(
        [Msg(name="user", role="user", content=content)]
    )
    assert query == "查询词"
    assert candidates == [("c1", "纯文本一"), ("c3", "纯文本三")]


async def test_extract_rerank_inputs_rejects_missing_query_or_candidates() -> None:
    with pytest.raises(ValueError):
        extract_rerank_inputs(
            [
                Msg(
                    name="user",
                    role="user",
                    content=[
                        TextBlock(
                            text='<candidate id="c1" source="a.md">\nx\n</candidate>'
                        )
                    ],
                )
            ]
        )
    with pytest.raises(ValueError):
        extract_rerank_inputs(
            [
                Msg(
                    name="user",
                    role="user",
                    content=[TextBlock(text="<user-query>\nq\n</user-query>")],
                )
            ]
        )


async def test_gateway_rerank_model_rejects_plain_call_and_http_error() -> None:
    ok = _model(lambda request: httpx.Response(200, json={"results": [], "usage": {}}))
    with pytest.raises(RuntimeError):
        await ok._call_api(None, [])

    failing = _model(
        lambda request: httpx.Response(
            503, json={"code": "GATEWAY_CHANNEL_UNAVAILABLE"}
        )
    )
    with pytest.raises(RuntimeError):
        await failing.generate_structured_output(
            messages=_official_messages(), structured_model=_RerankOutput
        )


def test_build_gateway_rerank_model_resolves_placeholder_and_base_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from uwork_kernel.platform import runtime_auth as auth

    monkeypatch.setattr(auth, "current", RuntimeAuthState("login-token", "gateway-token"))
    model = build_gateway_rerank_model("http://cloud.test", "dashscope/qwen3-rerank")
    assert isinstance(model, GatewayRerankModel)
    assert model.model == "dashscope/qwen3-rerank"
    assert str(model.credential.base_url) == "http://cloud.test/api/v1/model-gateway/v1"
    assert model.credential.api_key.get_secret_value() == "gateway-token"
    assert model.reply_hint == "unattributed"


async def test_resolve_platform_rerank_model_gates_on_config_and_availability(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from uwork_kernel.knowledge.base import resolve_platform_rerank_model
    from uwork_kernel.model.catalog import ModelCatalogUnavailable
    from uwork_kernel.model.config import RERANK_MODEL_REQUIRED, ModelConfigUnavailable
    from uwork_kernel.platform import runtime_auth as auth

    monkeypatch.setattr(auth, "current", RuntimeAuthState("login-token", "gateway-token"))

    class Fake:
        def __init__(self, rerank_id: str | None, catalog: Any = None, error: Any = None):
            self._rerank_id = rerank_id
            self._catalog = catalog or []
            self._error = error
            self.catalog_reads = 0

        async def read_rerank_model_id(self) -> str | None:
            return self._rerank_id

        async def read_models_catalog(self) -> list[dict[str, Any]]:
            self.catalog_reads += 1
            if self._error is not None:
                raise self._error
            return self._catalog

    unconfigured = Fake(None)
    assert await resolve_platform_rerank_model(unconfigured, "http://cloud.test") is None
    assert unconfigured.catalog_reads == 0

    with pytest.raises(ModelConfigUnavailable) as exc:
        await resolve_platform_rerank_model(Fake("byok:any"), "http://cloud.test")
    assert exc.value.code == RERANK_MODEL_REQUIRED

    unavailable = Fake(
        "dashscope/qwen3-rerank",
        [{"model_id": "dashscope/qwen3-rerank", "is_available": False, "capabilities": ["rerank"]}],
    )
    assert await resolve_platform_rerank_model(unavailable, "http://cloud.test") is None

    missing = Fake("dashscope/qwen3-rerank", [])
    assert await resolve_platform_rerank_model(missing, "http://cloud.test") is None

    unreachable = Fake(
        "dashscope/qwen3-rerank", error=ModelCatalogUnavailable("boom")
    )
    assert await resolve_platform_rerank_model(unreachable, "http://cloud.test") is None

    available = Fake(
        "dashscope/qwen3-rerank",
        [{"model_id": "dashscope/qwen3-rerank", "is_available": True, "capabilities": ["rerank"]}],
    )
    model = await resolve_platform_rerank_model(available, "http://cloud.test")
    assert isinstance(model, GatewayRerankModel)
    assert model.model == "dashscope/qwen3-rerank"
