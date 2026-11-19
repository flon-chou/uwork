"""PoC-4 延迟开销（§6.7）：同请求直连上游 vs 经自研网关，P50/P99 新增实测。

阈值【示例，可调】（P50 ≤50ms / P99 ≤150ms）：按 Q-5 裁定＝实测后定值——
本测试输出实测数据（stdout JSON），不以示例阈值作硬断言；数据随验证报告呈报后定值。
密钥缺失的家 skip（未执行·待密钥）。"""

from __future__ import annotations

import asyncio
import json
import time

import pytest
from agentscope.model import OpenAIChatModel
from agentscope.model._openai_chat._model import OpenAICredential
from conftest import PROVIDERS, provider_key, user_msg

SAMPLES = 10


@pytest.mark.parametrize("provider", sorted(PROVIDERS))
def test_poc4_延迟实测(provider: str, session) -> None:
    key = provider_key(provider)
    model_id = f"poc4-{provider}"
    upstream_model = _upstream(provider)
    base_url = _base_url(provider)
    session.seed_lot("100")
    session.seed_price(model_id)
    session.seed_channel(f"poc4-{provider}", base_url, key, model_id, upstream_model)
    reply_id = session.unique_reply(f"reply-poc4-{provider}")
    session.precheck(reply_id, model_id)

    from conftest import official_model

    direct = OpenAIChatModel(
        credential=OpenAICredential(api_key=key, base_url=base_url),
        model=upstream_model,
        parameters=OpenAIChatModel.Parameters(),
        stream=True,
    )
    message = [user_msg("回答一个字：好")]
    direct_times = _measure(direct, message, SAMPLES)
    gateway_times = [
        _measure_once(
            official_model(
                provider, model_id, session.gateway_token,
                reply_id, session.unique_request(f"req-poc4-{provider}-{i}"), stream=True,
            ),
            message,
        )
        for i in range(SAMPLES)
    ]

    def pct(values: list[float], p: int) -> float:
        ordered = sorted(values)
        return ordered[min(len(ordered) - 1, (len(ordered) * p) // 100)]

    summary = {
        "provider": provider,
        "samples": SAMPLES,
        "direct_p50_ms": round(pct(direct_times, 50), 1),
        "direct_p99_ms": round(pct(direct_times, 99), 1),
        "gateway_p50_ms": round(pct(gateway_times, 50), 1),
        "gateway_p99_ms": round(pct(gateway_times, 99), 1),
        "delta_p50_ms": round(pct(gateway_times, 50) - pct(direct_times, 50), 1),
        "delta_p99_ms": round(pct(gateway_times, 99) - pct(direct_times, 99), 1),
    }
    print(json.dumps(summary, ensure_ascii=False))
    assert summary["gateway_p50_ms"] > 0


def _measure(model, message, n: int) -> list[float]:
    return [_measure_once(model, message) for _ in range(n)]


def _measure_once(model, message) -> float:
    start = time.perf_counter()

    async def run() -> None:
        async for _event in model(messages=message):
            pass

    asyncio.run(run())
    return (time.perf_counter() - start) * 1000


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
