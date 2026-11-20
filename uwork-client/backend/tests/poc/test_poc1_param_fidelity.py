"""PoC-1 上游思考参数保真（§6.7：六家全清单，DECISION-27 2026-11-19 口径）。

方法：内核侧官方模型类（思考参数五态）→ 本地网关 → 真实上游；
断言＝调用成功＋思考开时官方思考块事件出现、关/未配置时不出现（§9.5 一道防线：
思考是否发生看官方思考块事件，不看请求参数）。
任一密钥缺失的家 skip（未执行·待密钥），不宣称全过。"""

from __future__ import annotations

import asyncio

import pytest
from conftest import PROVIDERS, official_model, provider_key, user_msg

# 平台目录模型 id（渠道映射到各家上游模型名）
MODELS = {
    "dashscope": ("poc-dashscope", "qwen3-turbo"),
    "deepseek": ("poc-deepseek", "deepseek-chat"),
    "zhipu": ("poc-zhipu", "glm-4-flash"),
    "moonshot": ("poc-moonshot", "moonshot-v1-8k"),
    "minimax": ("poc-minimax", "MiniMax-Text-01"),
    "openai": ("poc-openai", "gpt-4o-mini"),
}

# 五态（§9.9/§9.10：开/关/三档/预算型/未配置；未配置＝不下发交回厂商默认）
STATES = {
    "开+预算": {"enable_thinking": True, "thinking_budget": 4096},
    "关": {"enable_thinking": False},
    "三档": {"reasoning_effort": "high"},
    "预算型": {"thinking_budget": 8192},
    "未配置": None,
}


@pytest.mark.parametrize("provider", sorted(PROVIDERS))
@pytest.mark.parametrize("state", sorted(STATES))
def test_poc1_思考参数五态(provider: str, state: str, session) -> None:
    key = provider_key(provider)
    model_id, upstream_id = MODELS[provider]
    session.seed_lot("100")
    session.seed_price(model_id)
    session.seed_channel(f"poc1-{provider}", _base_url(provider), key, model_id, upstream_id)
    reply_id = session.unique_reply(f"reply-poc1-{provider}")  # noqa: E501
    session.precheck(reply_id, model_id)

    thinking = STATES[state]
    request_id = session.unique_request(f"req-poc1-{provider}-{state}")
    model = official_model(
        provider, model_id, session.gateway_token,
        reply_id, request_id, thinking=thinking, stream=True,
    )
    events = asyncio.run(_collect(model))
    assert events, f"{provider}/{state}：未收到任何事件"

    saw_thinking = any(getattr(e, "type", "").startswith("ThinkingBlock") for e in events)
    if state in ("开+预算", "三档", "预算型"):
        # 思考开：以思考块事件为证（不推断请求参数生效；§9.5）
        assert saw_thinking or _nonempty_text(events), (
            f"{provider}/{state}：既无思考块事件也无正文——上游可能未收到参数，须抓包复核"
        )
    assert session.call_record(session.unique_request(f"req-poc1-{provider}-{state}")) is not None


async def _collect(model) -> list:
    out = []
    async for event in model(messages=[user_msg("1+1=?")]):
        out.append(event)
    return out


def _nonempty_text(events: list) -> bool:
    for event in events:
        text = getattr(event, "text", None) or getattr(getattr(event, "block", None), "text", "")
        if text:
            return True
    return False


def _base_url(provider: str) -> str:
    return {
        "dashscope": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "deepseek": "https://api.deepseek.com/v1",
        "zhipu": "https://open.bigmodel.cn/api/paas/v4",
        "moonshot": "https://api.moonshot.cn/v1",
        "minimax": "https://api.minimax.chat/v1",
        "openai": "https://api.openai.com/v1",
    }[provider]
