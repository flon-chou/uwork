"""合规发送通道辅助（§9.9）：Literal 取值面与公开 ``extra_body`` 顶层携带 max 档。"""

from __future__ import annotations

from typing import Any, Literal, get_args, get_origin

from pydantic import BaseModel

PLATFORM_LEVELS = ("low", "medium", "high", "xhigh", "max")
LEVELS = ("off", *PLATFORM_LEVELS)


def degrade_level(table: dict[str, dict[str, Any]]) -> str | None:
    """已保存/缺失的强度不在支持档位内时的降级档：高→比高强的最近一档→最强一档。"""
    levels = [level for level in PLATFORM_LEVELS if level in table]
    if not levels:
        return None
    for preferred in ("high", "xhigh", "max", "medium", "low"):
        if preferred in levels:
            return preferred
    return levels[-1]


def literal_values(field: Any) -> set[str]:
    """取参数类字段 Literal 的取值集合；非 Literal 字段返回空集（不设限）。"""
    values: set[str] = set()
    for arg in get_args(field.annotation):
        if get_origin(arg) is Literal:
            values.update(str(v) for v in get_args(arg) if isinstance(v, str))
    return values


def apply_extra_body(model: Any, updates: dict[str, Any]) -> None:
    """按本轮偏好维护 ``model.extra_body``（官方公开属性，OpenAI SDK 并入请求顶层）。

    仅 OpenAI 兼容参数类无法接受的档位（``max``）写入 ``reasoning_effort``；
    其他档位或关闭时移除该键，避免残留覆盖顶层值；模型无 ``extra_body`` 属性时不动。
    """
    if not hasattr(model, "extra_body") or "reasoning_effort" not in updates:
        return
    value = updates["reasoning_effort"]
    extra = dict(getattr(model, "extra_body", None) or {})
    extra.pop("reasoning_effort", None)
    fields = type(model.parameters).model_fields
    if isinstance(value, str) and value != "none":
        field = fields.get("reasoning_effort")
        allowed = literal_values(field) if field is not None else set()
        if field is None or (allowed and value not in allowed):
            extra["reasoning_effort"] = value
    model.extra_body = extra or None


def level_map_for_runtime(
    parameters_cls: type[BaseModel], supported_levels: list[str] | None
) -> dict[str, dict[str, Any]]:
    """按实际运行参数类构造档位映射：字段面只取参数类真实字段（§9.9）。

    仅当模型有可用支持档位时生成档位表（含 off 以承接思考关闭）；无档位信息
    或明确无档位时返回空表，界面不设档位控件。字段值保留档位名（max 由
    ``apply_extra_body`` 处理），不在映射阶段降级。
    """
    from uwork_kernel.model.preference import LEVEL_PARAM_DEFAULT

    if not supported_levels:
        return {}
    fields = set(parameters_cls.model_fields)

    def carry(level: str) -> dict[str, Any]:
        return {k: v for k, v in LEVEL_PARAM_DEFAULT[level].items() if k in fields}

    table: dict[str, dict[str, Any]] = {"off": carry("off")}
    for level in supported_levels:
        if level in PLATFORM_LEVELS:
            table[level] = carry(level)
    return table


def byok_level_map(supports_thinking: bool | None, protocol: str) -> dict[str, dict[str, Any]]:
    """BYOK 自定义模型档位表：按协议实际运行参数类（openai→OpenAIChatModel.Parameters，
    anthropic→AnthropicChatModel.Parameters）与平台五档构造；不支持思考时为空表。"""
    if supports_thinking is not True:
        return {}
    from agentscope.model import AnthropicChatModel, OpenAIChatModel

    cls = AnthropicChatModel.Parameters if protocol == "anthropic" else OpenAIChatModel.Parameters
    return level_map_for_runtime(cls, list(PLATFORM_LEVELS))
