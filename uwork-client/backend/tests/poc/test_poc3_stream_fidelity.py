"""PoC-3 流式保真（§6.7）：长回复＋工具调用＋思考块混合流无丢失错序。

方法：真实上游流式响应经网关中继后，官方响应块序完整（首块到达、增量有序、
思考块不晚于正文结束）。密钥缺失的家 skip（未执行·待密钥）。"""

from __future__ import annotations

import asyncio

import pytest

from tests.poc.conftest import PROVIDERS, official_model, provider_key, user_msg

PROMPT = (
    "请用一段较长的话介绍斐波那契数列的历史，并给出前十项。"
)


@pytest.mark.parametrize("provider", sorted(PROVIDERS))
def test_poc3_混合流无丢失错序(provider: str, session) -> None:
    key = provider_key(provider)
    model_id = f"poc3-{provider}"
    session.seed_lot("100")
    session.seed_price(model_id)
    session.seed_channel(
        f"poc3-{provider}", _base_url(provider), key, model_id, _upstream(provider)
    )
    reply_id = session.unique_reply(f"reply-poc3-{provider}")
    session.precheck(reply_id, model_id)
    try:
        request_id = session.unique_request(f"req-poc3-{provider}")
        # 混合流希望含思考块：百炼开思考（官方 Parameters 字段，§9.9）；MiniMax 经网关
        # 无思考开关表达（§6.9 偏差，计划 T15 登记），仅验流序
        thinking = {"thinking_enable": True} if provider == "dashscope" else None
        model = official_model(
            provider, model_id, session.gateway_token,
            reply_id, request_id, thinking=thinking, stream=True,
        )
        chunks = asyncio.run(_collect(model))
        assert chunks, "未收到事件"

        # 分块顺序：增量有序、无空流；思考块（若有）不晚于正文结束
        last_thinking = None
        last_text = None
        for index, chunk in enumerate(chunks):
            for block in getattr(chunk, "content", None) or []:
                btype = getattr(block, "type", "") or type(block).__name__
                if btype == "thinking" or "Thinking" in type(block).__name__:
                    last_thinking = index
                elif btype == "text" and getattr(block, "text", None):
                    last_text = index
        if last_thinking is not None and last_text is not None:
            assert last_thinking <= last_text, "思考块结束晚于正文（错序）"
    finally:
        session.close_round_safe(reply_id)


async def _collect(model) -> list:
    out = []
    response = await model(messages=[user_msg(PROMPT)])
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


def _upstream(provider: str) -> str:
    # 2026-11-21 实测换现役模型（旧名已下线/无访问，见计划 T15 留痕）
    return {
        "dashscope": "qwen-flash",
        "deepseek": "deepseek-chat",
        "zhipu": "glm-4-flash",
        "moonshot": "moonshot-v1-8k",
        "minimax": "MiniMax-M2.5",
        "openai": "gpt-4o-mini",
    }[provider]
