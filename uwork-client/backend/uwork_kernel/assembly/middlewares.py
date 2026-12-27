"""账号运行时 agent 中间件链装配（§8.4/§13.5 顺序）。"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from uwork_kernel.platform.assembly_timing import bind_assembly_session, mark_assembly
from uwork_kernel.platform.environment import refresh_if_stale
from uwork_kernel.turn.admission import BillingRoundMiddleware


@dataclass(frozen=True)
class AgentMiddlewareDeps:
    round_timing_factory: Any
    prompt_factory: Any
    billing_factory: Any
    connector_round_factory: Any
    capability_round_factory: Any
    attachment_policy: Callable[..., Awaitable[list[Any]]]
    policy_factory: Any
    preference_factory: Any
    guard_factory: Any
    rag_factory: Any
    memory_factory: Any = None
    decision_permission_factory: Any = None


def build_agent_middlewares_factory(
    deps: AgentMiddlewareDeps,
) -> Callable[..., Awaitable[list[Any]]]:
    async def factory(
        user_id: str, agent_id: str, session_id: str, workspace: Any = None
    ) -> list[Any]:
        mark_assembly("factory", session_id)
        # 官方步骤 2 在 Agent 构造之前：先把所在地刷到本轮，避免注入携带陈旧城市。
        await refresh_if_stale()
        bind_assembly_session(session_id)
        middlewares: list[Any] = []
        if deps.memory_factory is not None:
            # 记忆写回（官方 ReMe）在回复流结束后做秒级对话/嵌入模型调用：必须排在
            # 计时/计费外层，否则内层后处理会拖慢轮终态落库与终态投影广播
            middlewares.extend(
                await deps.memory_factory(user_id, agent_id, session_id)
            )
        middlewares.extend(
            await deps.round_timing_factory(user_id, agent_id, session_id)
        )
        middlewares.extend(await deps.prompt_factory(
            user_id, agent_id, session_id, workspace))
        middlewares.extend(await deps.billing_factory(user_id, agent_id, session_id))
        if deps.connector_round_factory is not None and workspace is not None:
            middlewares.extend(await deps.connector_round_factory(
                user_id, agent_id, session_id, workspace))
        if deps.capability_round_factory is not None:
            middlewares.extend(await deps.capability_round_factory(
                user_id, agent_id, session_id, workspace))
        middlewares.extend(
            await deps.attachment_policy(user_id, agent_id, session_id, workspace)
        )
        middlewares.extend(await deps.policy_factory(
            user_id, agent_id, session_id, workspace))
        middlewares.extend(await deps.preference_factory(user_id, agent_id, session_id))
        middlewares.extend(await deps.guard_factory(user_id, agent_id, session_id))
        if deps.decision_permission_factory is not None:
            middlewares.extend(
                await deps.decision_permission_factory(
                    user_id, agent_id, session_id, workspace
                )
            )
        middlewares.extend(await deps.rag_factory(user_id, agent_id, session_id, workspace))
        return middlewares

    return factory

def build_dream_wiring(
    memory_registry: Any,
    spaces_manager: Any,
    *,
    billing: Any,
    pending: Any,
    coordinator: Any,
    db_path: Any,
) -> Any:
    """dream 路由装配（记忆整理/重建走辅助轮归属）。"""
    from uwork_kernel.api.memories import build_dream_router
    from uwork_kernel.knowledge.dream import DreamService
    from uwork_kernel.turn.auxiliary import AuxiliaryRoundService

    aux_round = AuxiliaryRoundService(
        billing=billing, pending=pending, coordinator=coordinator, db_path=db_path
    )
    return build_dream_router(
        DreamService(memory_registry, aux_round=aux_round), spaces_manager
    )


def build_billing_middleware_factory(
    billing: Any,
    pending: Any,
    coordinator: Any,
    resolver: Any,
    db_path: Path,
    bus: Any,
    workspace_id_of: Callable[[str, str, str], Awaitable[str | None]],
    *,
    team_group_of: Callable[[str], Awaitable[str | None]] | None = None,
    wake_gate: Any = None,
) -> Callable[[str, str, str], Awaitable[list[Any]]]:
    """AgentMiddlewareFactory 公开签名（create_app extra_agent_middlewares）。"""

    async def factory(user_id: str, agent_id: str, session_id: str) -> list[Any]:
        return [
            BillingRoundMiddleware(
                billing, pending, coordinator, resolver, session_id, db_path, bus,
                user_id, agent_id, workspace_id_of,
                team_group_of=team_group_of, wake_gate=wake_gate,
            )
        ]

    return factory
