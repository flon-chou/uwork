"""偏好中间件与窗口钳位（T-c02；US-CLI-25/27；§9.3/§9.4）。

- ``PreferenceMiddleware.on_reply``：本轮偏好经 ``merge_parameters`` 写回
  ``agent.model.parameters``（类型保持官方参数类），窗口按 §9.4 公式换算并
  钳位到 ``agent.context_config``（``compression_fallback_to_truncation=False``
  ——压缩失败宁可报错不静默截断）；在 ``next_handler()`` 之前改写即生效
  （官方每轮重建 Agent，§9.3 依据）。
- ``clamp_window``：trigger=clamp(window/size, 混合地板比例, 0.90)、
  reserve=min(0.10, trigger/2)、buffer=min(0.20, trigger-0.05)；混合地板比例
  =min(0.30, 200000/size)（2026-11-29 裁定：官方有效域 (0, 0.9]，大窗口模型
  地板降至出厂默认，保证名义默认＝运行生效）。钳位后必过官方构造校验。
- §9.9 平台五档→厂商字段默认映射是数据（``LEVEL_PARAM_DEFAULT``），
  T-c03 能力注册表以云端 ``level_map`` 覆盖（``level_map`` 参数注入）。

偏好缓存与 §3.11.1 写入契约面（``PreferenceStore``/``PendingWrite``）拆至
``uwork_kernel.platform.preference_store``（单文件上限拆分，随泳道 c）；本模块重导出
保持既有公共面不变。
"""

from __future__ import annotations

from collections.abc import AsyncGenerator, Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from agentscope.agent import ContextConfig
from agentscope.event import CustomEvent
from agentscope.middleware import MiddlewareBase
from pydantic import BaseModel

from uwork_kernel.model.level_params import LEVELS as LEVELS
from uwork_kernel.model.level_params import PLATFORM_LEVELS as PLATFORM_LEVELS
from uwork_kernel.model.level_params import apply_extra_body as apply_extra_body
from uwork_kernel.model.level_params import degrade_level, literal_values
from uwork_kernel.model.level_params import level_map_for_runtime as level_map_for_runtime
from uwork_kernel.model.window import (
    DEFAULT_WINDOW_TOKENS as DEFAULT_WINDOW_TOKENS,
)
from uwork_kernel.model.window import (
    WINDOW_FLOOR_TOKENS as WINDOW_FLOOR_TOKENS,
)
from uwork_kernel.model.window import (
    window_floor_tokens as window_floor_tokens,
)
from uwork_kernel.platform.preference_store import (
    PREFERENCE_TTL_SECONDS as PREFERENCE_TTL_SECONDS,
)
from uwork_kernel.platform.preference_store import (
    PendingWrite as PendingWrite,
)
from uwork_kernel.platform.preference_store import (
    PreferenceStore as PreferenceStore,
)
from uwork_kernel.platform.preference_store import (
    RoundPreference as RoundPreference,
)

__all__ = [
    "CONTEXT_COMPRESSION_FAILED",
    "CLEAR",
    "LEVELS",
    "PLATFORM_LEVELS",
    "LEVEL_PARAM_DEFAULT",
    "level_map_for_runtime",
    "PREFERENCE_TTL_SECONDS",
    "PendingWrite",
    "PreferenceStore",
    "WindowClamp",
    "RoundPreference",
    "clamp_window",
    "window_bounds",
    "window_floor_tokens",
    "clamp_window_preference",
    "translate_preference",
    "merge_parameters",
    "PreferenceMiddleware",
    "ContextCompressionError",
    "build_preference_middleware_factory",
]

# 错误码登记（§9.4 三条硬规则「不可行则拒绝」；界面提示「请新建会话或调大窗口」）
CONTEXT_COMPRESSION_FAILED = "CONTEXT_COMPRESSION_FAILED"

# §9.4 钳位公式常数（2026-11-29 混合地板裁定：单一真源在 model_window）
TRIGGER_MAX = 0.90


class _Clear:
    """清除该参数字段（如 Anthropic 关思考必须清 ``thinking_mode``，§9.1）。"""

    def __repr__(self) -> str:  # pragma: no cover - 调试展示
        return "<CLEAR>"


CLEAR = _Clear()


# ---------------------------------------------------------------------------
# 窗口换算与钳位（§9.4）
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class WindowClamp:
    """钳位后的 ContextConfig 三比值（构造不变式由公式保证）。"""

    trigger_ratio: float
    reserve_ratio: float
    context_buffer_ratio: float


def clamp_window(window_tokens: int, context_size: int) -> WindowClamp:
    """按 §9.4 公式钳位；官方校验要求 reserve < trigger 且 buffer < trigger。

    混合地板（2026-11-29 裁定）：trigger 下限 = min(0.30, 200000/size)，
    与滑杆下限 window_floor_tokens(context_size)/context_size 同源。
    """
    if context_size <= 0:
        raise ValueError("模型上下文上限必须为正（ModelCard.context_size）")
    if window_tokens < 0:
        raise ValueError("有效窗口不能为负")
    trigger_min = min(0.30, DEFAULT_WINDOW_TOKENS / context_size)
    trigger = min(TRIGGER_MAX, max(trigger_min, window_tokens / context_size))
    return WindowClamp(
        trigger_ratio=trigger,
        reserve_ratio=min(0.10, trigger / 2),
        context_buffer_ratio=min(0.20, trigger - 0.05),
    )


def window_bounds(context_size: int) -> tuple[int, int]:
    """界面滑杆区间 ``[混合地板, 0.90×size]``（§9.2/§9.4；2026-11-29 裁定）。"""
    return window_floor_tokens(context_size), int(TRIGGER_MAX * context_size)


def clamp_window_preference(
    window_tokens: int, context_size: int
) -> tuple[int, str | None]:
    """保存端钳位（§9.4 双钳位之一）：低于下限抬到下限并返回提示。

    示例（2026-11-29 混合地板后）：1M 模型出厂默认 200K → 恰在下限，
    原值通过；150K → 抬到 200K 并提示；950K → 压到上限 900K 并提示。
    """
    lower, upper = window_bounds(context_size)
    if window_tokens < lower:
        return lower, (
            f"窗口低于下限：系统至少保留输出与压缩缓冲，已抬到 {lower} tokens"
        )
    if window_tokens > upper:
        return upper, f"窗口高于上限：保留 10% 给输出，已降到 {upper} tokens"
    return window_tokens, None


# ---------------------------------------------------------------------------
# 五档 → 官方参数字段（§9.9 默认映射，数据非分支）
# ---------------------------------------------------------------------------

LEVEL_PARAM_DEFAULT: dict[str, dict[str, Any]] = {
    "off": {
        "reasoning_effort": "none",
        "thinking_enable": False,
        "thinking_mode": CLEAR,  # Anthropic：mode 优先于开关，必须清空
    },
    "low": {
        "reasoning_effort": "low",
        "thinking_enable": True,
        "thinking_budget": 4096,
        "thinking_mode": "adaptive",
    },
    "medium": {
        "reasoning_effort": "medium",
        "thinking_enable": True,
        "thinking_budget": 8192,
        "thinking_mode": "adaptive",
    },
    "high": {
        "reasoning_effort": "high",
        "thinking_enable": True,
        "thinking_budget": 16384,
        "thinking_mode": "adaptive",
    },
    "xhigh": {
        "reasoning_effort": "xhigh",
        "thinking_enable": True,
        "thinking_mode": "adaptive",
    },
    "max": {
        # 五档即档位名；OpenAI 兼容参数类的 Literal 不含 max，经公开 extra_body 顶层携带
        "reasoning_effort": "max",
        "thinking_enable": True,
        "thinking_mode": "adaptive",
    },
}


def translate_preference(
    pref: RoundPreference,
    level_map: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """把四控件偏好翻译成官方参数字段更新集（§9.9；level_map 为支持档位表，None/空＝无档位信息）。

    仅产出候选字段；不在目标参数类上的字段由 ``merge_parameters`` 丢弃。
    已保存但不在支持档位内的强度降级到可用档位（不抛错、不发不支持档位）；
    无档位信息时只拨思考开关；「开关开＋强度空」同样降级或只拨开关，不抛错。
    """
    updates: dict[str, Any] = {}
    table = level_map or {}
    degraded = degrade_level(table)
    if pref.thinking is False or pref.level == "off":
        # 思考关闭由开关承担：off 是通用语义，不依赖模型是否设有档位
        updates.update(LEVEL_PARAM_DEFAULT["off"])
    elif pref.level is not None:
        if pref.level in table:
            updates.update(table[pref.level])
        elif degraded is not None:
            updates.update(table[degraded])
        else:
            updates["thinking_enable"] = True
    elif pref.thinking is True:
        if degraded is not None:
            updates.update(table[degraded])
        else:
            updates["thinking_enable"] = True
    if pref.display is not None:
        # §9.6：Anthropic 新模型开显示必须显式设摘要档，关显示=省略
        updates["thinking_display"] = "summarized" if pref.display else "omitted"
    return updates


def merge_parameters(parameters: BaseModel, updates: dict[str, Any]) -> BaseModel:
    """merge(当前参数, 本轮偏好)——类型保持官方参数类（§9.3）。

    参数类没有的字段丢弃（能力差异由卡隐藏控件，不靠请求携带，§9.5）；
    ``CLEAR`` 表示从当前值中移除该字段（回到未配置＝不下发，2.0.12 语义）。
    ``reasoning_effort`` 超出字段 Literal（如 OpenAI 兼容参数类不含 ``max``）
    时不写入参数类，由 ``apply_extra_body`` 经官方公开 ``extra_body`` 顶层携带；
    走 ``reasoning_effort`` 后不再同时带 ``thinking_budget``（百炼 qwen3.8 互斥）。
    """
    fields = type(parameters).model_fields
    data: dict[str, Any] = parameters.model_dump()
    for key, value in updates.items():
        if key not in fields:
            continue
        if isinstance(value, _Clear):
            data.pop(key, None)
        elif key == "reasoning_effort" and isinstance(value, str):
            allowed = literal_values(fields[key])
            if allowed and value not in allowed:
                data.pop("reasoning_effort", None)
            else:
                data[key] = value
        else:
            data[key] = value
    if "reasoning_effort" in fields and isinstance(updates.get("reasoning_effort"), str):
        data.pop("thinking_budget", None)
    return type(parameters).model_validate(data)


# ---------------------------------------------------------------------------
# 偏好中间件（§9.3）
# ---------------------------------------------------------------------------


class PreferenceMiddleware(MiddlewareBase):
    """每轮应用偏好：参数合并＋窗口钳位＋压缩三规则的产品事件面。

    - 在途不中断、本轮参数字段不变：合并只发生在 ``on_reply`` 入口一次，
      ``next_handler`` 事件流期间不重读偏好（US-CLI-25 判据）。
    - 压缩可见：``on_compress_context`` 前后记消息条数，入流推
      ``context_compacted`` 产品事件（含「已压缩 N 条」计数）。
    - 压缩失败：``compression_fallback_to_truncation=False`` 时官方抛错，
      本中间件映射 ``CONTEXT_COMPRESSION_FAILED`` 产品事件后原样上抛
      （不静默截断，§9.4）。
    """

    def __init__(
        self,
        preference_of: Callable[[str, int], RoundPreference | None],
        level_map_of: Callable[[str], dict[str, dict[str, Any]] | None] | None = None,
    ) -> None:
        self._preference_of = preference_of
        self._level_map_of = level_map_of or (lambda _model_name: None)
        self._product_events: list[CustomEvent] = []

    async def on_reply(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[[], AsyncGenerator[Any, None]],
    ) -> AsyncGenerator[Any, None]:
        key = getattr(agent.model, "preference_key", "") or agent.model.model
        pref = self._preference_of(key, agent.model.context_size)
        if pref is not None:
            updates = translate_preference(pref, self._level_map_of(key))
            agent.model.parameters = merge_parameters(agent.model.parameters, updates)
            apply_extra_body(agent.model, updates)
            if pref.window_tokens is not None:
                clamp = clamp_window(pref.window_tokens, agent.model.context_size)
                agent.context_config = ContextConfig(
                    **{
                        **agent.context_config.model_dump(),
                        "trigger_ratio": clamp.trigger_ratio,
                        "reserve_ratio": clamp.reserve_ratio,
                        "context_buffer_ratio": clamp.context_buffer_ratio,
                        "compression_fallback_to_truncation": False,
                    }
                )
        # 平台硬规则（§9.4「调小不静默丢」）：压缩失败宁可报错——无论本轮
        # 是否有窗口偏好，截断回退一律关闭
        if agent.context_config.compression_fallback_to_truncation:
            agent.context_config = agent.context_config.model_copy(
                update={"compression_fallback_to_truncation": False}
            )
        try:
            async for event in next_handler():
                yield event
                while self._product_events:
                    yield self._product_events.pop(0)
        except Exception as exc:
            if _is_compression_failure(exc):
                self._product_events.append(
                    CustomEvent(
                        name="context_compaction_failed",
                        value={
                            "code": CONTEXT_COMPRESSION_FAILED,
                            "detail": "请新建会话或调大窗口（不静默截断）",
                        },
                    )
                )
            while self._product_events:
                yield self._product_events.pop(0)
            raise

    async def on_compress_context(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Awaitable[None]],
    ) -> None:
        before = len(agent.state.context)
        try:
            await next_handler()
        except Exception as exc:
            if _is_compression_failure(exc):
                # 官方 fallback=False 时压缩失败抛错：映射产品错误码后上抛
                raise ContextCompressionError(
                    f"{CONTEXT_COMPRESSION_FAILED}: {exc}"
                ) from exc
            raise
        removed = before - len(agent.state.context)
        if removed > 0:
            self._product_events.append(
                CustomEvent(
                    name="context_compacted",
                    value={
                        "removed_messages": removed,
                        "kept_messages": len(agent.state.context),
                        "detail": f"已压缩 {removed} 条历史",
                    },
                )
            )


class ContextCompressionError(RuntimeError):
    """压缩失败（不静默截断；错误码 CONTEXT_COMPRESSION_FAILED）。"""


def _is_compression_failure(exc: Exception) -> bool:
    text = str(exc).lower()
    return (
        isinstance(exc, ContextCompressionError)
        or "compress" in text
        or "truncat" in text
    )


def build_preference_middleware_factory(
    store: PreferenceStore,
    level_map_provider: Callable[[str], dict[str, dict[str, Any]] | None] | None = None,
) -> Callable[[str, str, str], Awaitable[list[MiddlewareBase]]]:
    """``extra_agent_middlewares`` 工厂（user_id/agent_id/session_id 三参形制）。

    与记忆中间件同点挂接（§8.7/§8.12 先例）；ReMe 记忆链注入实例不经
    ``agent.model``，不受本中间件影响（§9.9 末行：注入实例思考恒 False）。
    """

    async def factory(
        user_id: str, agent_id: str, session_id: str
    ) -> list[MiddlewareBase]:
        def preference_of(model_name: str, context_size: int) -> RoundPreference | None:
            return store.current_preference(model_name)

        def level_map_of(
            model_name: str,
        ) -> dict[str, dict[str, Any]] | None:
            return level_map_provider(model_name) if level_map_provider else None

        return [PreferenceMiddleware(preference_of, level_map_of)]

    return factory
