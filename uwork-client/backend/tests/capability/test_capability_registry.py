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

from uwork_kernel.assembly.app import build_app
from uwork_kernel.model.catalog import (
    REASON_COMMERCIAL,
    merged_models,
    official_cards,
)
from uwork_kernel.model.window import default_window_tokens
from uwork_kernel.platform.identity import sign_ticket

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
        "thinking_levels": ["low", "medium", "high", "xhigh", "max"],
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
    views = merged_models([_overlay(default_window_tokens=200_000, context_window=1_000_000)])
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


def test_merge_capability_from_snapshot_and_commercial_from_overlay():
    views = merged_models([_overlay(capabilities=["thinking"], context_window=1_000_000)])
    view = next(v for v in views if v.model_id == "qwen3.5-plus")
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
    assert merged_models(None) == []


def test_overlay_cannot_override_official_level_map():
    views = merged_models([
        _overlay(level_map={"high": {"top_k": 5}}),
    ])
    view = next(v for v in views if v.model_id == "qwen3.5-plus")

    assert "top_k" not in view.level_map["high"]


def test_unsupported_default_level_falls_back_to_higher_nearest_then_strongest():
    views = merged_models([
        _overlay(model_id="only-strong", thinking_levels=["low", "max"], default_level="medium"),
        _overlay(model_id="no-high-no-stronger", thinking_levels=["low", "medium"],
                 default_level="xhigh"),
        _overlay(model_id="with-high", thinking_levels=["low", "high", "xhigh"],
                 default_level="bogus"),
    ], [])
    by_id = {v.model_id: v for v in views}
    # 未给默认档且无 high：比 high 强的最近一档（max）
    assert by_id["only-strong"].default_level == "max"
    # 无 high 也无更强档：取支持档位里最强的一档（medium）
    assert by_id["no-high-no-stronger"].default_level == "medium"
    # 支持档位含 high：回落 high
    assert by_id["with-high"].default_level == "high"


def test_level_map_uses_runtime_parameter_class_and_five_level_names():
    view = merged_models([_overlay(
        model_id="deepseek-v4.1-flash",
        thinking_levels=["low", "high", "xhigh", "max"],
    )], [])[0]
    # 字段面取实际运行参数类 OpenAIChatModel.Parameters，不再被 DashScope 卡 schema 过滤
    assert view.level_map["low"]["reasoning_effort"] == "low"
    assert view.level_map["high"]["reasoning_effort"] == "high"
    assert view.level_map["xhigh"]["reasoning_effort"] == "xhigh"
    # max 保留档位名，不再降为 xhigh；且不带 thinking_budget（参数类无该字段）
    assert view.level_map["max"]["reasoning_effort"] == "max"
    assert view.level_map["max"]["thinking_enable"] is True
    assert "thinking_budget" not in view.level_map["max"]
    assert "thinking_budget" not in view.level_map["high"]
    assert view.level_map["off"]["thinking_enable"] is False
    assert view.level_map["off"]["reasoning_effort"] == "none"


def test_model_without_level_info_has_no_level_controls():
    views = merged_models([
        _overlay(model_id="legacy", capabilities=["text", "thinking"], thinking_levels=None,
                 default_level="medium"),
        _overlay(model_id="no-levels", capabilities=["text", "thinking"], thinking_levels=[],
                 default_level="medium"),
    ], [])
    by_id = {v.model_id: v for v in views}
    assert by_id["legacy"].thinking_levels is None
    assert by_id["legacy"].level_map == {}
    assert by_id["legacy"].default_level == "medium"
    assert by_id["no-levels"].thinking_levels == []
    assert by_id["no-levels"].level_map == {}
    assert by_id["no-levels"].default_level == "medium"


def test_official_card_does_not_override_snapshot_availability():
    """能力与可用性取快照与商业覆盖，不再以官方卡状态覆盖。"""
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
    assert view.is_available is True
    assert view.unavailable_reason is None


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
    assert views == []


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
    assert "other-model" not in by_id


def test_three_capability_states():
    views = merged_models([
        _overlay(model_id="dashscope/thinking", capabilities=["text", "thinking"]),
        _overlay(model_id="dashscope/plain", capabilities=["text"]),
        _overlay(model_id="dashscope/unknown", capabilities=None),
    ], official_cards())
    by_id = {v.model_id: v for v in views}
    assert by_id["dashscope/thinking"].supports_thinking is True
    assert by_id["dashscope/plain"].supports_thinking is False
    assert by_id["dashscope/unknown"].supports_thinking is None


def test_overlay_only_catalog_model_included_with_unknown_capability():
    views = merged_models([_overlay(model_id="gateway-only-model")])
    view = next(v for v in views if v.model_id == "gateway-only-model")
    assert view.has_official_card is False
    assert view.context_size is None
    assert view.slider_bounds is None
    assert view.is_available is True
    assert view.label == "Gateway-Only-Model"


def test_offline_degrades_to_snapshot_only():
    assert merged_models(None) == []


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
                    capabilities=["thinking"],
                    context_window=1_000_000,
                )
            ],
        )

    from uwork_kernel.api.models import build_models_router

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

    from uwork_kernel.api.models import build_models_router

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
    assert body["models"] == []


def test_models_endpoint_offline_marks_overlay_unavailable(tmp_path):
    import asyncio

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("云端不可达")

    from uwork_kernel.api.models import build_models_router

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
    assert body["models"] == []


def _mount(router):
    from fastapi import FastAPI

    app = FastAPI()
    app.include_router(router)
    return app


def test_app_mounts_models_router(tmp_path, monkeypatch):
    """app.py 挂接段（只追加）：/v1/models 在票据门后可达（真起内核先例）。"""
    from tests.support import official_probe as probe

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
            assert ok.json()["models"] == []
        with httpx.Client(base_url=base, trust_env=False, timeout=30) as c:
            denied = c.get("/v1/models")
            assert denied.status_code == 401, "票据门：无票据 401"
    finally:
        server.should_exit = True
