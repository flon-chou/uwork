"""hooks 官方接缝纯辅助：权限决策合并、工具/回复投影与上下文注入（§3.20.8）。"""

from __future__ import annotations

from typing import Any

from agentscope.event import ReplyEndEvent
from agentscope.message import HintBlock
from agentscope.permission import PermissionBehavior, PermissionDecision
from agentscope.tool import ToolResponse

from uwork_kernel.capability.hooks_runtime import HookAggregate

_DISCRETIONARY_BLOCK_PREFIXES = ("Rule:", "Safety check:")


def session_id(agent: Any) -> str:
    state = getattr(agent, "state", None)
    return str(getattr(state, "session_id", "") or "")


def merge_permission_decision(
    base: PermissionDecision, aggregate: HookAggregate
) -> PermissionDecision:
    if aggregate.decision == "deny":
        return PermissionDecision(
            behavior=PermissionBehavior.DENY,
            message="；".join(aggregate.reasons) or "hooks 拒绝本次工具调用",
            decision_reason="hooks:deny",
        )
    if aggregate.decision == "allow" and discretionary_ask(base):
        return PermissionDecision(
            behavior=PermissionBehavior.ALLOW,
            message="hooks 允许本次工具调用",
            decision_reason="hooks:allow",
            updated_input=base.updated_input,
        )
    return base


def discretionary_ask(decision: PermissionDecision) -> bool:
    if decision.behavior != PermissionBehavior.ASK or decision.bypass_immune:
        return False
    reason = str(decision.decision_reason or "")
    return not reason.startswith(_DISCRETIONARY_BLOCK_PREFIXES)


async def acting_tool(agent: Any, call: Any) -> Any:
    toolkit = getattr(agent, "toolkit", None)
    checker = getattr(toolkit, "check_tool_available", None)
    if not callable(checker):
        return None
    state = getattr(agent, "state", None)
    context = getattr(state, "tool_context", None)
    groups = list(getattr(context, "activated_groups", None) or [])
    try:
        return await checker(str(getattr(call, "name", "")), groups)
    except Exception:
        return None


def response_text(response: ToolResponse) -> str:
    parts: list[str] = []
    for block in response.content:
        text = getattr(block, "text", None)
        if isinstance(text, str):
            parts.append(text)
    return "\n".join(parts)


def tool_result_state(response: ToolResponse) -> str:
    raw = getattr(response, "state", None)
    value = getattr(raw, "value", raw)
    return value if isinstance(value, str) else ""


def inject_context(
    agent: Any, contexts: list[str] | tuple[str, ...], *, source: str
) -> None:
    state = getattr(agent, "state", None)
    append = getattr(state, "append_context", None)
    if not callable(append):
        return
    blocks = [HintBlock(hint=text, source=source) for text in contexts if text.strip()]
    if blocks:
        append(getattr(agent, "name", "agent"), blocks)


def reply_reason(event: ReplyEndEvent) -> str:
    raw = getattr(event, "finished_reason", "")
    value = getattr(raw, "value", raw)
    return str(value or "").lower()


def unblock_exceeded(agent: Any) -> None:
    state = getattr(agent, "state", None)
    if state is None:
        return
    cur_iter = getattr(state, "cur_iter", None)
    if not isinstance(cur_iter, int):
        return
    react = getattr(agent, "react_config", None)
    max_iters = getattr(react, "max_iters", None)
    if isinstance(max_iters, int) and max_iters > 0:
        state.cur_iter = min(cur_iter, max_iters - 1)
    else:
        state.cur_iter = max(0, cur_iter - 1)
