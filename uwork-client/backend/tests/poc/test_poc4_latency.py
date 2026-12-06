"""PoC-4 延迟开销（§6.7）：同请求直连上游 vs 经自研网关，P50/P99 新增实测。

阈值【示例，可调】（P50 ≤50ms / P99 ≤150ms）：按 Q-5 裁定＝实测后定值——
本测试输出实测数据（stdout JSON），不以示例阈值作硬断言；数据随验证报告呈报后定值。
密钥缺失的家 skip（未执行·待密钥）。"""

from __future__ import annotations

import asyncio
import json
import time

import pytest
from agentscope.credential import OpenAICredential
from agentscope.model import OpenAIChatModel

from tests.poc.conftest import PROVIDERS, provider_key, user_msg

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
    try:
        from tests.poc.conftest import official_model

        direct = OpenAIChatModel(
            credential=OpenAICredential(api_key=key, base_url=base_url),
            model=upstream_model,
            parameters=OpenAIChatModel.Parameters(),
            stream=True,
        )
        message = [user_msg("回答一个字：好")]
        # 全部采样在单事件循环内完成：OpenAI SDK 的 AsyncClient 绑定首个使用的循环，
        # 跨 asyncio.run 复用会报 'Event loop is closed'；网关侧逐样本新实例保 request_id 唯一
        direct_times, gateway_times = asyncio.run(
            _measure_all(provider, model_id, session.gateway_token, session.account_id, reply_id,
                         direct, message, SAMPLES, official_model)
        )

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
    finally:
        session.close_round_safe(reply_id)


async def _measure_all(provider, model_id, gateway_token, account_id, reply_id,
                       direct, message, n, official_model) -> tuple[list[float], list[float]]:
    direct_times = [await _consume_once(direct, message) for _ in range(n)]
    gateway_times = []
    for i in range(n):
        model = official_model(
            provider, model_id, gateway_token,
            reply_id, f"req-poc4-{provider}-{account_id}-{i}", stream=True,
        )
        gateway_times.append(await _consume_once(model, message))
    return direct_times, gateway_times


async def _consume_once(model, message) -> float:
    start = time.perf_counter()
    response = await model(messages=message)
    async for _chunk in response:
        pass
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
    # 2026-11-21 实测换现役模型（旧名已下线/无访问，见计划 T15 留痕）
    return {
        "dashscope": "qwen-flash",
        "deepseek": "deepseek-chat",
        "zhipu": "glm-4-flash",
        "moonshot": "moonshot-v1-8k",
        "minimax": "MiniMax-M2.5",
        "openai": "gpt-4o-mini",
    }[provider]
