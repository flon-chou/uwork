"""模型能力标签透出判据（§9.2/§9.11）。"""

from __future__ import annotations

from uwork_kernel.model.catalog import custom_model_capabilities, merged_models


def test_platform_capabilities_passthrough_including_null() -> None:
    views = merged_models(
        [
            {"model_id": "p/embed", "capabilities": ["embedding"]},
            {"model_id": "p/unknown", "capabilities": None},
            {"model_id": "p/missing"},
            {"model_id": "p/bad", "capabilities": "embedding"},
        ],
        [],
    )
    by_id = {view.model_id: view for view in views}
    assert by_id["p/embed"].capabilities == ["embedding"]
    assert by_id["p/unknown"].capabilities is None
    assert by_id["p/missing"].capabilities is None
    assert by_id["p/bad"].capabilities is None


def test_custom_model_capabilities_follow_local_purpose() -> None:
    assert custom_model_capabilities("chat") == ["text"]
    assert custom_model_capabilities(None) == ["text"]
    assert custom_model_capabilities("embedding") == ["embedding"]
    assert custom_model_capabilities("decision") == []


async def test_models_endpoint_emits_capabilities_for_platform_rows() -> None:
    """GET /v1/models 平台行透出 capabilities（null＝上游未提供）。"""
    import httpx
    from fastapi import FastAPI

    from uwork_kernel.api.models import build_models_router

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json=[
                {"model_id": "p/embed", "capabilities": ["embedding"]},
                {"model_id": "p/unknown", "capabilities": None},
            ],
        )

    app = FastAPI()
    app.include_router(
        build_models_router("http://cloud.test", transport=httpx.MockTransport(handler))
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://kernel",
        trust_env=False,
    ) as client:
        response = await client.get("/v1/models")
    assert response.status_code == 200
    models = {row["model_id"]: row for row in response.json()["models"]}
    assert models["p/embed"]["capabilities"] == ["embedding"]
    assert models["p/unknown"]["capabilities"] is None
