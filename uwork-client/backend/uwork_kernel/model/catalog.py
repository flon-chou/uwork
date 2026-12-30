"""能力、窗口与向量维度来自云端目录快照，官方卡仅提供既有思考档位映射。"""

from __future__ import annotations

from dataclasses import dataclass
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
from pydantic import SecretStr

from uwork_kernel.model.descriptor import (
    parse_billing_profile,
    parse_embedding_dimensions,
    parse_positive_ints,
    parse_purpose,
)
from uwork_kernel.model.display import display_name_of
from uwork_kernel.model.gateway import GatewayChatModel, GatewayCredential
from uwork_kernel.model.gateway_embedding import GatewayEmbeddingModel
from uwork_kernel.model.preference import PLATFORM_LEVELS, level_map_for_runtime, window_bounds
from uwork_kernel.model.window import default_window_tokens as compute_default_window_tokens
from uwork_kernel.platform.runtime_auth import GATEWAY_TOKEN_PLACEHOLDER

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

# 不可用原因（§9.7）：商业两原因（套餐不含/组织未授权）在云端 DTO 现状下合并展示
REASON_COMMERCIAL = "套餐不含或组织未授权"

# 云端模型目录读取路径（内核 overlay 读取路径同源：GET /api/v1/models）
MODEL_CATALOG_PATH = "/api/v1/models"

# 记忆装配降级审计原因分类（§8.19.1，唯一登记）
REASON_DEFAULTS_UNCONFIGURED = "defaults_unconfigured"
REASON_DEFAULTS_UNREACHABLE = "defaults_unreachable"


class ModelCatalogUnavailable(RuntimeError):
    """云端模型目录不可达或形状非法。"""


async def fetch_platform_catalog(
    client: httpx.AsyncClient, authorization: str | None
) -> list[dict[str, Any]]:
    """读取云端模型目录（GET /api/v1/models）；不可达/形状非法显式失败。"""
    if not authorization:
        raise ModelCatalogUnavailable("内核未持有登录态")
    try:
        response = await client.get(
            MODEL_CATALOG_PATH, headers={"Authorization": authorization}
        )
    except httpx.HTTPError as exc:
        raise ModelCatalogUnavailable("请求失败") from exc
    if response.status_code != 200:
        raise ModelCatalogUnavailable(f"HTTP {response.status_code}")
    try:
        body = response.json()
    except ValueError as exc:
        raise ModelCatalogUnavailable("响应非 JSON") from exc
    if not isinstance(body, list):
        raise ModelCatalogUnavailable("响应形状非法")
    return [row for row in body if isinstance(row, dict)]


def _gateway_base_url(server_url: str) -> str:
    return f"{server_url.rstrip('/')}/api/v1/model-gateway/v1"


def build_gateway_chat_model(
    server_url: str,
    model_id: str,
    *,
    reply_hint: str = "unattributed",
    stream: bool = True,
    context_size: int | None = None,
) -> GatewayChatModel:
    """记忆模型专用网关实例：恒 ``thinking_enable=False``（不跟随用户档位）。"""
    credential = GatewayCredential(
        api_key=SecretStr(GATEWAY_TOKEN_PLACEHOLDER),
        base_url=_gateway_base_url(server_url),
    )
    kwargs: dict[str, Any] = {
        "credential": credential,
        "model": model_id,
        "parameters": GatewayChatModel.Parameters(thinking_enable=False),
        "stream": stream,
    }
    if context_size is not None:
        kwargs["context_size"] = context_size
    model = GatewayChatModel(**kwargs)
    model.reply_hint = reply_hint
    return model


def build_gateway_rerank_model(
    server_url: str,
    model_id: str,
    *,
    reply_hint: str = "unattributed",
) -> Any:
    """平台重排模型网关实例：实现官方 RAGMiddleware.rerank_model 公开契约。"""
    from uwork_kernel.model.gateway import GatewayRerankModel

    credential = GatewayCredential(
        api_key=SecretStr(GATEWAY_TOKEN_PLACEHOLDER),
        base_url=_gateway_base_url(server_url),
    )
    model = GatewayRerankModel(credential=credential, model=model_id)
    model.reply_hint = reply_hint
    return model


def build_gateway_decision_model(
    server_url: str,
    model_id: str,
    *,
    reply_hint: str = "unattributed",
) -> Any:
    """平台决策模型网关实例：经统一决策出口调用，逐调用带轮归属头（§6.5.8）。"""
    from uwork_kernel.model.gateway_decision import GatewayDecisionClassifierModel

    credential = GatewayCredential(
        api_key=SecretStr(GATEWAY_TOKEN_PLACEHOLDER),
        base_url=_gateway_base_url(server_url),
    )
    model = GatewayDecisionClassifierModel(credential=credential, model=model_id)
    model.reply_hint = reply_hint
    return model


def build_gateway_embedding_model(
    server_url: str,
    model_id: str,
    *,
    dimensions: int,
    reply_hint: str = "unattributed",
) -> GatewayEmbeddingModel:
    """平台向量模型网关实例：经统一嵌入出口逐调用带轮归属头。"""
    credential = GatewayCredential(
        api_key=SecretStr(GATEWAY_TOKEN_PLACEHOLDER),
        base_url=_gateway_base_url(server_url),
    )
    model = GatewayEmbeddingModel(
        credential=credential, model=model_id, dimensions=dimensions
    )
    model.reply_hint = reply_hint
    return model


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
    is_available: bool
    unavailable_reason: str | None
    display_group: str | None
    sort_order: int
    default_level: str | None
    thinking_levels: list[str] | None
    default_window_tokens: int | None
    level_map: dict[str, Any]
    price: dict[str, Any] | None
    slider_bounds: tuple[int, int] | None = None
    has_official_card: bool = True
    provider: str | None = None
    icon_url: str | None = None
    capabilities: list[str] | None = None
    embedding_dimensions: int | None = None
    model_purpose: str = "unknown"
    billing_profile: str = "unknown"
    embedding_dimension_options: list[int] | None = None
    embedding_dimension_default: int | None = None


def _capabilities_of(raw: Any) -> list[str] | None:
    """云端下发能力标签原样透传；非字符串数组视为上游未提供（null）。"""
    if not isinstance(raw, list):
        return None
    return [item for item in raw if isinstance(item, str)]


def custom_model_capabilities(purpose: str | None) -> list[str]:
    """自定义模型行按本机用途映射能力标签（仅展示与筛选，不参与路由/计费）。"""
    if purpose == "embedding":
        return ["embedding"]
    if purpose == "decision":
        return []
    return ["text"]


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


def normalize_levels(raw: Any) -> list[str] | None:
    """服务端下发的支持档位规范化为平台五档升序子集；null/非数组＝未知。"""
    if not isinstance(raw, list):
        return None
    present = [level for level in raw if isinstance(level, str) and level in PLATFORM_LEVELS]
    return [level for level in PLATFORM_LEVELS if level in present]


def effective_default_level(levels: list[str] | None, requested: str | None) -> str | None:
    """默认档：业务默认档属于支持档位则用之；否则按回落规则（高→比高强的最近一档→最强）。

    无档位信息（levels 为 null/[]）时不设档位控件，保留覆盖层既有业务默认档（若有）。
    """
    if not isinstance(requested, str) or requested not in PLATFORM_LEVELS:
        requested = None
    if not levels:
        return requested
    if requested is not None and requested in levels:
        return requested
    if "high" in levels:
        return "high"
    if "xhigh" in levels:
        return "xhigh"
    if "max" in levels:
        return "max"
    return levels[-1]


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
        is_available = bool(overlay.get("is_available", True))
        levels = normalize_levels(overlay.get("thinking_levels"))
        # 平台模型经网关 OpenAI 兼容出口（GatewayChatModel → OpenAIChatModel.Parameters）：
        # 档位映射字段面取实际运行参数类，而非 DashScope 卡 schema
        level_map = (
            {}
            if supports_thinking is False
            else level_map_for_runtime(OpenAIChatModel.Parameters, levels)
        )
        views.append(MergedModelView(
            model_id=model_id,
            model_class=card.model_class if card else "",
            label=str(overlay.get("label") or display_name_of(model_id)),
            status="active",
            context_size=context,
            output_size=output,
            supports_thinking=supports_thinking,
            thinking_forced=bool(supports_thinking and card and _card_thinking_forced(card)),
            is_available=is_available,
            unavailable_reason=None if is_available else REASON_COMMERCIAL,
            display_group=overlay.get("display_group"),
            sort_order=int(overlay.get("sort_order", 0)),
            default_level=effective_default_level(levels, overlay.get("default_level"))
                if supports_thinking is not False else None,
            thinking_levels=levels,
            default_window_tokens=compute_default_window_tokens(context),
            level_map=level_map,
            price=overlay.get("price"),
            slider_bounds=window_bounds(context) if context else None,
            has_official_card=card is not None,
            provider=overlay.get("provider"),
            icon_url=overlay.get("icon_url"),
            capabilities=_capabilities_of(overlay.get("capabilities")),
            embedding_dimensions=parse_embedding_dimensions(
                overlay.get("embedding_dimensions")
            ),
            model_purpose=parse_purpose(overlay.get("model_purpose")),
            billing_profile=parse_billing_profile(overlay.get("billing_profile")),
            embedding_dimension_options=list(
                parse_positive_ints(overlay.get("embedding_dimension_options"))
            ),
            embedding_dimension_default=parse_embedding_dimensions(
                overlay.get("embedding_dimension_default")
            ),
        ))
    views.sort(key=lambda v: (v.display_group or "", v.sort_order, v.model_id))
    return views


class ModelLevelCatalog:
    """目录下发 thinking_levels 的内存索引（/v1/models 刷新时更新），供偏好中间件按模型解析档位表。

    平台模型经网关 OpenAI 兼容出口（GatewayChatModel → OpenAIChatModel.Parameters）；
    无档位信息或明确无档位返回空表（只拨思考开关）。BYOK 由装配方按自定义模型协议解析。
    """

    def __init__(self) -> None:
        self._levels: dict[str, list[str] | None] = {}
        self._ids: set[str] | None = None

    def remember(self, rows: list[dict[str, Any]] | None) -> None:
        self._levels.clear()
        self._ids = set()
        for row in rows or []:
            if isinstance(row, dict) and isinstance(row.get("model_id"), str):
                self._levels[row["model_id"]] = normalize_levels(row.get("thinking_levels"))
                self._ids.add(row["model_id"])

    def knows(self, model_id: str) -> bool | None:
        """目录快照是否包含该平台模型；快照尚未加载（None）时不判。"""
        if self._ids is None:
            return None
        return model_id in self._ids

    def platform_level_map_for(self, model_id: str) -> dict[str, dict[str, Any]]:
        levels = self._levels.get(model_id)
        if not levels:
            return {}
        return level_map_for_runtime(OpenAIChatModel.Parameters, levels)


def level_map_provider(
    level_catalog: ModelLevelCatalog, custom_row_of: Any
) -> Any:
    """偏好中间件的按模型档位表解析：平台取目录索引，BYOK 按自定义模型协议与思考能力。"""
    from uwork_kernel.model.custom_store import BYOK_MODEL_PREFIX
    from uwork_kernel.model.level_params import byok_level_map

    def resolve(model_name: str) -> dict[str, dict[str, Any]]:
        if model_name.startswith(BYOK_MODEL_PREFIX):
            row = custom_row_of(model_name.removeprefix(BYOK_MODEL_PREFIX))
            if row is None or not row.enabled:
                return {}
            return byok_level_map(row.supports_thinking, row.protocol)
        return level_catalog.platform_level_map_for(model_name)

    return resolve
