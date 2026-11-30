"""能力注册表：官方能力卡基线＋云端覆盖合并（T-c03；US-CLI-22/23/24/26；§9.2/§9.7/§9.9）。

- 官方 ``ModelCard``（各官方模型类 ``list_models()``）为能力、窗口与思考映射唯一真源；
  云端 ``GET /api/v1/models`` 只提供部署与商业覆盖。
- 合并规则（§9.2）：冲突时**能力以官方卡为准，商业以云端为准**——官方
  ``status=sunset`` 无论覆盖层如何一律不可用（原因「模型下线」）；覆盖层
  ``is_available=false`` 为商业原因（套餐不含或组织未授权——云端 DTO 现状
  只有布尔，细化待云端泳道）。
- 三态能力（US-CLI-26）：不支持思考（output_types 无 ``application/x-thinking``）
  →开关置灰；强制思考（参数覆盖 ``thinking_enable.hidden``，如 Kimi 旗舰恒开）
  →开关锁定显示锁图标；仅预算档（有 ``thinking_budget`` 无 ``reasoning_effort``）
  →强度下拉显示「高 · 16K」预算文案（§9.9 映射驱动）。
- 本地端点 ``GET /v1/models``（§8.13 登记）：渲染层偏好页消费；Authorization
  由调用方透传（内核不持有 Bearer），云端不可达时降级为仅官方卡＋显式标注
  ``overlay_available=false``（不静默假装已同步）。
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import httpx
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
from fastapi import APIRouter, Request

from uwork_kernel.custom_models import custom_model_views
from uwork_kernel.model_display import display_name_of
from uwork_kernel.model_preference import LEVEL_PARAM_DEFAULT, window_bounds
from uwork_kernel.model_window import default_window_tokens as compute_default_window_tokens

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
    supports_thinking: bool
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
    """合并官方卡与云端覆盖层（§9.2 规则；overlay_rows=None 表示云端不可达）。

    冲突裁定：能力字段（supports_thinking/context_size/三态）只取官方卡；
    商业字段（is_available/默认档/展示/风险位/价格）只取覆盖层。覆盖层独有
    （无官方卡）的目录模型照发——能力字段置未知态，窗口滑杆不可用。云端可达
    而无覆盖行＝平台未部署，不可用。
    """
    cards = cards if cards is not None else official_cards()
    overlay_by_id = {row.get("model_id"): row for row in (overlay_rows or [])}
    views: list[MergedModelView] = []
    matched: set[str] = set()
    for card in cards:
        overlay = overlay_by_id.get(card.name)
        if overlay is not None:
            matched.add(card.name)
        supports_thinking = _card_supports_thinking(card)
        forced = supports_thinking and _card_thinking_forced(card)
        budget_only = supports_thinking and _card_budget_only(card)
        sunset = card.status == "sunset"
        commercial_blocked = overlay is not None and not overlay.get(
            "is_available", True
        )
        not_in_catalog = overlay_rows is not None and overlay is None
        is_available = not sunset and not commercial_blocked and not not_in_catalog
        reason = None
        if sunset:
            reason = REASON_SUNSET
        elif commercial_blocked:
            reason = REASON_COMMERCIAL
        elif not_in_catalog:
            reason = REASON_NOT_DEPLOYED
        views.append(
            MergedModelView(
                model_id=card.name,
                model_class=card.model_class,
                label=str((overlay or {}).get("label") or display_name_of(card.name)),
                status=card.status,
                context_size=card.context_size,
                output_size=card.output_size,
                supports_thinking=supports_thinking,
                thinking_forced=forced,
                budget_only=budget_only,
                is_available=is_available,
                unavailable_reason=reason,
                display_group=(overlay or {}).get("display_group"),
                sort_order=int((overlay or {}).get("sort_order", 0)),
                default_level=effective_default_level(
                    card, (overlay or {}).get("default_level")
                ),
                default_window_tokens=compute_default_window_tokens(card.context_size),
                level_map=level_map_for_card(card),
                price=(overlay or {}).get("price"),
                slider_bounds=(
                    window_bounds(card.context_size) if card.context_size else None
                ),
                level_labels=dict(BUDGET_LEVEL_LABELS) if budget_only else {},
                provider=(overlay or {}).get("provider"),
                icon_url=(overlay or {}).get("icon_url"),
            )
        )
    for model_id, overlay in overlay_by_id.items():
        if model_id in matched or model_id is None:
            continue
        views.append(
            MergedModelView(
                model_id=model_id,
                model_class="",
                label=str(overlay.get("label") or display_name_of(model_id)),
                status="active",
                context_size=None,
                output_size=None,
                supports_thinking=False,
                thinking_forced=False,
                budget_only=False,
                is_available=bool(overlay.get("is_available", True)),
                unavailable_reason=(
                    None
                    if overlay.get("is_available", True)
                    else REASON_COMMERCIAL
                ),
                display_group=overlay.get("display_group"),
                sort_order=int(overlay.get("sort_order", 0)),
                default_level=str(overlay.get("default_level", "medium")),
                default_window_tokens=None,
                level_map={},
                price=overlay.get("price"),
                slider_bounds=None,
                level_labels={},
                has_official_card=False,
                provider=overlay.get("provider"),
                icon_url=overlay.get("icon_url"),
            )
        )
    views.sort(key=lambda v: (v.display_group or "", v.sort_order, v.model_id))
    return views


def build_models_router(
    server_url: str,
    transport: httpx.AsyncBaseTransport | None = None,
    on_overlay_refreshed: Callable[[list[dict[str, Any]] | None], None] | None = None,
) -> APIRouter:
    """``GET /v1/models``：Authorization 透传取云端覆盖层，官方卡就地合并。"""

    router = APIRouter()
    client = httpx.AsyncClient(
        base_url=server_url, trust_env=False, transport=transport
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
        "budget_only": view.budget_only,
        "is_available": view.is_available,
        "unavailable_reason": view.unavailable_reason,
        "display_group": view.display_group,
        "sort_order": view.sort_order,
        "default_level": view.default_level,
        "default_window_tokens": view.default_window_tokens,
        "level_map": view.level_map,
        "price": view.price,
        "slider_bounds": list(view.slider_bounds) if view.slider_bounds else None,
        "level_labels": view.level_labels,
        "has_official_card": view.has_official_card,
        "provider": view.provider,
        "icon_url": view.icon_url,
        "source": "platform",
    }


