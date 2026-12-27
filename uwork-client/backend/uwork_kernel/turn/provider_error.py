"""供应商错误入轮（§8.16.2）：稳定类型＋业务码＋公开原文＋建议，落轮 monitor 并发官方事件。

官方 ``_classify_error`` 有意以通用文案替换供应商原文，BYOK 业务码（如 2056
Token Plan 上限）随之中断。内核模型子类经官方扩展点 override ``_call_api``
捕获供应商 APIStatusError，从响应体只提取业务码与公开文案，经注入 sink 发
``CustomEvent(name="model_provider_error")`` 并入轮 monitor 供快照重读，随后
抛回原异常（保留官方分类，不改官方源码）。

归属（2026-12 会话运行时整改收敛）：供应商错误的产品语义是**轮次失败证据**
——sink 按 reply_id 注册、发布落轮 monitor 与官方会话事件，因此本模块唯一
归属 ``turn/``；模型子类只经 ``ProviderErrorCapture`` 混入捕获点，不再保留
``model/provider_errors`` 平行模块。

字段白名单＝reply_id/error_type/provider_code/detail/suggestion，零凭据/
零会话正文（REQ-QUALITY-04）；网络/超时类无业务码者不产生事件，前端落回
官方通用 type 文案。
"""

from __future__ import annotations

import asyncio
import inspect
import logging
import re
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from dataclasses import dataclass
from typing import Any, Final

from agentscope.app.message_bus import MessageBus, MessageBusKeys
from agentscope.event import CustomEvent

from uwork_kernel.turn.monitor import record_monitor
from uwork_kernel.turn.store import PendingReplyStore

EVENT_NAME: Final = "model_provider_error"
_MAX_CODE: Final = 64
_MAX_DETAIL: Final = 300

logger = logging.getLogger("uwork_kernel.turn.provider_error")

_STATUS_TYPES: Final[dict[int, str]] = {
    401: "authentication",
    403: "permission",
    404: "invalid_request",
    408: "connection",
    409: "invalid_request",
    422: "invalid_request",
    429: "rate_limit",
}
_SUGGESTION_BY_TYPE: Final[dict[str, str]] = {
    "authentication": "check_credential",
    "permission": "check_credential",
    "invalid_request": "check_request",
    "rate_limit": "retry_later",
    "upstream": "retry_later",
    "connection": "check_network",
    "unknown": "retry_later",
}


@dataclass(slots=True)
class _Sink:
    publish: Callable[[dict[str, Any]], Awaitable[None]]


_SINKS: dict[str, _Sink] = {}
_TASKS: set[asyncio.Task[None]] = set()
_CREDENTIAL_RE = re.compile(
    r"(sk-[A-Za-z0-9_-]{6,}|Bearer\s+[A-Za-z0-9._-]{8,}"
    r"|api[_-]?key\s*[:=]\s*\S+)",
    re.I,
)


def register_provider_error_sink(
    reply_id: str, *, publish: Callable[[dict[str, Any]], Awaitable[None]]
) -> None:
    if reply_id:
        _SINKS[reply_id] = _Sink(publish=publish)


def unregister_provider_error_sink(reply_id: str) -> None:
    _SINKS.pop(reply_id, None)


def _walk(exc: BaseException) -> Iterator[BaseException]:
    seen: set[int] = set()
    queue: list[BaseException | None] = [exc]
    while queue:
        current = queue.pop(0)
        while current is not None and id(current) not in seen:
            seen.add(id(current))
            yield current
            if isinstance(current, BaseExceptionGroup):
                queue.extend(current.exceptions)
            current = current.__cause__ or current.__context__


def _clean(value: object, limit: int) -> str:
    if not isinstance(value, (str, int, float)):
        return ""
    text = " ".join(str(value).split())
    text = _CREDENTIAL_RE.sub("[redacted]", text)
    return text[:limit]


def _status_of(exc: BaseException) -> int | None:
    for item in _walk(exc):
        for source in (
            getattr(item, "status_code", None),
            getattr(item, "status", None),
            getattr(getattr(item, "response", None), "status_code", None),
        ):
            if isinstance(source, int):
                return source
    return None


def _body_of(exc: BaseException) -> dict[str, Any]:
    for item in _walk(exc):
        body = getattr(item, "body", None)
        if isinstance(body, dict):
            return body
        response = getattr(item, "response", None)
        if response is not None:
            try:
                parsed = response.json()
            except Exception:
                continue
            if isinstance(parsed, dict):
                return parsed
    return {}


def _error_fields(body: dict[str, Any]) -> tuple[str, str]:
    error = body.get("error")
    nested = error if isinstance(error, dict) else {}
    code = nested.get("code") or nested.get("type") or body.get("code") or body.get("detail")
    detail = (
        nested.get("message")
        or body.get("message")
        or body.get("detail")
        or body.get("msg")
    )
    return _clean(code, _MAX_CODE), _clean(detail, _MAX_DETAIL)


def extract_provider_error(exc: BaseException) -> dict[str, Any] | None:
    """供应商异常 → 白名单载荷；无业务码且无公开原文返回 None。"""
    status = _status_of(exc)
    code, detail = _error_fields(_body_of(exc))
    if not code and not detail:
        return None
    error_type = _STATUS_TYPES.get(status or 0, "invalid_request" if status else "unknown")
    if status is not None and status >= 500:
        error_type = "upstream"
    if code == "BILLING_CALL_REPLAYED":
        # 网关重放守卫拒绝的是同 request_id 的内部重试，不是用户请求参数错误
        error_type = "unknown"
    return {
        "error_type": error_type,
        "provider_code": code,
        "detail": detail,
        "suggestion": _SUGGESTION_BY_TYPE.get(error_type, "retry_later"),
    }


_TERMINAL_WAKE_TYPES: Final[frozenset[str]] = frozenset({
    "authentication", "permission", "upstream",
})
_TERMINAL_WAKE_CODES: Final[frozenset[str]] = frozenset({
    "GATEWAY_CHANNEL_UNAVAILABLE",
    "GATEWAY_UPSTREAM_REJECTED",
    "BILLING_INSUFFICIENT_CREDIT",
    "BILLING_QUOTA_EXCEEDED",
    "BILLING_SUBJECT_SUSPENDED",
    "MODEL_NOT_READY",
})


def blocks_background_wake(payload: dict[str, Any]) -> bool:
    """模型终态不可用（额度/鉴权/渠道）→ 熔断该会话后台唤醒，参考 Codex 终态采样结局。"""
    return (
        str(payload.get("error_type") or "") in _TERMINAL_WAKE_TYPES
        or str(payload.get("provider_code") or "") in _TERMINAL_WAKE_CODES
    )


async def _publish(sink: _Sink, reply_id: str, payload: dict[str, Any]) -> None:
    try:
        await sink.publish({"reply_id": reply_id, **payload})
    except Exception as exc:  # 透传失败不得掩盖供应商原异常
        logger.warning("provider error event dropped: %s", type(exc).__name__)


def report_provider_error(reply_id: str, exc: BaseException) -> None:
    """模型调用异常上报入口（同步、不抛、不阻塞调用方）。"""
    payload = extract_provider_error(exc)
    if payload is None:
        return
    sink = _SINKS.get(reply_id)
    if sink is None:
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    task = loop.create_task(_publish(sink, reply_id, payload))
    _TASKS.add(task)
    task.add_done_callback(_TASKS.discard)


def provider_error_publisher(
    pending: PendingReplyStore,
    bus: MessageBus,
    session_id: str,
    reply_id: str,
    wake_gate: Any = None,
) -> Callable[[dict[str, Any]], Awaitable[None]]:
    """sink 发布实现：终态不可用熔断后台唤醒；再更新轮 monitor 并写官方回放日志。"""

    async def publish(value: dict[str, Any]) -> None:
        if wake_gate is not None and blocks_background_wake(value):
            wake_gate.block(session_id)
        await record_monitor(
            pending, bus, reply_id, lambda monitor: monitor.update(provider_error=value)
        )
        event = CustomEvent(name=EVENT_NAME, value=value)
        dump = event.model_dump(mode="json")
        key = MessageBusKeys.session_events(session_id)
        entry_id = await bus.log_append(
            key, dump, max_len=MessageBusKeys.SESSION_REPLAY_MAX_LEN
        )
        await bus.publish(key, {**dump, "_entry_id": entry_id})

    return publish


class ProviderErrorCapture:
    """模型子类混入：包装官方 ``_call_api``（含流式生成器迭代）。"""

    reply_hint: str = "unattributed"

    async def _call_api(self, *args: Any, **kwargs: Any) -> Any:
        try:
            result = await super()._call_api(*args, **kwargs)  # type: ignore[misc]
        except Exception as exc:
            report_provider_error(self.reply_hint, exc)
            raise
        if inspect.isasyncgen(result):
            return self._wrapped_stream(result)
        return result

    async def _wrapped_stream(
        self, stream: AsyncIterator[Any]
    ) -> AsyncIterator[Any]:
        try:
            async for item in stream:
                yield item
        except Exception as exc:
            report_provider_error(self.reply_hint, exc)
            raise
