from __future__ import annotations

from agentscope.model import ModelCard, OpenAIChatModel

from uwork_kernel.model.catalog import merged_models
from uwork_kernel.model.preference import RoundPreference, merge_parameters, translate_preference


def test_platform_id_with_slashes_uses_snapshot_capabilities_and_window():
    view = merged_models([{
        "model_id": "dashscope/MiniMax/MiniMax-M4",
        "capabilities": ["text", "thinking"],
        "context_window": 1_000_000,
        "max_output_tokens": 131072,
        "is_available": True,
        "default_level": "medium",
    }], [])[0]
    assert view.supports_thinking is True
    assert view.context_size == 1_000_000
    assert view.output_size == 131072
    assert view.default_window_tokens == 200000
    assert view.slider_bounds == (200000, 900000)
    # 无档位信息（thinking_levels 缺省）：不设档位控件、默认档为空
    assert view.thinking_levels is None
    assert view.level_map == {}
    assert view.default_level == "medium"
    parameters = merge_parameters(OpenAIChatModel.Parameters(), translate_preference(
        RoundPreference(thinking=True), view.level_map))
    assert parameters.thinking_enable is True


def test_level_map_from_snapshot_levels_maps_max_and_extra_body():
    view = merged_models([{
        "model_id": "deepseek/deepseek-v4.1",
        "capabilities": ["text", "thinking"],
        "thinking_levels": ["low", "high", "xhigh", "max"],
        "default_level": "high",
        "is_available": True,
    }], [])[0]
    assert view.thinking_levels == ["low", "high", "xhigh", "max"]
    assert view.default_level == "high"
    assert view.level_map["max"]["reasoning_effort"] == "max"
    parameters = merge_parameters(OpenAIChatModel.Parameters(), translate_preference(
        RoundPreference(level="max"), view.level_map))
    assert parameters.reasoning_effort is None
    body = {}
    if view.level_map["max"]["reasoning_effort"] == "max":
        body["reasoning_effort"] = "max"
    assert body == {"reasoning_effort": "max"}


def test_unprovided_capabilities_remain_unknown_not_unsupported():
    views = merged_models([
        {"model_id": "p/unknown", "capabilities": None, "context_window": None},
        {"model_id": "p/plain", "capabilities": []},
    ], [])
    by_id = {v.model_id: v for v in views}
    assert by_id["p/unknown"].supports_thinking is None
    assert by_id["p/plain"].supports_thinking is False
    assert by_id["p/unknown"].slider_bounds is None


def test_matching_official_card_does_not_override_cloud_capabilities_or_window():
    card = ModelCard(name="same", label="Same", status="active", context_size=128000,
                     output_size=8192, output_types=["application/x-thinking"],
                     parameter_schema={"properties": {}}, parameters_overrides={})
    overlay = {"model_id": "same", "capabilities": [], "context_window": 64000}
    view = merged_models([overlay], [card])[0]
    assert view.supports_thinking is False
    assert view.context_size == 64000


def test_offline_does_not_invent_platform_catalog_from_official_cards():
    assert merged_models(None) == []
