"""网关嵌入模型子类判据（§6.5.6 统一嵌入出口；§8.19.2 保留件 4）。"""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import SecretStr

from uwork_kernel.model import gateway_embedding as module
from uwork_kernel.model.gateway import GatewayCredential
from uwork_kernel.model.gateway_embedding import (
    GatewayEmbeddingModel,
    GatewayRequestRejected,
    UnsupportedEmbeddingInput,
)


def _model() -> GatewayEmbeddingModel:
    return GatewayEmbeddingModel(
        credential=GatewayCredential(
            api_key=SecretStr("sk-not-placeholder"), base_url="http://127.0.0.1:1/v1"
        ),
        model="test-embedding",
        dimensions=8,
    )


def test_batch_size_follows_upstream_item_limit() -> None:
    assert _model().batch_size == 10


async def test_non_text_input_fails_fast_without_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    model = _model()

    async def boom(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("非文本输入不得触达网关")

    monkeypatch.setattr(module.OpenAIEmbeddingModel, "_call_api", boom)
    with pytest.raises(UnsupportedEmbeddingInput):
        await model._call_api([{"type": "data", "source": {"data": "..."}}])


async def test_gateway_400_becomes_readable_rejection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    model = _model()

    class _Rejected(Exception):
        status_code = 400
        body = {
            "code": "GATEWAY_UPSTREAM_REJECTED",
            "detail": {"message": "上游拒绝"},
        }

    async def raise_rejected(_self: Any, _inputs: Any, **_kwargs: Any) -> Any:
        raise _Rejected()

    monkeypatch.setattr(module.OpenAIEmbeddingModel, "_call_api", raise_rejected)
    with pytest.raises(GatewayRequestRejected) as excinfo:
        await model._call_api(["文本"])
    assert "GATEWAY_UPSTREAM_REJECTED" in str(excinfo.value)
    assert "上游拒绝" in str(excinfo.value)


async def test_non_400_error_passes_through(monkeypatch: pytest.MonkeyPatch) -> None:
    model = _model()

    class _Unavailable(Exception):
        status_code = 503

    async def raise_unavailable(_self: Any, _inputs: Any, **_kwargs: Any) -> Any:
        raise _Unavailable()

    monkeypatch.setattr(module.OpenAIEmbeddingModel, "_call_api", raise_unavailable)
    with pytest.raises(_Unavailable):
        await model._call_api(["文本"])


def test_rejection_detail_absent_without_problem_body() -> None:
    assert module._gateway_rejection_detail(RuntimeError("boom")) is None
