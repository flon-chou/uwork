"""能力注册表合并判据（T-c03；US-CLI-22/23/24/26；§9.2/§9.7/§9.9）。

- 合并规则：能力以官方卡为准（sunset 一律不可用＋「模型下线」）、商业以
  云端为准（is_available/默认档/展示/风险位/价格）；
- 三态能力：不支持置灰/强制思考锁定（Kimi K3 旗舰）/仅预算档
  （「高 · 16K」预算文案，§9.9 映射驱动）；
- ``GET /v1/models``：Authorization 透传、云端不可达降级仅官方卡＋显式标注；
- 覆盖层独有目录模型照发（能力字段未知态）。
"""

from __future__ import annotations

import httpx
from agentscope.model import ModelCard

from uwork_kernel.app import build_app
from uwork_kernel.capability_registry import (
    BUDGET_LEVEL_LABELS,
    REASON_COMMERCIAL,
    REASON_NOT_DEPLOYED,
    REASON_SUNSET,
    merged_models,
    official_cards,
)
from uwork_kernel.identity import sign_ticket
from uwork_kernel.model_window import default_window_tokens

SECRET = b"t-c03-registry-secret-0123456789"
ACCOUNT = "qz4m2xk7ab3c"


def _overlay(**overrides):
    row = {
        "model_id": "qwen3.5-plus",
        "provider": "dashscope",
        "icon_url": "https://cloud.test/model-icons/dashscope.svg",
        "is_available": True,
        "display_group": "通义千问",
        "sort_order": 1,
        "default_level": "medium",
        "default_window_tokens": 200_000,
        "level_map": {},
        "price": {"rate_version": 1, "input_credits_per_ktok": "0.8"},
    }
    row.update(overrides)
    return row


def test_default_window_tokens_uses_200k_and_small_model_ceiling():
    # 平台默认窗口唯一规则（软件设计 §9.4；2026-11-29 裁定）
    assert default_window_tokens(1_000_000) == 200_000
    assert default_window_tokens(128_000) == 115_200
    assert default_window_tokens(None) is None
    assert default_window_tokens(0) is None


def test_models_view_exposes_tokens_not_ratio():
    views = merged_models([_overlay(default_window_tokens=200_000)])
    view = next(v for v in views if v.model_id == "qwen3.5-plus")
    assert view.context_size == 1_000_000
    assert view.default_window_tokens == 200_000
    assert not hasattr(view, "default_window_ratio")


def test_official_cards_cover_known_flagships():
    cards = official_cards()
    names = {c.name for c in cards}
    assert len(cards) >= 50, "官方能力卡全集应在百级（10 类 × 数档）"
    assert "glm-5.2" in names
    assert "kimi-k3" in names


def test_official_cards_dedupe_cross_class_same_name():
    """跨类同名官方卡（如百炼与官方端点都提供同一模型）按名去重，目录唯一。"""
    cards = official_cards()
    names = [c.name for c in cards]
    assert len(names) == len(set(names)), "同名模型在目录中必须唯一"


def test_merge_capability_from_official_card_commercial_from_overlay():
    views = merged_models([_overlay()])
    view = next(v for v in views if v.model_id == "qwen3.5-plus")
    # 能力＝官方卡（思考支持、窗口、滑杆区间）
    assert view.supports_thinking is True
    assert view.context_size == 1_000_000
    assert view.slider_bounds == (200_000, 900_000)
    # 商业＝云端覆盖层（默认档、展示、价格）
    assert view.default_level == "medium"
    assert view.display_group == "通义千问"
    assert view.provider == "dashscope"
    assert view.icon_url == "https://cloud.test/model-icons/dashscope.svg"
    assert view.price is not None
    assert view.is_available is True


def test_cloud_label_wins_and_offline_auto_names():
    views = merged_models([_overlay(label="运营名称")])
    assert next(v for v in views if v.model_id == "qwen3.5-plus").label == "运营名称"
    offline = merged_models(None)
    assert next(v for v in offline if v.model_id == "qwen3.5-plus").label == "Qwen3.5-Plus"


def test_overlay_cannot_override_official_level_map():
    views = merged_models([
        _overlay(level_map={"high": {"top_k": 5}}),
    ])
    view = next(v for v in views if v.model_id == "qwen3.5-plus")

    assert "top_k" not in view.level_map["high"]


def test_unsupported_default_level_falls_back_to_official_default():
    card = ModelCard(
        name="effort-model",
        label="Effort Model",
        status="active",
        context_size=131072,
        output_size=8192,
        parameter_schema={
            "properties": {
                "reasoning_effort": {
                    "type": "string",
                    "enum": ["low", "max"],
                    "default": "max",
                },
            },
        },
        parameters_overrides={},
    )

    views = merged_models([
        _overlay(model_id="effort-model", default_level="medium"),
    ], [card])

    assert views[0].default_level == "max"


def test_level_map_uses_official_effort_compatibility_and_budget_cap():
    deepseek = next(c for c in official_cards() if c.name == "deepseek-chat")
    deepseek_view = merged_models([_overlay(model_id="deepseek-chat")], [deepseek])[0]
    assert "off" not in deepseek_view.level_map
    assert deepseek_view.level_map["low"]["reasoning_effort"] == "high"
    assert deepseek_view.level_map["medium"]["reasoning_effort"] == "high"
    assert deepseek_view.level_map["max"]["reasoning_effort"] == "max"

    budget_card = ModelCard(
        name="budget-model",
        label="Budget Model",
        status="active",
        context_size=131072,
        output_size=8192,
        output_types=["text/plain", "application/x-thinking"],
        parameter_schema={
            "properties": {
                "thinking_enable": {"type": "boolean"},
                "thinking_budget": {"type": "integer", "maximum": 8192},
            },
        },
        parameters_overrides={},
    )
    budget_view = merged_models([_overlay(model_id="budget-model")], [budget_card])[0]
    assert budget_view.level_map["max"]["thinking_budget"] == 8192


def test_conflict_official_sunset_wins_over_overlay_available():
    """冲突裁定：官方卡 sunset 时覆盖层 is_available=true 也判不可用。"""
    sunset_card = ModelCard(
        name="legacy-model",
        label="旧模型",
        status="sunset",
        context_size=131072,
        output_size=8192,
        parameter_schema={"properties": {}},
        parameters_overrides={},
    )
    views = merged_models(
        [_overlay(model_id="legacy-model", is_available=True)], [sunset_card]
    )
    view = views[0]
    assert view.is_available is False
    assert view.unavailable_reason == REASON_SUNSET


def test_unavailable_overlay_marks_commercial_reason():
    views = merged_models([_overlay(is_available=False)])
    view = next(v for v in views if v.model_id == "qwen3.5-plus")
    assert view.is_available is False
    assert view.unavailable_reason == REASON_COMMERCIAL


def test_reachable_cloud_without_catalog_row_marks_not_deployed():
    card = ModelCard(
        name="catalog-empty-model",
        label="未部署模型",
        status="active",
        context_size=131072,
        output_size=8192,
        parameter_schema={"properties": {}},
        parameters_overrides={},
    )
    views = merged_models([], [card])
    assert len(views) == 1
    assert views[0].is_available is False
    assert views[0].unavailable_reason == REASON_NOT_DEPLOYED


def test_reachable_cloud_keeps_catalog_rows_selectable():
    catalog_card = ModelCard(
        name="catalog-model",
        label="已部署模型",
        status="active",
        context_size=131072,
        output_size=8192,
        parameter_schema={"properties": {}},
        parameters_overrides={},
    )
    other_card = ModelCard(
        name="other-model",
        label="未部署模型",
        status="active",
        context_size=131072,
        output_size=8192,
        parameter_schema={"properties": {}},
        parameters_overrides={},
    )
    views = merged_models(
        [_overlay(model_id="catalog-model")], [catalog_card, other_card]
    )
    by_id = {view.model_id: view for view in views}
    assert by_id["catalog-model"].is_available is True
    assert by_id["catalog-model"].unavailable_reason is None
    assert by_id["other-model"].is_available is False
    assert by_id["other-model"].unavailable_reason == REASON_NOT_DEPLOYED


def test_three_capability_states():
    cards = official_cards()
    views = merged_models(None, cards)
    by_id = {v.model_id: v for v in views}
    # ① 强制思考锁定（Kimi K3 旗舰恒开：参数覆盖 thinking_enable.hidden）
    kimi = by_id.get("kimi-k3")
    assert kimi is not None and kimi.thinking_forced is True
    # ② 仅预算档（有 thinking_budget 无 reasoning_effort →「高 · 16K」文案）
    budget_views = [v for v in views if v.budget_only]
    assert budget_views, "官方 DashScope 系应有预算档模型"
    sample = budget_views[0]
    assert sample.level_labels == BUDGET_LEVEL_LABELS
    assert sample.level_labels["high"] == "高 · 16K"
    # ③ 不支持思考（output_types 无 x-thinking）→开关置灰
    plain = [v for v in views if not v.supports_thinking]
    assert plain, "官方卡全集应含不支持思考的模型"


def test_overlay_only_catalog_model_included_with_unknown_capability():
    views = merged_models([_overlay(model_id="gateway-only-model")])
    view = next(v for v in views if v.model_id == "gateway-only-model")
    assert view.has_official_card is False
    assert view.context_size is None
    assert view.slider_bounds is None
    assert view.is_available is True
    assert view.label == "Gateway-Only-Model"


def test_offline_degrades_to_official_cards_only():
    views = merged_models(None)
    assert all(v.price is None for v in views)
    assert all(v.display_group is None for v in views)
    # 无覆盖层时默认档回退平台缺省（medium）；默认窗口按官方卡 context_size 计算 tokens
    view = next(v for v in views if v.model_id == "qwen3.5-plus")
    assert view.default_level == "medium"
    assert view.default_window_tokens == 200_000


def test_models_endpoint_forwards_authorization_and_merges(tmp_path):
    """GET /v1/models：Authorization 透传＋合并视图＋票据门（§8.13）。"""
    import asyncio

    captured: dict[str, str | None] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["authorization"] = request.headers.get("authorization")
        return httpx.Response(
            200,
            json=[
                _overlay(
                    model_id="glm-5.2",
                    default_level="high",
                )
            ],
        )

    from uwork_kernel.capability_registry import build_models_router

    router_app = httpx.ASGITransport(app=_mount(build_models_router(
        "http://cloud.test", transport=httpx.MockTransport(handler)
    )))
    async def call() -> httpx.Response:
        async with httpx.AsyncClient(
            transport=router_app, base_url="http://kernel", trust_env=False
        ) as client:
            return await client.get(
                "/v1/models", headers={"Authorization": "Bearer token-1"}
            )

    response = asyncio.run(call())
    assert response.status_code == 200
    assert captured["authorization"] == "Bearer token-1"
    body = response.json()
    assert body["overlay_available"] is True
    glm = next(m for m in body["models"] if m["model_id"] == "glm-5.2")
    assert glm["default_level"] == "high"
    assert glm["provider"] == "dashscope"
    assert glm["icon_url"] == "https://cloud.test/model-icons/dashscope.svg"
    assert "thinking_ineffective_risk" not in glm
    assert glm["slider_bounds"] == [200_000, 900_000]


def test_models_endpoint_empty_catalog_available_but_unselectable():
    import asyncio

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=[])

    from uwork_kernel.capability_registry import build_models_router

    transport = httpx.ASGITransport(
        app=_mount(build_models_router(
            "http://cloud.test", transport=httpx.MockTransport(handler)
        ))
    )

    async def call() -> httpx.Response:
        async with httpx.AsyncClient(
            transport=transport, base_url="http://kernel", trust_env=False
        ) as client:
            return await client.get("/v1/models")

    response = asyncio.run(call())
    body = response.json()
    assert body["overlay_available"] is True
    assert body["models"]
    assert all(model["is_available"] is False for model in body["models"])


def test_models_endpoint_offline_marks_overlay_unavailable(tmp_path):
    import asyncio

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("云端不可达")

    from uwork_kernel.capability_registry import build_models_router

    transport = httpx.ASGITransport(
        app=_mount(build_models_router(
            "http://cloud.test", transport=httpx.MockTransport(handler)
        ))
    )

    async def call() -> httpx.Response:
        async with httpx.AsyncClient(
            transport=transport, base_url="http://kernel", trust_env=False
        ) as client:
            return await client.get("/v1/models")

    response = asyncio.run(call())
    body = response.json()
    assert body["overlay_available"] is False, "断网降级必须显式标注，不静默"
    assert len(body["models"]) >= 50


def _mount(router):
    from fastapi import FastAPI

    app = FastAPI()
    app.include_router(router)
    return app


def test_app_mounts_models_router(tmp_path, monkeypatch):
    """app.py 挂接段（只追加）：/v1/models 在票据门后可达（真起内核先例）。"""
    import test_official_execution_probe as probe

    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path))
    app = build_app(
        tmp_path / "data", secret=SECRET, server_url="http://127.0.0.1:1",
        account_id=ACCOUNT,
    )
    server = probe._start_server(app)
    base = f"http://127.0.0.1:{probe._get_port(server)}"
    ticket = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}
    try:
        with httpx.Client(base_url=base, headers=ticket, trust_env=False, timeout=30) as c:
            ok = c.get("/v1/models")
            assert ok.status_code == 200
            assert ok.json()["overlay_available"] is False
            assert len(ok.json()["models"]) >= 50
        with httpx.Client(base_url=base, trust_env=False, timeout=30) as c:
            denied = c.get("/v1/models")
            assert denied.status_code == 401, "票据门：无票据 401"
    finally:
        server.should_exit = True
