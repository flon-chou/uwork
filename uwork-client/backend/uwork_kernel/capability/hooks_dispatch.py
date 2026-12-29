"""hooks 单一 dispatch 层（§3.20.8）：matcher 过滤＋async 后台调度＋同步合并。

middleware/hooks_product 只消费本层，不逐路径散检。async handler 后台运行不阻塞、
不参与 deny/allow/additional_context 决策；后台任务集会话退出 abort＋join。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Sequence
from typing import Any

from uwork_kernel.capability.hooks_matcher import TOOL_MATCH_EVENTS, matcher_matches
from uwork_kernel.capability.hooks_runtime import (
    HOOK_TIMEOUT_SECONDS,
    HookAggregate,
    HookBinding,
    HookResult,
    HookRunner,
    merge_hook_results,
    run_hook,
)

logger = logging.getLogger("uwork_kernel.capability.hooks_dispatch")

_background_tasks: set[asyncio.Task[None]] = set()


async def run_event(
    event: str,
    bindings: Sequence[HookBinding],
    event_input: dict[str, Any],
    *,
    runner: HookRunner | None = None,
    timeout: float = HOOK_TIMEOUT_SECONDS,
) -> HookAggregate:
    """matcher 过滤后逐个同步执行＋async 后台调度，合并同步结果（async 不参与决策）。"""
    results: list[HookResult] = []
    tool_name = str(event_input.get("tool_name", ""))
    for binding in bindings:
        if (
            event in TOOL_MATCH_EVENTS
            and binding.matcher is not None
            and not matcher_matches(binding.matcher, tool_name)
        ):
            continue
        effective = binding.timeout or timeout
        if binding.is_async:
            _spawn_async(binding, event_input, runner, effective)
            continue
        result = await run_hook(
            binding.handler,
            event_input,
            binding.plugin_root,
            binding.plugin_data,
            runner=runner,
            timeout=effective,
            shell_command=binding.shell_command,
            var_names=binding.var_names,
        )
        if not result.ok:
            logger.warning(
                "hook_failed event=%s source=%s handler_plugin=%s code=%s detail=%s",
                event, binding.source, binding.plugin_id, result.code, result.detail,
            )
        results.append(result)
    return merge_hook_results(event, results)


def _spawn_async(
    binding: HookBinding,
    event_input: dict[str, Any],
    runner: HookRunner | None,
    timeout: float,
) -> None:
    async def _run() -> None:
        result = await run_hook(
            binding.handler,
            event_input,
            binding.plugin_root,
            binding.plugin_data,
            runner=runner,
            timeout=timeout,
            shell_command=binding.shell_command,
            var_names=binding.var_names,
        )
        if not result.ok:
            logger.warning(
                "hook_async_failed event=%s source=%s handler_plugin=%s code=%s detail=%s",
                str(event_input.get("hook_event_name", "")),
                binding.source, binding.plugin_id, result.code, result.detail,
            )

    task = asyncio.create_task(_run())
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)


async def shutdown_hooks() -> None:
    """会话/进程退出：abort 全部后台 hook 任务并 join（不阻断退出）。"""
    tasks = list(_background_tasks)
    for task in tasks:
        task.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)
    _background_tasks.clear()