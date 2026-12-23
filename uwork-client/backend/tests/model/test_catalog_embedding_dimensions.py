"""模型目录向量维度透出判据（§9.11；ADR-035；US-CLI-103）。

- ``/v1/models`` 平台行透出云端目录下发 ``embedding_dimensions``（仅展示与筛选，
  不参与路由与计费）；非正整数/缺失按 ``null``（未补齐维度，不猜维度）。
"""

from __future__ import annotations

import httpx
from fastapi import FastAPI

from uwork_kernel.api.models import build_models_router
from uwork_kernel.model.catalog import merged_models


def test_merged_models_passes_embedding_dimensions_positive_int_only() -> None:
    rows = [
        {
            "model_id": "p/embed",
            "capabilities": ["embedding"],
            "embedding_dimensions": 1024,
        },
        {"model_id": "p/zero", "capabilities": ["embedding"], "embedding_dimensions": 0},
        {
            "model_id": "p/str",
            "capabilities": ["embedding"],
            "embedding_dimensions": "1024",
        },
        {"model_id": "p/bool", "capabilities": ["embedding"], "embedding_dimensions": True},
        {"model_id": "p/none", "capabilities": ["embedding"], "embedding_dimensions": None},
        {"model_id": "p/missing", "capabilities": ["embedding"]},
    ]
    by_id = {view.model_id: view for view in merged_models(rows, [])}
    assert by_id["p/embed"].embedding_dimensions == 1024
    for model_id in ("p/zero", "p/str", "p/bool", "p/none", "p/missing"):
        assert by_id[model_id].embedding_dimensions is None


async def test_models_endpoint_emits_embedding_dimensions() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json=[
                {
                    "model_id": "openai/text-embedding-3-small",
                    "capabilities": ["embedding"],
                    "embedding_dimensions": 1536,
                },
                {
                    "model_id": "p/unfilled",
                    "capabilities": ["embedding"],
                    "embedding_dimensions": None,
                },
            ],
        )

    app = FastAPI()
    app.include_router(
        build_models_router("http://cloud.test", transport=httpx.MockTransport(handler))
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://kernel", trust_env=False
    ) as client:
        response = await client.get("/v1/models")
    assert response.status_code == 200
    models = {row["model_id"]: row for row in response.json()["models"]}
    assert models["openai/text-embedding-3-small"]["embedding_dimensions"] == 1536
    assert models["p/unfilled"]["embedding_dimensions"] is None
