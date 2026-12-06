"""平台默认窗口唯一计算规则（软件设计 §9.4；2026-11-29 裁定）。

云端与内核共用同一公式：default_window_tokens = min(200000, floor(context_size × 0.90))。
混合窗口地板（2026-11-29 源码复核裁定）：官方 trigger 有效域 (0, 0.9]，
0.30×size 地板只对中小模型保留「压缩机制占地」直觉；大窗口模型地板降至
出厂默认 200000，保证名义默认＝运行生效。本模块同时充当内核侧测试锚点；
运行时窗口→官方比例换算仍由 model_preference 承担。
"""

import math

DEFAULT_WINDOW_TOKENS = 200_000
MAX_TRIGGER_RATIO = 0.90
WINDOW_FLOOR_TOKENS = 8192
DESIGN_TRIGGER_MIN = 0.30


def default_window_tokens(context_size: int | None) -> int | None:
    """context_size 未知或非正数时返回 None，不伪造默认值。"""
    if context_size is None or context_size <= 0:
        return None
    return min(DEFAULT_WINDOW_TOKENS, math.floor(context_size * MAX_TRIGGER_RATIO))


def window_floor_tokens(context_size: int) -> int:
    """混合地板：max(8192, min(0.30×size, 200000))（§9.4；2026-11-29 裁定）。"""
    if context_size <= 0:
        return WINDOW_FLOOR_TOKENS
    return max(
        WINDOW_FLOOR_TOKENS,
        min(math.ceil(DESIGN_TRIGGER_MIN * context_size), DEFAULT_WINDOW_TOKENS),
    )
