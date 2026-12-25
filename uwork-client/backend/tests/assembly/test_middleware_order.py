"""中间件装配顺序（2026-12-25 复审修订）。

重回复后处理（官方 ReMe 记忆写回等秒级模型调用）必须排在计时/计费中间件外层，
否则内层后处理会拖慢轮终态落库与终态投影广播。
"""

from __future__ import annotations

from typing import Any

from uwork_kernel.assembly.middlewares import (
    AgentMiddlewareDeps,
    build_agent_middlewares_factory,
)


async def test_memory_middleware_is_outermost_among_extras() -> None:
    order: list[str] = []

    def marker(name: str):
        async def factory(*_args: Any, **_kwargs: Any) -> list[Any]:
            order.append(name)
            return [object()]

        return factory

    async def attachment_policy(*_args: Any, **_kwargs: Any) -> list[Any]:
        order.append("attachment")
        return [object()]

    assembly = build_agent_middlewares_factory(
        AgentMiddlewareDeps(
            round_timing_factory=marker("timing"),
            prompt_factory=marker("prompt"),
            billing_factory=marker("billing"),
            connector_round_factory=None,
            capability_round_factory=None,
            attachment_policy=attachment_policy,
            policy_factory=marker("policy"),
            preference_factory=marker("preference"),
            guard_factory=marker("guard"),
            rag_factory=marker("rag"),
            memory_factory=marker("memory"),
        )
    )
    middlewares = await assembly("user-1", "agent-1", "session-1", workspace=None)
    assert len(middlewares) == 9
    # 列表序＝链外层到内层：记忆写回在最外层，先于计时与计费
    assert order[0] == "memory"
    assert order.index("memory") < order.index("timing") < order.index("billing")
