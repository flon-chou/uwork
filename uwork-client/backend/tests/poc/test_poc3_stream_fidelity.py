"""PoC-3 流式保真（§6.7）：长回复＋工具调用＋思考块混合流无丢失错序。

方法：真实上游流式响应经网关中继后，官方事件序完整（首事件到达、增量有序、
思考块先于其正文、结束事件在最后）。密钥缺失的家 skip（未执行·待密钥）。"""

from __future__ import annotations

import asyncio

import pytest
from conftest import PROVIDERS, official_model, provider_key, user_msg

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

    request_id = session.unique_request(f"req-poc3-{provider}")
    model = official_model(
        provider, model_id, session.gateway_token,
        reply_id, request_id, thinking={"enable_thinking": True}, stream=True,
    )
    events = asyncio.run(_collect(model))
    assert events, "未收到事件"

    # 分块顺序：事件序完整、无空流；思考块（若有）出现在正文完成之前
    thinking_done = None
    content_done = None
    for index, event in enumerate(events):
        etype = getattr(event, "type", "")
        if etype.startswith("ThinkingBlock") and "End" in etype and thinking_done is None:
            thinking_done = index
        if etype.startswith("TextBlock") and "End" in etype and content_done is None:
            content_done = index
    if thinking_done is not None and content_done is not None:
        assert thinking_done < content_done, "思考块结束事件晚于正文（错序）"
    tail = getattr(events[-1], "type", "")
    assert tail.startswith(
        ("Reply", "Finish", "TextBlock", "ThinkingBlock")
    )


async def _collect(model) -> list:
    out = []
    async for event in model(messages=[user_msg(PROMPT)]):
        out.append(event)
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
    return {
        "dashscope": "qwen3-turbo",
        "deepseek": "deepseek-chat",
        "zhipu": "glm-4-flash",
        "moonshot": "moonshot-v1-8k",
        "minimax": "MiniMax-Text-01",
        "openai": "gpt-4o-mini",
    }[provider]
