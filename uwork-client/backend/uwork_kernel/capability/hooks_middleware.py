"""hooks 官方接缝挂点（§3.20.8；ADR-047 扩展事件仅用户源）：

- PreToolUse/PermissionRequest = on_check_permission：先委托 next_handler 取引擎/组织
  策略决策，再按 deny>allow>无意见 合并；PermissionRequest 仅在引擎判定 ASK 时触发，
  两者 allow 都只把非安全、非策略 ASK 转 ALLOW。
- PostToolUse/PostToolUseFailure = on_acting：终态缓冲后按 ToolResultState 分派
  （SUCCESS→PostToolUse、ERROR→PostToolUseFailure、INTERRUPTED/DENIED 不触发），
  additional_context 以官方 HintBlock 注入上下文；原工具结果不改写。
- PreCompact/PostCompact = on_compress_context：压缩前后观测，additional_context 注入。
- Stop/StopFailure/Interrupt = on_reply：Stop 仅 COMPLETED/EXCEED_MAX_ITERS 边界调用
  并成功 continue 吞 ReplyEndEvent 续轮；StopFailure/Interrupt 观测注入不吞终态。
"""

from __future__ import annotations

import inspect
import logging
import os
from collections.abc import AsyncGenerator, Awaitable, Callable, Sequence
from pathlib import Path
from typing import Any

from agentscope.event import ReplyEndEvent
from agentscope.message import HintBlock, ToolResultState
from agentscope.middleware import MiddlewareBase
from agentscope.permission import PermissionBehavior, PermissionDecision
from agentscope.tool import ToolResponse

from uwork_kernel.capability.acting import normalized_tool_arguments
from uwork_kernel.capability.hooks_dispatch import run_event
from uwork_kernel.capability.hooks_product import (
    contexts_from_inputs,
    resolve_agent_cwd,
    session_space_id,
)
from uwork_kernel.capability.hooks_registry import HookRegistry, load_hook_registry
from uwork_kernel.capability.hooks_runtime import (
    HOOK_TIMEOUT_SECONDS,
    HookAggregate,
    HookBinding,
    HookRunner,
)
from uwork_kernel.capability.tool_profile import (
    project_tool_profile,
    project_tool_result,
)
from uwork_kernel.platform.path_policy import bash_execution_denied

logger = logging.getLogger("uwork_kernel.capability.hooks_middleware")

MAX_STOP_CONTINUATIONS = 3
_CONTINUABLE_REASONS = frozenset({"completed", "exceed_max_iters"})
_DISCRETIONARY_BLOCK_PREFIXES = ("Rule:", "Safety check:")


class HooksMiddleware(MiddlewareBase):
    def __init__(
        self,
        registry_provider: Callable[
            [], HookRegistry | Awaitable[HookRegistry]
        ],
        *,
        cwd: str,
        runner: HookRunner | None = None,
        timeout: float = HOOK_TIMEOUT_SECONDS,
    ) -> None:
        self._registry_provider = registry_provider
        self._cwd = os.path.abspath(cwd) if cwd else ""
        self._runner = runner
        self._timeout = timeout
        self._pending_contexts: list[str] = []

    async def _registry(self) -> HookRegistry:
        registry = self._registry_provider()
        if inspect.isawaitable(registry):
            return await registry
        return registry

    async def on_check_permission(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Awaitable[PermissionDecision]],
    ) -> PermissionDecision:
        base: PermissionDecision = await next_handler(**input_kwargs)
        tool_call = input_kwargs.get("tool_call")
        tool_input = input_kwargs.get("tool_input")
        tool_input_map = tool_input if isinstance(tool_input, dict) else {}
        if str(getattr(tool_call, "name", "")) in ("Bash", "PowerShell"):
            command = tool_input_map.get("command")
            if isinstance(command, str):
                denied = bash_execution_denied(command, cwd=self._cwd)
                if denied is not None:
                    return PermissionDecision(
                        behavior=PermissionBehavior.DENY,
                        message=denied,
                        decision_reason="path_policy:executable",
                    )
        registry = await self._registry()
        pre_bindings = registry.bindings("PreToolUse")
        perm_bindings = (
            registry.bindings("PermissionRequest")
            if base.behavior == PermissionBehavior.ASK else ()
        )
        if not pre_bindings and not perm_bindings:
            return base
        payload: dict[str, Any] = {
            "hook_event_name": "PreToolUse",
            "session_id": _session_id(agent),
            "cwd": self._cwd,
            "tool_use_id": str(getattr(tool_call, "id", "")),
            "tool_name": str(getattr(tool_call, "name", "")),
            "tool_input": tool_input_map,
        }
        profile = project_tool_profile(input_kwargs.get("tool"), tool_input_map)
        if profile is not None:
            payload["tool_profile"] = profile.to_payload()
        decision = base
        if pre_bindings:
            aggregate = await run_event(
                "PreToolUse", pre_bindings, payload,
                runner=self._runner, timeout=self._timeout,
            )
            decision = _merge_permission_decision(base, aggregate)
        if perm_bindings:
            permission_payload = {**payload, "hook_event_name": "PermissionRequest"}
            permission_aggregate = await run_event(
                "PermissionRequest", perm_bindings, permission_payload,
                runner=self._runner, timeout=self._timeout,
            )
            decision = _merge_permission_decision(decision, permission_aggregate)
        return decision

    async def on_acting(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Any],
    ) -> AsyncGenerator[Any, None]:
        registry = await self._registry()
        success_bindings = registry.bindings("PostToolUse")
        failure_bindings = registry.bindings("PostToolUseFailure")
        if not success_bindings and not failure_bindings:
            async for item in next_handler(**input_kwargs):
                yield item
            return
        call = input_kwargs.get("tool_call")
        arguments: dict[str, Any] | None = None
        tool: Any = None
        try:
            arguments = await normalized_tool_arguments(agent, call)
            tool = await _acting_tool(agent, call)
        except Exception:
            arguments, tool = None, None
        # 终态 ToolResponse 先缓冲：外层官方 ToolOffload 收到即取消内层任务，
        # 先跑完 hooks 再交还终态，非 state-injected 工具才不被抢杀（§3.20.8）。
        responses: list[ToolResponse] = []
        async for item in next_handler(**input_kwargs):
            if isinstance(item, ToolResponse):
                responses.append(item)
                continue
            yield item
        if responses:
            response = responses[-1]
            result_state = _tool_result_state(response)
            if result_state == ToolResultState.ERROR.value:
                await self._tool_hook(
                    agent, call, arguments, tool, response,
                    event_name="PostToolUseFailure",
                    bindings=failure_bindings,
                    with_error=True,
                )
            elif result_state == ToolResultState.SUCCESS.value:
                await self._tool_hook(
                    agent, call, arguments, tool, response,
                    event_name="PostToolUse",
                    bindings=success_bindings,
                    with_error=False,
                )
        for response in responses:
            yield response

    async def _tool_hook(
        self,
        agent: Any,
        call: Any,
        arguments: dict[str, Any] | None,
        tool: Any,
        response: ToolResponse,
        *,
        event_name: str,
        bindings: Sequence[HookBinding],
        with_error: bool,
    ) -> None:
        if not bindings:
            return
        arguments_map = arguments if isinstance(arguments, dict) else {}
        result_text = _response_text(response)
        payload: dict[str, Any] = {
            "hook_event_name": event_name,
            "session_id": _session_id(agent),
            "cwd": self._cwd,
            "tool_use_id": str(getattr(call, "id", "")),
            "tool_name": str(getattr(call, "name", "")),
            "tool_input": arguments_map,
            "tool_result": result_text,
        }
        if with_error:
            payload["error"] = result_text
        if tool is not None:
            profile = project_tool_profile(tool, arguments_map)
            if profile is not None:
                with_result = project_tool_result(profile, response)
                if with_result is not None:
                    payload["tool_profile"] = with_result.to_payload()
        aggregate = await run_event(
            event_name, bindings, payload, runner=self._runner, timeout=self._timeout
        )
        if aggregate.contexts:
            _inject_context(agent, aggregate.contexts, source="hooks")

    async def on_reply(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Any],
    ) -> AsyncGenerator[Any, None]:
        self._pending_contexts = contexts_from_inputs(input_kwargs.get("inputs"))
        registry = await self._registry()
        stop_bindings = registry.bindings("Stop")
        continuation_active = False
        continuations = 0
        async for event in next_handler(**input_kwargs):
            if isinstance(event, ReplyEndEvent):
                reason = _reply_reason(event)
                if (
                    stop_bindings
                    and continuations < MAX_STOP_CONTINUATIONS
                    and reason in _CONTINUABLE_REASONS
                ):
                    payload: dict[str, Any] = {
                        "hook_event_name": "Stop",
                        "session_id": str(
                            getattr(event, "session_id", "") or _session_id(agent)
                        ),
                        "cwd": self._cwd,
                        "continuation_active": continuation_active,
                    }
                    aggregate = await run_event(
                        "Stop",
                        stop_bindings,
                        payload,
                        runner=self._runner,
                        timeout=self._timeout,
                    )
                    if aggregate.decision == "continue" and aggregate.reasons:
                        _inject_context(agent, aggregate.reasons, source="hooks:stop")
                        continuations += 1
                        continuation_active = True
                        if reason == "exceed_max_iters":
                            _unblock_exceeded(agent)
                        continue
                elif reason == "error":
                    await self._observe_reply_end(
                        agent, event, "StopFailure", registry.bindings("StopFailure")
                    )
                elif reason == "interrupted":
                    await self._observe_reply_end(
                        agent, event, "Interrupt", registry.bindings("Interrupt")
                    )
            yield event

    async def _observe_reply_end(
        self,
        agent: Any,
        event: ReplyEndEvent,
        event_name: str,
        bindings: Sequence[HookBinding],
    ) -> None:
        if not bindings:
            return
        payload: dict[str, Any] = {
            "hook_event_name": event_name,
            "session_id": str(getattr(event, "session_id", "") or _session_id(agent)),
            "cwd": self._cwd,
        }
        aggregate = await run_event(
            event_name, bindings, payload,
            runner=self._runner, timeout=self._timeout,
        )
        if aggregate.contexts:
            _inject_context(agent, aggregate.contexts, source="hooks")

    async def on_compress_context(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Awaitable[None]],
    ) -> None:
        registry = await self._registry()
        pre_bindings = registry.bindings("PreCompact")
        post_bindings = registry.bindings("PostCompact")
        if pre_bindings:
            await self._compact_hook(agent, "PreCompact", pre_bindings)
        await next_handler()
        if post_bindings:
            await self._compact_hook(agent, "PostCompact", post_bindings)

    async def _compact_hook(
        self, agent: Any, event_name: str, bindings: Sequence[HookBinding]
    ) -> None:
        payload: dict[str, Any] = {
            "hook_event_name": event_name,
            "session_id": _session_id(agent),
            "cwd": self._cwd,
        }
        aggregate = await run_event(
            event_name, bindings, payload,
            runner=self._runner, timeout=self._timeout,
        )
        if aggregate.contexts:
            _inject_context(agent, aggregate.contexts, source="hooks")

    async def on_reasoning(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Any],
    ) -> AsyncGenerator[Any, None]:
        pending, self._pending_contexts = self._pending_contexts, []
        if pending:
            _inject_context(agent, pending, source="hooks:prompt")
        async for event in next_handler(**input_kwargs):
            yield event


def build_hooks_middleware_factory(
    assembly: Any | None,
    *,
    db_path: Path,
    runner: HookRunner | None = None,
    timeout: float = HOOK_TIMEOUT_SECONDS,
    references: Any | None = None,
    spaces: Any | None = None,
) -> Callable[..., Awaitable[list[HooksMiddleware]]]:
    async def factory(
        user_id: str, agent_id: str, session_id: str, workspace: Any = None
    ) -> list[HooksMiddleware]:
        del user_id, agent_id
        if assembly is None:
            return []
        workdir = getattr(workspace, "workdir", None) if workspace is not None else None
        cwd = workdir if isinstance(workdir, str) and workdir else resolve_agent_cwd(
            db_path, session_id
        )
        space_id: str | None = None
        workspace_id = (
            str(getattr(workspace, "workspace_id", "") or "")
            if workspace is not None else ""
        )
        status_of = getattr(spaces, "workspace_space_status", None)
        if workspace_id and callable(status_of):
            status = status_of(workspace_id)
            if isinstance(status, tuple) and status:
                space_id = str(status[0])
        if space_id is None:
            space_id = session_space_id(db_path, session_id)

        async def provider() -> HookRegistry:
            return await load_hook_registry(assembly, references, space_id=space_id)

        return [
            HooksMiddleware(
                provider,
                cwd=cwd,
                runner=runner,
                timeout=timeout,
            )
        ]

    return factory


def _session_id(agent: Any) -> str:
    state = getattr(agent, "state", None)
    return str(getattr(state, "session_id", "") or "")


def _merge_permission_decision(
    base: PermissionDecision, aggregate: HookAggregate
) -> PermissionDecision:
    if aggregate.decision == "deny":
        return PermissionDecision(
            behavior=PermissionBehavior.DENY,
            message="；".join(aggregate.reasons) or "hooks 拒绝本次工具调用",
            decision_reason="hooks:deny",
        )
    if aggregate.decision == "allow" and _discretionary_ask(base):
        return PermissionDecision(
            behavior=PermissionBehavior.ALLOW,
            message="hooks 允许本次工具调用",
            decision_reason="hooks:allow",
            updated_input=base.updated_input,
        )
    return base


def _discretionary_ask(decision: PermissionDecision) -> bool:
    if decision.behavior != PermissionBehavior.ASK or decision.bypass_immune:
        return False
    reason = str(decision.decision_reason or "")
    return not reason.startswith(_DISCRETIONARY_BLOCK_PREFIXES)


async def _acting_tool(agent: Any, call: Any) -> Any:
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


def _response_text(response: ToolResponse) -> str:
    parts: list[str] = []
    for block in response.content:
        text = getattr(block, "text", None)
        if isinstance(text, str):
            parts.append(text)
    return "\n".join(parts)


def _tool_result_state(response: ToolResponse) -> str:
    raw = getattr(response, "state", None)
    value = getattr(raw, "value", raw)
    return value if isinstance(value, str) else ""


def _inject_context(agent: Any, contexts: list[str] | tuple[str, ...], *, source: str) -> None:
    state = getattr(agent, "state", None)
    append = getattr(state, "append_context", None)
    if not callable(append):
        return
    blocks = [HintBlock(hint=text, source=source) for text in contexts if text.strip()]
    if blocks:
        append(getattr(agent, "name", "agent"), blocks)


def _reply_reason(event: ReplyEndEvent) -> str:
    raw = getattr(event, "finished_reason", "")
    value = getattr(raw, "value", raw)
    return str(value or "").lower()


def _unblock_exceeded(agent: Any) -> None:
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
