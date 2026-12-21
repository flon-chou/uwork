"""能力与窗口来自云端上游同步快照，官方卡仅提供既有思考档位映射。"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from agentscope.model import (
    AnthropicChatModel,
    DashScopeChatModel,
    DeepSeekChatModel,
    GeminiChatModel,
    MiniMaxChatModel,
    ModelCard,
    MoonshotChatModel,
    OpenAIChatModel,
    VolcengineChatModel,
    XAIChatModel,
)

from uwork_kernel.model.display import display_name_of
from uwork_kernel.model.preference import LEVEL_PARAM_DEFAULT, window_bounds
from uwork_kernel.model.window import default_window_tokens as compute_default_window_tokens

# 官方公开模型类全集（能力卡唯一来源；Ollama 为本地端点不入平台目录）
OFFICIAL_MODEL_CLASSES = (
    AnthropicChatModel,
    DashScopeChatModel,
    DeepSeekChatModel,
    GeminiChatModel,
    MiniMaxChatModel,
    MoonshotChatModel,
    OpenAIChatModel,
    VolcengineChatModel,
    XAIChatModel,
)

THINKING_OUTPUT_TYPE = "application/x-thinking"

# 预算档换算文案（§9.9 百炼行：low/high/max → 4K/8K/16K/32K；映射是数据）
BUDGET_LEVEL_LABELS = {
    "off": "关",
    "low": "低 · 4K",
    "medium": "中 · 8K",
    "high": "高 · 16K",
    "max": "最高 · 32K",
}

# 不可用三原因（§9.7）：下线来自官方卡；商业两原因在云端 DTO 现状下合并展示
REASON_SUNSET = "模型下线"
REASON_COMMERCIAL = "套餐不含或组织未授权"
REASON_NOT_DEPLOYED = "未配置模型渠道"


@dataclass(frozen=True)
class MergedModelView:
    """偏好页表格行的合并视图（官方能力基线＋云端商业覆盖）。"""

    model_id: str
    model_class: str
    label: str
    status: str
    context_size: int | None
    output_size: int | None
    supports_thinking: bool | None
    thinking_forced: bool
    budget_only: bool
    is_available: bool
    unavailable_reason: str | None
    display_group: str | None
    sort_order: int
    default_level: str
    default_window_tokens: int | None
    level_map: dict[str, Any]
    price: dict[str, Any] | None
    slider_bounds: tuple[int, int] | None = None
    level_labels: dict[str, str] = field(default_factory=dict)
    has_official_card: bool = True
    provider: str | None = None
    icon_url: str | None = None


def official_cards() -> list[ModelCard]:
    """官方能力卡全集（按 name 去重：跨类同名保留先出现类，目录 model_id 唯一）。"""
    seen: dict[str, ModelCard] = {}
    for cls in OFFICIAL_MODEL_CLASSES:
        for card in cls.list_models():
            seen.setdefault(card.name, card)
    return list(seen.values())


def _card_thinking_forced(card: ModelCard) -> bool:
    override = card.parameters_overrides.get("thinking_enable")
    return isinstance(override, dict) and bool(override.get("hidden"))


def _card_budget_only(card: ModelCard) -> bool:
    props = card.parameter_schema.get("properties", {})
    return "thinking_budget" in props and "reasoning_effort" not in props


def _card_supports_thinking(card: ModelCard) -> bool:
    props = card.parameter_schema.get("properties", {})
    return THINKING_OUTPUT_TYPE in card.output_types or any(
        name in props
        for name in ("reasoning_effort", "thinking_enable", "thinking_budget", "thinking")
    )


def _enum_values(schema: dict[str, Any]) -> set[str]:
    values = set(schema.get("enum") or [])
    for branch in schema.get("anyOf") or []:
        if isinstance(branch, dict):
            values.update(_enum_values(branch))
    return values


def level_map_for_card(card: ModelCard) -> dict[str, dict[str, Any]]:
    props = card.parameter_schema.get("properties", {})
    supports_thinking = _card_supports_thinking(card)
    table: dict[str, dict[str, Any]] = {}
    for level, defaults in LEVEL_PARAM_DEFAULT.items():
        if level != "off" and not supports_thinking:
            continue
        params = {key: value for key, value in defaults.items() if key in props}
        effort_schema = props.get("reasoning_effort")
        if "reasoning_effort" in params and effort_schema:
            allowed = _enum_values(effort_schema)
            desired = params["reasoning_effort"]
            if desired not in allowed:
                if desired in {"low", "medium"} and "high" in allowed:
                    desired = "high"
                elif desired == "xhigh" and "max" in allowed:
                    desired = "max"
            if desired in allowed:
                params["reasoning_effort"] = desired
            else:
                params.pop("reasoning_effort", None)
        budget_schema = props.get("thinking_budget")
        if "thinking_budget" in params and budget_schema:
            maximum = budget_schema.get("maximum")
            if isinstance(maximum, int):
                params["thinking_budget"] = min(params["thinking_budget"], maximum)
        if params or (level == "off" and not supports_thinking):
            table[level] = params
    if _card_thinking_forced(card):
        table.pop("off", None)
    return table


def effective_default_level(card: ModelCard, requested: str | None) -> str:
    table = level_map_for_card(card)
    if requested in table:
        return requested
    effort_schema = card.parameter_schema.get("properties", {}).get("reasoning_effort", {})
    official_default = effort_schema.get("default")
    if isinstance(official_default, str):
        for level, params in table.items():
            if params.get("reasoning_effort") == official_default:
                return level
    for preferred in ("medium", "high", "low", "max"):
        if preferred in table:
            return preferred
    return "off"


def merged_models(
    overlay_rows: list[dict[str, Any]] | None,
    cards: list[ModelCard] | None = None,
) -> list[MergedModelView]:
    """能力与窗口只消费云端快照；官方卡仅保留现有档位映射。"""
    if not overlay_rows:
        return []
    level_cards = {card.name: card for card in (cards if cards is not None else official_cards())}
    views: list[MergedModelView] = []
    for overlay in overlay_rows:
        model_id = overlay.get("model_id")
        if not isinstance(model_id, str):
            continue
        capabilities = overlay.get("capabilities")
        supports_thinking = None if capabilities is None else "thinking" in capabilities
        context = overlay.get("context_window")
        output = overlay.get("max_output_tokens")
        card = level_cards.get(model_id)
        budget_only = bool(supports_thinking and card and _card_budget_only(card))
        is_available = bool(overlay.get("is_available", True))
        views.append(MergedModelView(
            model_id=model_id,
            model_class=card.model_class if card else "",
            label=str(overlay.get("label") or display_name_of(model_id)),
            status="active",
            context_size=context,
            output_size=output,
            supports_thinking=supports_thinking,
            thinking_forced=bool(supports_thinking and card and _card_thinking_forced(card)),
            budget_only=budget_only,
            is_available=is_available,
            unavailable_reason=None if is_available else REASON_COMMERCIAL,
            display_group=overlay.get("display_group"),
            sort_order=int(overlay.get("sort_order", 0)),
            default_level=effective_default_level(card, overlay.get("default_level"))
                if card else str(overlay.get("default_level", "medium")),
            default_window_tokens=compute_default_window_tokens(context),
            level_map=level_map_for_card(card) if card else {},
            price=overlay.get("price"),
            slider_bounds=window_bounds(context) if context else None,
            level_labels=dict(BUDGET_LEVEL_LABELS) if budget_only else {},
            has_official_card=card is not None,
            provider=overlay.get("provider"),
            icon_url=overlay.get("icon_url"),
        ))
    views.sort(key=lambda v: (v.display_group or "", v.sort_order, v.model_id))
    return views
