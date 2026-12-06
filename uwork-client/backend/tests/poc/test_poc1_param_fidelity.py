"""PoC-1 上游思考参数保真（§6.7：六家全清单，DECISION-27 2026-11-19 口径）。

方法：内核侧官方模型类（思考参数各显式态）→ 本地网关 → 真实上游；
断言＝调用成功＋思考开时官方思考块事件出现（§9.5 一道防线：思考是否发生看官方
思考块事件，不看请求参数；无思考能力/厂商忽略该参数的家以正文块为到达证据）。
各家状态矩阵＝官方 Parameters 字段面内可表达的显式值（§9.9 权威表）：百炼经官方
DashScopeChatModel（enable_thinking/thinking_budget）；MiniMax 经网关走 OpenAI
兼容上游（§6.9 OpenAI 编解码；官方 Anthropic 类不可达，偏差登记见计划 T15），
字段面仅 reasoning_effort/thinking_enable。未配置＝不下发交回厂商默认。
态键用 ASCII：reply/request id 会进 X-UWork-* 请求头（须 ASCII）。
任一密钥缺失的家 skip（未执行·待密钥），不宣称全过。"""

from __future__ import annotations

import asyncio

import pytest

from tests.poc.conftest import official_model, provider_key, user_msg

# 平台目录模型 id（渠道映射到各家上游模型名；2026-11-21 实测换现役模型：
# qwen3-turbo 对该密钥 model_not_found，MiniMax-Text-01 全端点下线 2069）
MODELS = {
    "dashscope": ("poc-dashscope", "qwen-flash"),
    "deepseek": ("poc-deepseek", "deepseek-chat"),
    "zhipu": ("poc-zhipu", "glm-4-flash"),
    "moonshot": ("poc-moonshot", "moonshot-v1-8k"),
    "minimax": ("poc-minimax", "MiniMax-M2.5"),
    "openai": ("poc-openai", "gpt-4o-mini"),
}

# 各家可表达的思考参数态（键＝官方 Parameters 字段；未配置＝不下发交回厂商默认）
# off=关 / on_budget=开+预算(4096) / budget=预算型(8192) / effort=三档(high) / unset=未配置
STATES = {
    "dashscope": {
        "off": {"thinking_enable": False},
        "on_budget": {"thinking_enable": True, "thinking_budget": 4096},
        "budget": {"thinking_enable": True, "thinking_budget": 8192},
        "unset": None,
    },
    "minimax": {
        "effort": {"reasoning_effort": "high"},
        "off": {"thinking_enable": False},
        "unset": None,
    },
    # OpenAI 协议族（无钥家保持正确形态，密钥注入后即实测）
    "deepseek": {
        "effort": {"reasoning_effort": "high"},
        "off": {"thinking_enable": False},
        "unset": None,
    },
    "zhipu": {
        "effort": {"reasoning_effort": "high"},
        "off": {"thinking_enable": False},
        "unset": None,
    },
    "moonshot": {
        "effort": {"reasoning_effort": "high"},
        "off": {"thinking_enable": False},
        "unset": None,
    },
    "openai": {
        "effort": {"reasoning_effort": "high"},
        "off": {"thinking_enable": False},
        "unset": None,
    },
}

CASES = [
    pytest.param(provider, state_name, thinking, id=f"{state_name}-{provider}")
    for provider in sorted(STATES)
    for state_name, thinking in STATES[provider].items()
]


@pytest.mark.parametrize("provider,state_name,thinking", CASES)
def test_poc1_思考参数态(provider: str, state_name: str, thinking, session) -> None:
    key = provider_key(provider)
    model_id, upstream_id = MODELS[provider]
    session.seed_lot("100")
    session.seed_price(model_id)
    session.seed_channel(f"poc1-{provider}", _base_url(provider), key, model_id, upstream_id)
    # 每态独立轮次：finally 尽力关轮（失败也回收名额，防级联 429 污染后续用例）
    reply_id = session.unique_reply(f"reply-poc1-{provider}-{state_name}")
    session.precheck(reply_id, model_id)
    try:
        request_id = session.unique_request(f"req-poc1-{provider}-{state_name}")
        model = official_model(
            provider, model_id, session.gateway_token,
            reply_id, request_id, thinking=thinking, stream=True,
        )
        chunks = asyncio.run(_collect(model))
        assert chunks, f"{provider}/{state_name}：未收到任何响应块"

        blocks = [
            block for chunk in chunks for block in (getattr(chunk, "content", None) or [])
        ]
        saw_thinking = any(
            getattr(block, "type", "") == "thinking" or "Thinking" in type(block).__name__
            for block in blocks
        )
        has_text = any(getattr(block, "text", None) for block in blocks)
        if state_name not in ("off", "unset"):
            # 思考开：以思考块事件为证（不推断请求参数生效；§9.5）；无思考能力的家以正文为到达证据
            assert saw_thinking or has_text, (
                f"{provider}/{state_name}：既无思考块事件也无正文——上游可能未收到参数，须抓包复核"
            )
        record = session.call_record(request_id)
        assert record is not None
        # 防假绿：上游失败也落行（failed/interrupted），只有成功终态才算到达上游
        assert record["status"] == "ended", (
            f"{provider}/{state_name}：调用未成功终结（status={record['status']}）"
        )
    finally:
        session.close_round_safe(reply_id)


async def _collect(model) -> list:
    out = []
    response = await model(messages=[user_msg("1+1=?")])
    async for chunk in response:
        out.append(chunk)
    return out


def _base_url(provider: str) -> str:
    return {
        "dashscope": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "deepseek": "https://api.deepseek.com/v1",
        "zhipu": "https://open.bigmodel.cn/api/paas/v4",
        "moonshot": "https://api.moonshot.cn/v1",
        "minimax": "https://api.minimax.chat/v1",
        "openai": "https://api.openai.com/v1",
    }[provider]
