"""``GET /v1/models``：Authorization 透传取云端覆盖层，官方卡就地合并。"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import httpx
from fastapi import APIRouter, Request

from uwork_kernel.model.catalog import MergedModelView, merged_models
from uwork_kernel.model.custom import custom_model_views
from uwork_kernel.platform.observability import trace_event_hooks


def build_models_router(
    server_url: str,
    transport: httpx.AsyncBaseTransport | None = None,
    on_overlay_refreshed: Callable[[list[dict[str, Any]] | None], None] | None = None,
) -> APIRouter:
    router = APIRouter()
    client = httpx.AsyncClient(
        base_url=server_url,
        trust_env=False,
        transport=transport,
        event_hooks=trace_event_hooks(),
    )

    @router.get("/v1/models")
    async def list_models(request: Request) -> dict[str, Any]:
        headers = {
            k: v
            for k, v in request.headers.items()
            if k.lower() in ("authorization", "accept")
        }
        overlay_rows: list[dict[str, Any]] | None = None
        overlay_available = False
        try:
            upstream = await client.get("/api/v1/models", headers=headers)
            if upstream.status_code == 200:
                body = upstream.json()
                if isinstance(body, list):
                    overlay_rows = body
                    overlay_available = True
        except httpx.HTTPError:
            overlay_available = False
        if overlay_rows is not None and on_overlay_refreshed is not None:
            on_overlay_refreshed(overlay_rows)
        views = merged_models(overlay_rows)
        return {
            "overlay_available": overlay_available,
            "models": [_view_json(v) for v in views] + custom_model_views(),
        }

    return router


def _view_json(view: MergedModelView) -> dict[str, Any]:
    return {
        "model_id": view.model_id,
        "model_class": view.model_class,
        "label": view.label,
        "status": view.status,
        "context_size": view.context_size,
        "output_size": view.output_size,
        "supports_thinking": view.supports_thinking,
        "thinking_forced": view.thinking_forced,
        "is_available": view.is_available,
        "unavailable_reason": view.unavailable_reason,
        "display_group": view.display_group,
        "sort_order": view.sort_order,
        "default_level": view.default_level,
        "thinking_levels": view.thinking_levels,
        "default_window_tokens": view.default_window_tokens,
        "level_map": view.level_map,
        "price": view.price,
        "slider_bounds": list(view.slider_bounds) if view.slider_bounds else None,
        "has_official_card": view.has_official_card,
        "provider": view.provider,
        "icon_url": view.icon_url,
        "capabilities": view.capabilities,
        "embedding_dimensions": view.embedding_dimensions,
        "model_purpose": view.model_purpose,
        "billing_profile": view.billing_profile,
        "embedding_dimension_options": view.embedding_dimension_options or [],
        "embedding_dimension_default": view.embedding_dimension_default,
        "source": "platform",
    }
