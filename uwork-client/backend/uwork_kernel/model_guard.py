"""空正文防线与诊断四道（T-c05；US-CLI-28；§9.5）。

四道防线：

1. 思考是否发生看官方思考块事件（``ThinkingBlock*``），不看请求参数——
   ``on_reply`` 包装事件流记 ``thinking_seen``；
2. 期望关却见思考块 → 记 ``param_ineffective`` 诊断事件（不含正文）；
3. 空正文 → ``EMPTY_ASSISTANT_OUTPUT``（有输出 token 但无文本）/
   ``UPSTREAM_EMPTY``（输出 token≈0）——入流显式错误事件，不当成功；
4. 高风险标记（覆盖层 ``thinking_ineffective_risk``）模型下一轮提示改
   非思考模型或提高输出上限。

纪律：完成原因分型（completed/interrupted/timeout/error）只留痕不断言
错因（§9.5 教训：超时被官方库吞成取消，真实根因不可端侧断言）；仅输出
token≈0 的真偶发允许单次重试（吞没一次 ``ReplyEndEvent`` 官方机制），
思考挤占型（有 token 无文本）不重试——重试必复发。

诊断上送（§9.5 登记契约，形制同审计上送先例）：批量 ``POST
/api/v1/diagnostics/events``，登录态 Bearer＋body=``{device_id, events[]}``；
事件字段白名单＝事件类型/模型/渠道/完成原因分型/时间（REQ-QUALITY-04，
零正文）。服务端端点由云端泳道 T-c06 落；本地测试用假服务断言白名单。
"""

from __future__ import annotations

import time
from collections import deque
from collections.abc import AsyncGenerator, Awaitable, Callable
from typing import Any

import httpx
from agentscope.event import (
    CustomEvent,
    ModelCallEndEvent,
    ReplyEndEvent,
    TextBlockDeltaEvent,
    TextBlockEndEvent,
    TextBlockStartEvent,
    ThinkingBlockDeltaEvent,
    ThinkingBlockEndEvent,
    ThinkingBlockStartEvent,
)
from agentscope.middleware import MiddlewareBase

# 错误码登记（§9.5 防线三）
EMPTY_ASSISTANT_OUTPUT = "EMPTY_ASSISTANT_OUTPUT"
UPSTREAM_EMPTY = "UPSTREAM_EMPTY"

# 诊断事件类型（§9.5：param_ineffective＋空正文两码）
EVENT_PARAM_INEFFECTIVE = "param_ineffective"
EVENT_EMPTY_OUTPUT = "empty_assistant_output"

# 事件字段白名单（REQ-QUALITY-04：任何诊断内容不含正文）
_EVENT_FIELDS = (
    "event_type",
    "model",
    "channel",
    "finished_reason_class",
    "occurred_at",
)

DIAGNOSTICS_PATH = "/api/v1/diagnostics/events"


class DiagnosticsQueue:
    """元数据级诊断事件队列（有界；字段白名单裁剪，零正文）。"""

    def __init__(self, limit: int = 256, clock: Callable[[], float] = time.time):
        self._events: deque[dict[str, Any]] = deque(maxlen=limit)
        self._clock = clock

    def append(
        self,
        event_type: str,
        model: str,
        channel: str,
        finished_reason_class: str,
    ) -> None:
        self._events.append(
            {
                "event_type": event_type,
                "model": model,
                "channel": channel,
                "finished_reason_class": finished_reason_class,
                "occurred_at": self._clock(),
            }
        )

    def drain(self) -> list[dict[str, Any]]:
        events = [
            {key: event[key] for key in _EVENT_FIELDS} for event in self._events
        ]
        self._events.clear()
        return events

    def __len__(self) -> int:
        return len(self._events)


class DiagnosticsUploader:
    """批量上送（形制同审计上送：Bearer＋device_id＋events[]）。

    Bearer 由 ``authorization_provider`` 提供（主进程 spawn 注入
    ``UWORK_KERNEL_BEARER``——内核不持有账号凭据）；设备一致校验的
    device_id 取自 device.json（§7.14）。失败保留事件（下次再送）。
    """

    def __init__(
        self,
        queue: DiagnosticsQueue,
        server_url: str,
        device_id: Callable[[], str | None],
        authorization: Callable[[], str | None],
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._queue = queue
        self._client = httpx.AsyncClient(
            base_url=server_url, trust_env=False, transport=transport
        )
        self._device_id = device_id
        self._authorization = authorization

    async def flush(self) -> dict[str, int]:
        events = self._queue.drain()
        if not events:
            return {"sent": 0, "kept": 0}
        device_id = self._device_id()
        token = self._authorization()
        if device_id is None or token is None:
            # 无登录态/设备身份：保留待下次（不静默丢）
            for event in events:
                self._queue.append(
                    event["event_type"],
                    event["model"],
                    event["channel"],
                    event["finished_reason_class"],
                )
            return {"sent": 0, "kept": len(events)}
        headers = {"Authorization": token if " " in token else f"Bearer {token}"}
        try:
            response = await self._client.post(
                DIAGNOSTICS_PATH,
                json={"device_id": device_id, "events": events},
                headers=headers,
            )
        except httpx.HTTPError:
            for event in events:
                self._queue.append(
                    event["event_type"],
                    event["model"],
                    event["channel"],
                    event["finished_reason_class"],
                )
            return {"sent": 0, "kept": len(events)}
        if response.status_code // 100 == 2:
            return {"sent": len(events), "kept": 0}
        for event in events:
            self._queue.append(
                event["event_type"],
                event["model"],
                event["channel"],
                event["finished_reason_class"],
            )
        return {"sent": 0, "kept": len(events)}


def classify_finished(reply_reason: str | None, error_type: str | None) -> str:
    """完成原因分型（completed/interrupted/timeout/error）——只留痕不断言错因。

    ``timeout`` 分型来自官方 ``ErrorInfo.type == connection``（网络错误/超时
    无 HTTP 状态——超时被吞成取消的真实根因形态只可观测到此处为止）。
    """
    reason = str(reply_reason or "")
    if reason == "completed":
        return "completed"
    if reason == "interrupted":
        return "interrupted"
    if error_type == "connection":
        return "timeout"
    return "error"


class _RoundObservation:
    """一轮回复的可观测信号（防线一的采集面）。"""

    def __init__(self) -> None:
        self.thinking_seen = False
        self.text_seen = False
        self.output_tokens = 0
        self.reply_reason: str | None = None
        self.error_type: str | None = None

    def observe(self, event: Any) -> None:
        if isinstance(
            event,
            (ThinkingBlockStartEvent, ThinkingBlockDeltaEvent, ThinkingBlockEndEvent),
        ):
            self.thinking_seen = True
        elif isinstance(
            event, (TextBlockStartEvent, TextBlockDeltaEvent, TextBlockEndEvent)
        ):
            self.text_seen = True
        elif isinstance(event, ModelCallEndEvent):
            self.output_tokens += event.output_tokens
        elif isinstance(event, ReplyEndEvent):
            self.reply_reason = str(event.finished_reason)
            if event.error is not None:
                self.error_type = str(getattr(event.error, "type", "") or "")


class ModelGuardMiddleware(MiddlewareBase):
    """四道防线载体（on_reply 包装事件流；吞没一次 ReplyEndEvent＝单次重试）。"""

    def __init__(
        self,
        model_meta: Callable[[Any], dict[str, Any]],
        sink: DiagnosticsQueue,
    ) -> None:
        self._model_meta = model_meta
        self._sink = sink

    async def on_reply(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[[], AsyncGenerator[Any, None]],
    ) -> AsyncGenerator[Any, None]:
        meta = self._model_meta(agent)
        expected_thinking: bool | None = meta.get("expected_thinking")
        risk_flag = bool(meta.get("thinking_ineffective_risk", False))
        observation = _RoundObservation()
        retried = False

        async for event in next_handler():
            observation.observe(event)
            if isinstance(event, ReplyEndEvent):
                # 防线三判定：空正文不当成功
                verdict = self._judge(observation)
                if verdict == UPSTREAM_EMPTY and not retried:
                    # 真偶发（输出 token≈0）允许单次重试：吞没本事件＝官方
                    # 机制强制再来一轮推理；思考挤占型不走此分支（必复发）
                    retried = True
                    yield CustomEvent(
                        name="assistant_output_retry",
                        value={"code": UPSTREAM_EMPTY, "attempt": 2},
                    )
                    observation = _RoundObservation()
                    continue
                for product_event in self._product_events(
                    verdict, observation, expected_thinking, risk_flag, meta
                ):
                    yield product_event
                yield event
            else:
                yield event

    def _judge(self, observation: _RoundObservation) -> str | None:
        if observation.text_seen:
            return None
        if observation.output_tokens > 0:
            return EMPTY_ASSISTANT_OUTPUT
        return UPSTREAM_EMPTY

    def _product_events(
        self,
        verdict: str | None,
        observation: _RoundObservation,
        expected_thinking: bool | None,
        risk_flag: bool,
        meta: dict[str, Any],
    ) -> list[CustomEvent]:
        model = str(meta.get("model", ""))
        channel = str(meta.get("channel", ""))
        finished_class = classify_finished(
            observation.reply_reason, observation.error_type
        )
        events: list[CustomEvent] = []
        # 防线二：期望关却见思考块 → param_ineffective（不含正文）
        if expected_thinking is False and observation.thinking_seen:
            self._sink.append(
                EVENT_PARAM_INEFFECTIVE, model, channel, finished_class
            )
            events.append(
                CustomEvent(
                    name="param_ineffective",
                    value={
                        "detail": "已请求关闭思考但收到思考块：参数可能未生效",
                    },
                )
            )
        # 防线三：空正文两码（不当成功）
        if verdict == EMPTY_ASSISTANT_OUTPUT:
            self._sink.append(EVENT_EMPTY_OUTPUT, model, channel, finished_class)
            events.append(
                CustomEvent(
                    name="assistant_output_rejected",
                    value={
                        "code": EMPTY_ASSISTANT_OUTPUT,
                        "detail": "模型有输出 token 但无正文：本轮不作为成功回复",
                    },
                )
            )
        elif verdict == UPSTREAM_EMPTY:
            self._sink.append(EVENT_EMPTY_OUTPUT, model, channel, finished_class)
            events.append(
                CustomEvent(
                    name="assistant_output_rejected",
                    value={
                        "code": UPSTREAM_EMPTY,
                        "detail": "上游空回复（输出 token≈0）：已单次重试仍为空",
                    },
                )
            )
        # 防线四：高风险标记下一轮提示（改非思考模型/提高输出上限）
        if risk_flag and (verdict is not None or observation.thinking_seen):
            events.append(
                CustomEvent(
                    name="thinking_ineffective_risk",
                    value={
                        "detail": "该模型标记为思考参数高风险：建议改用非思考模型或提高输出上限",
                    },
                )
            )
        return events


def build_model_guard_middleware_factory(
    sink: DiagnosticsQueue,
    model_meta: Callable[[str], dict[str, Any]],
) -> Callable[[str, str, str], Awaitable[list[MiddlewareBase]]]:
    """``extra_agent_middlewares`` 工厂（与偏好中间件同点挂接，§8.7 先例）。

    ``model_meta(model_name)`` 供给期望思考态/风险位/渠道（T-c02 偏好存储＋
    T-c03 覆盖层缓存的运行时视图）；中间件自 ``agent.model`` 取模型名。
    """
    async def factory(
        user_id: str, agent_id: str, session_id: str
    ) -> list[MiddlewareBase]:
        return [
            ModelGuardMiddleware(
                lambda agent: model_meta(getattr(agent.model, "model", "")),
                sink,
            )
        ]

    return factory
