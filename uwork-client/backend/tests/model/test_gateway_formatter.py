"""网关格式化器：DashScope 兼容要求（工具调用轮次的 assistant content 不能为 null）。

根因取证：agentscope-ai/agentscope-java#1270 —— 官方 OpenAI 格式化器在「仅思考＋工具调用、
无正文」的 assistant 历史消息上输出 ``content: null``，DashScope OpenAI 兼容接口要求该字段
存在（空串即可），否则工具调用后的下一轮模型请求返回 ``invalid_request``。
本测试锁定官方扩展点上的补齐行为，不改官方消息语义。
"""

from __future__ import annotations

from typing import Any

import pytest
from agentscope.message import Msg, TextBlock, ThinkingBlock, ToolCallBlock, ToolResultBlock

from uwork_kernel.model import gateway as ledger
from uwork_kernel.model.gateway import GatewayChatFormatter, GatewayChatModel, GatewayCredential


async def test_assistant_tool_call_message_gets_empty_content() -> None:
    msgs = [
        Msg(name="user", role="user", content=[TextBlock(text="查天气")]),
        Msg(
            name="专家工作台",
            role="assistant",
            content=[
                ThinkingBlock(thinking="调用工具"),
                ToolCallBlock(id="call_1", name="Bash", input='{"command":"date"}'),
                ToolResultBlock(id="call_1", name="Bash", output="ok"),
            ],
        ),
    ]
    formatted = await GatewayChatFormatter().format(msgs)

    assistant = next(message for message in formatted if message["role"] == "assistant")
    assert assistant["content"] == ""  # 不能是 None（DashScope 会 400 invalid_request）
    assert assistant["tool_calls"][0]["id"] == "call_1"
    tool = next(message for message in formatted if message["role"] == "tool")
    assert tool["content"] == "ok"


async def test_assistant_text_content_kept() -> None:
    formatted = await GatewayChatFormatter().format(
        [Msg(name="a", role="assistant", content=[TextBlock(text="结论")])]
    )
    assert formatted[0]["content"] == [{"type": "text", "text": "结论"}]


def test_gateway_model_installs_gateway_formatter_by_default(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def fake_init(self: Any, **kwargs: Any) -> None:
        captured.update(kwargs)

    monkeypatch.setattr(ledger.OpenAIChatModel, "__init__", fake_init)
    GatewayChatModel(credential=GatewayCredential(api_key="sk-not-placeholder"), model_name="m")
    assert isinstance(captured["formatter"], GatewayChatFormatter)
