"""产品层 hooks：SessionStart / UserPromptSubmit 与产品挂点四事件（§3.20.8）。"""

from __future__ import annotations

import inspect
import logging
import os
import sqlite3
from collections.abc import Awaitable, Callable, Sequence
from pathlib import Path
from typing import Any

from uwork_kernel.capability.hooks_dispatch import run_event
from uwork_kernel.capability.hooks_registry import (
    HookRegistry,
    account_id_of,
    load_hook_registry,
)
from uwork_kernel.capability.hooks_runtime import (
    HOOK_TIMEOUT_SECONDS,
    HookAggregate,
    HookRunner,
    HooksDeniedError,
)
from uwork_kernel.capability.references import ReferenceDirectory
from uwork_kernel.platform.db import connect_db
from uwork_kernel.platform.safe_log import safe_error_name

logger = logging.getLogger("uwork_kernel.capability.hooks_product")


class ProductHooks:
    """产品层 hooks：发送链路请求级事件与产品挂点事件。"""

    def __init__(
        self,
        registry_provider: Callable[[str], HookRegistry | Awaitable[HookRegistry]],
        *,
        db_path: Path,
        runner: HookRunner | None = None,
        timeout: float = HOOK_TIMEOUT_SECONDS,
    ) -> None:
        self._registry_provider = registry_provider
        self._db_path = db_path
        self._runner = runner
        self._timeout = timeout

    @classmethod
    def from_assembly(
        cls,
        assembly: Any | None,
        *,
        db_path: Path,
        runner: HookRunner | None = None,
        timeout: float = HOOK_TIMEOUT_SECONDS,
        references: ReferenceDirectory | None = None,
    ) -> ProductHooks:
        if assembly is None:
            return cls(lambda _session_id: HookRegistry(), db_path=db_path,
                       runner=runner, timeout=timeout)
        if references is None:
            return cls(
                lambda _session_id: HookRegistry.load(
                    assembly, account_id=account_id_of(assembly)),
                db_path=db_path,
                runner=runner,
                timeout=timeout,
            )

        def provider(session_id: str) -> Awaitable[HookRegistry]:
            return load_hook_registry(
                assembly, references, space_id=session_space_id(db_path, session_id))

        return cls(provider, db_path=db_path, runner=runner, timeout=timeout)

    async def _dispatch(
        self, event: str, session_id: str, extra: dict[str, Any]
    ) -> HookAggregate | None:
        registry = self._registry_provider(session_id)
        if inspect.isawaitable(registry):
            registry = await registry
        bindings = registry.bindings(event)
        if not bindings:
            return None
        payload = {
            "hook_event_name": event,
            "session_id": session_id,
            "cwd": resolve_agent_cwd(self._db_path, session_id),
            **extra,
        }
        return await run_event(
            event, bindings, payload, runner=self._runner, timeout=self._timeout
        )

    async def session_start(self, session_id: str) -> list[str]:
        """新根会话首次模型请求前运行；失败不阻断请求（规范要求）。"""
        aggregate = await self._dispatch("SessionStart", session_id, {})
        return [] if aggregate is None else list(aggregate.contexts)

    async def user_prompt_submit(self, session_id: str, prompt: str) -> list[str]:
        """每次外部用户提交前运行；成功 deny 拒整请求，handler 失败放行（ADR-047）。"""
        aggregate = await self._dispatch(
            "UserPromptSubmit", session_id, {"prompt": prompt}
        )
        if aggregate is None:
            return []
        if aggregate.decision == "deny":
            reason = "；".join(aggregate.reasons) or "hooks 拒绝本次请求"
            raise HooksDeniedError(reason)
        return list(aggregate.contexts)

    async def _observe(
        self, event: str, session_id: str, extra: dict[str, Any]
    ) -> HookAggregate | None:
        """观测事件统一入口：handler/派发失败放行（ADR-047），仅记安全日志。"""
        try:
            return await self._dispatch(event, session_id, extra)
        except Exception as exc:
            logger.warning(
                "hook_observation_failed event=%s error=%s",
                event, safe_error_name(exc),
            )
            return None

    async def session_end(self, session_id: str, reason: str) -> None:
        """会话删除/归档观测（reason=delete/archive）；无决策控制。"""
        await self._observe("SessionEnd", session_id, {"reason": reason})

    async def notification(
        self, session_id: str, notification_type: str, *, message: str = ""
    ) -> None:
        """用户通知观测（permission_prompt/needs_input）；无决策控制。"""
        extra: dict[str, Any] = {"notification_type": notification_type}
        if message:
            extra["message"] = message
        await self._observe("Notification", session_id, extra)

    async def pre_model_switch(
        self, session_id: str, *, from_model: str | None, to_model: str
    ) -> str | None:
        """模型切换前运行；显式 deny 返回原因，handler/派发失败放行。"""
        aggregate = await self._observe(
            "PreModelSwitch", session_id,
            {"from_model": from_model, "to_model": to_model},
        )
        if aggregate is None or aggregate.decision != "deny":
            return None
        return "；".join(aggregate.reasons) or "hooks 拒绝本次模型切换"

    async def post_model_switch(
        self, session_id: str, *, from_model: str | None, to_model: str
    ) -> None:
        """模型切换成功后观测；无决策控制。"""
        await self._observe(
            "PostModelSwitch", session_id,
            {"from_model": from_model, "to_model": to_model},
        )


def append_hook_context(message: dict[str, Any], contexts: Sequence[str]) -> None:
    """把 hook 上下文挂入用户消息 metadata（由 HooksMiddleware 于推理前注入）。"""
    filtered = [text for text in contexts if isinstance(text, str) and text.strip()]
    if not filtered:
        return
    metadata = message.setdefault("metadata", {})
    if not isinstance(metadata, dict):
        return
    existing = metadata.get("hook_context")
    values = list(existing) if isinstance(existing, list) else []
    values.extend(filtered)
    metadata["hook_context"] = values


async def apply_send_hooks(
    hooks: Any,
    message: dict[str, Any],
    record: Any,
    prompt: str,
    new_session: bool,
) -> None:
    """发送期 hook 编排（SessionStart 仅新会话；UserPromptSubmit 每次提交）。"""
    if hooks is None or not record.session_id or not record.agent_id:
        return
    contexts: list[str] = []
    if new_session:
        contexts.extend(await hooks.session_start(record.session_id))
    contexts.extend(await hooks.user_prompt_submit(record.session_id, prompt))
    append_hook_context(message, contexts)


def contexts_from_inputs(inputs: Any) -> list[str]:
    """从官方 Msg 输入 metadata 提取 hook_context（兼容 Msg 对象/字典）。"""
    items = inputs if isinstance(inputs, list) else [inputs] if inputs is not None else []
    contexts: list[str] = []
    for item in items:
        metadata = (
            item.get("metadata") if isinstance(item, dict)
            else getattr(item, "metadata", None)
        )
        if not isinstance(metadata, dict):
            continue
        raw = metadata.get("hook_context")
        if isinstance(raw, list):
            contexts.extend(
                str(text) for text in raw if isinstance(text, str) and text.strip()
            )
    return contexts


def session_space_id(db_path: Path, session_id: str) -> str | None:
    """会话绑定的空间 ID（business_space_session 唯一真源；无绑定返回 None）。"""
    if not session_id:
        return None
    try:
        with connect_db(db_path) as conn:
            row = conn.execute(
                "SELECT space_id FROM business_space_session WHERE session_id=?",
                (session_id,),
            ).fetchone()
    except (sqlite3.Error, OSError):
        return None
    return None if row is None else str(row[0])


def resolve_agent_cwd(db_path: Path, session_id: str) -> str:
    """Agent 工作目录（hook 事件 cwd 字段）：取会话执行根快照，缺失回落账号目录。"""
    fallback = str(Path(db_path).resolve().parent)
    if not session_id:
        return fallback
    try:
        with connect_db(db_path) as conn:
            row = conn.execute(
                "SELECT execution_root FROM business_space_session WHERE session_id=?",
                (session_id,),
            ).fetchone()
    except (sqlite3.Error, OSError):
        return fallback
    if row is not None and isinstance(row[0], str) and os.path.isabs(row[0]):
        return str(row[0])
    return fallback
