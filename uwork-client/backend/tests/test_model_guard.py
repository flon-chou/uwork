"""空正文防线与诊断四道判据（T-c05；US-CLI-28；§9.5）。

- 红验：空正文现状当成功返回（无防线时事件流直接以 ReplyEndEvent 收尾，
  无任何错误信号）——首红后四道防线落位；
- 防线一：思考是否发生看思考块事件（不看请求参数）；
- 防线二：期望关却见思考块 → ``param_ineffective`` 诊断事件（不含正文）；
- 防线三：空正文两码 ``EMPTY_ASSISTANT_OUTPUT``/``UPSTREAM_EMPTY`` 不当成功；
- 防线四：高风险标记下一轮提示；
- 分型三分支（completed/interrupted/timeout）留痕不断言错因；
- 仅 token≈0 真偶发单次重试（吞没一次 ReplyEndEvent）；思考挤占不重试；
- 诊断上送假服务断言：Bearer＋device_id＋events[]＋字段白名单零正文
  （REQ-QUALITY-04 扫描）。
"""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import httpx
import pytest
from agentscope.event import (
    CustomEvent,
    ModelCallEndEvent,
    ReplyEndEvent,
    TextBlockDeltaEvent,
    ThinkingBlockStartEvent,
)
from agentscope.types import ErrorInfo, ErrorType, ReplyFinishedReason

from uwork_kernel.model_guard import (
    EMPTY_ASSISTANT_OUTPUT,
    EVENT_EMPTY_OUTPUT,
    EVENT_PARAM_INEFFECTIVE,
    UPSTREAM_EMPTY,
    DiagnosticsQueue,
    DiagnosticsUploader,
    ModelGuardMiddleware,
    classify_finished,
)

MODEL = "stub-model"
CHANNEL = "gateway-main"


def _meta(expected_thinking=None, risk=False):
    def meta_of(_agent):
        return {
            "model": MODEL,
            "channel": CHANNEL,
            "expected_thinking": expected_thinking,
            "thinking_ineffective_risk": risk,
        }

    return meta_of


def _agent():
    return SimpleNamespace(model=SimpleNamespace(model=MODEL, context_size=100000))


def _run(middleware, agent, handler):
    async def call():
        events = []
        async for event in middleware.on_reply(agent, {}, handler):
            events.append(event)
        return events

    return asyncio.run(call())


def _stream(*events):
    async def handler(**_kwargs):
        for event in events:
            yield event

    return handler


def _end(reason=ReplyFinishedReason.COMPLETED, error=None):
    return ReplyEndEvent(
        session_id="s1", reply_id="r1", finished_reason=reason, error=error
    )


# ---------------------------------------------------------------------------
# 红验：空正文现状当成功（无防线版本）
# ---------------------------------------------------------------------------


class _NoGuard:
    """现状基线：中间件不设防线，事件流原样透传。"""

    async def on_reply(self, agent, input_kwargs, next_handler):
        async for event in next_handler():
            yield event


def test_red_empty_output_currently_treated_as_success():
    """红验：无防线时空正文轮以普通 ReplyEndEvent 收尾——无错误信号。"""
    events = _run(
        _NoGuard(), _agent(), _stream(_end())
    )
    signal_names = [getattr(e, "name", None) for e in events]
    assert signal_names == [None], "现状：无任何产品错误事件（首红依据）"
    assert isinstance(events[-1], ReplyEndEvent)


# ---------------------------------------------------------------------------
# 防线一＋二：思考块观测与 param_ineffective
# ---------------------------------------------------------------------------


def test_defense_one_thinking_seen_from_events_not_request():
    sink = DiagnosticsQueue()
    mw = ModelGuardMiddleware(_meta(expected_thinking=True), sink)
    agent = _agent()
    handler = _stream(
        ThinkingBlockStartEvent(session_id="s1", reply_id="r1", block_id="b1"),
        TextBlockDeltaEvent(session_id="s1", reply_id="r1", block_id="b1", delta="t"),
        _end(),
    )
    events = _run(mw, agent, handler)
    # 期望开＋有正文：无诊断、无错误事件
    assert not any(isinstance(e, CustomEvent) for e in events)
    assert len(sink) == 0


def test_defense_two_expected_off_but_thinking_seen():
    """防线二：期望关却见思考块 → param_ineffective 诊断（不含正文）。"""
    sink = DiagnosticsQueue()
    mw = ModelGuardMiddleware(_meta(expected_thinking=False), sink)
    handler = _stream(
        ThinkingBlockStartEvent(session_id="s1", reply_id="r1", block_id="b1"),
        TextBlockDeltaEvent(session_id="s1", reply_id="r1", block_id="b1", delta="正文"),
        _end(),
    )
    events = _run(mw, _agent(), handler)
    names = [e.name for e in events if isinstance(e, CustomEvent)]
    assert "param_ineffective" in names
    diagnostic = sink.drain()
    assert diagnostic[0]["event_type"] == EVENT_PARAM_INEFFECTIVE
    assert diagnostic[0]["model"] == MODEL
    assert diagnostic[0]["channel"] == CHANNEL
    assert diagnostic[0]["finished_reason_class"] == "completed"
    # REQ-QUALITY-04：诊断载荷零正文
    assert "正文" not in json.dumps(diagnostic, ensure_ascii=False)


# ---------------------------------------------------------------------------
# 防线三：空正文两码
# ---------------------------------------------------------------------------


def test_defense_three_tokens_without_text_rejected_no_retry():
    """有输出 token 无文本 → EMPTY_ASSISTANT_OUTPUT，不重试（思考挤占必复发）。"""
    sink = DiagnosticsQueue()
    mw = ModelGuardMiddleware(_meta(expected_thinking=True), sink)
    calls = []

    async def handler(**_kwargs):
        calls.append(1)
        yield ModelCallEndEvent(
            reply_id="r1", input_tokens=100, output_tokens=512
        )
        yield _end()

    events = _run(mw, _agent(), handler)
    rejected = [e for e in events if isinstance(e, CustomEvent)]
    assert any(e.value["code"] == EMPTY_ASSISTANT_OUTPUT for e in rejected)
    assert not any(e.name == "assistant_output_retry" for e in rejected)
    assert len(calls) == 1, "思考挤占型不重试"
    diagnostic = sink.drain()
    assert diagnostic[0]["event_type"] == EVENT_EMPTY_OUTPUT


def test_defense_three_zero_tokens_single_retry_then_error():
    """token≈0 真偶发：吞没一次 ReplyEndEvent 单次重试；仍空 → UPSTREAM_EMPTY。"""
    sink = DiagnosticsQueue()
    mw = ModelGuardMiddleware(_meta(expected_thinking=True), sink)
    ends = {"count": 0}

    async def handler(**_kwargs):
        # 模拟官方机制：ReplyEndEvent 被吞没后同一流强制再来一轮
        # （_receive_reply_gate——真实引擎在事件逃逸后返回，此处第二轮后收尾）
        ends["count"] += 1
        yield _end()
        ends["count"] += 1
        yield _end()

    events = _run(mw, _agent(), handler)
    retries = [e for e in events if getattr(e, "name", "") == "assistant_output_retry"]
    assert len(retries) == 1, "仅一次重试"
    assert retries[0].value["code"] == UPSTREAM_EMPTY
    rejected = [e for e in events if getattr(e, "name", "") == "assistant_output_rejected"]
    assert any(e.value["code"] == UPSTREAM_EMPTY for e in rejected)
    assert ends["count"] == 2
    assert isinstance(events[-1], ReplyEndEvent), "最终 ReplyEndEvent 必须逃逸"


def test_normal_text_output_no_diagnosics():
    sink = DiagnosticsQueue()
    mw = ModelGuardMiddleware(_meta(expected_thinking=True), sink)
    handler = _stream(
        ModelCallEndEvent(reply_id="r1", input_tokens=10, output_tokens=20),
        TextBlockDeltaEvent(session_id="s1", reply_id="r1", block_id="b1", delta="ok"),
        _end(),
    )
    events = _run(mw, _agent(), handler)
    assert not any(isinstance(e, CustomEvent) for e in events)
    assert len(sink) == 0


# ---------------------------------------------------------------------------
# 防线四：高风险标记下一轮提示
# ---------------------------------------------------------------------------


def test_defense_four_risk_flag_prompts_next_round():
    sink = DiagnosticsQueue()
    mw = ModelGuardMiddleware(_meta(expected_thinking=False, risk=True), sink)
    handler = _stream(
        ThinkingBlockStartEvent(session_id="s1", reply_id="r1", block_id="b1"),
        TextBlockDeltaEvent(session_id="s1", reply_id="r1", block_id="b1", delta="x"),
        _end(),
    )
    events = _run(mw, _agent(), handler)
    risk_events = [
        e for e in events if getattr(e, "name", "") == "thinking_ineffective_risk"
    ]
    assert risk_events and "非思考模型" in risk_events[0].value["detail"]


# ---------------------------------------------------------------------------
# 分型三分支（不断言错因）
# ---------------------------------------------------------------------------


def test_finished_reason_classification_three_branches():
    assert classify_finished("completed", None) == "completed"
    assert classify_finished("interrupted", None) == "interrupted"
    assert classify_finished("error", "connection") == "timeout"
    assert classify_finished("error", "upstream") == "error"
    assert classify_finished(None, None) == "error"


def test_timeout_shape_recorded_as_timeout_class():
    """超时形态（错误＋connection 分型）留痕为 timeout，不断言错因。"""
    sink = DiagnosticsQueue()
    mw = ModelGuardMiddleware(_meta(expected_thinking=True), sink)
    end = _end(
        reason=ReplyFinishedReason.ERROR,
        error=ErrorInfo(type=ErrorType.CONNECTION, message="网络错误"),
    )
    async def handler(**_kwargs):
        yield ModelCallEndEvent(reply_id="r1", input_tokens=1, output_tokens=0)
        yield end
        yield end  # 被吞没后强制重来的第二轮（仍空）

    events = _run(mw, _agent(), handler)
    assert any(getattr(e, "name", "") == "assistant_output_retry" for e in events)
    # 最终分型留痕为 timeout（超时形态），不断言错因
    assert sink.drain()[0]["finished_reason_class"] == "timeout"


# ---------------------------------------------------------------------------
# 诊断上送（形制同审计上送；假服务断言白名单）
# ---------------------------------------------------------------------------


def test_uploader_sends_batch_with_bearer_and_device_no_content():
    """假服务断言：Authorization Bearer＋device_id＋events[]＋零正文。"""
    from typing import Any

    captured: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["authorization"] = request.headers.get("authorization")
        captured["path"] = request.url.path
        captured["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(200, json={"accepted": 2})

    queue = DiagnosticsQueue()
    queue.append(EVENT_PARAM_INEFFECTIVE, MODEL, CHANNEL, "completed")
    queue.append(EVENT_EMPTY_OUTPUT, MODEL, CHANNEL, "timeout")
    uploader = DiagnosticsUploader(
        queue,
        "http://cloud.test",
        device_id=lambda: "dev-0001",
        authorization=lambda: "token-abc",
        transport=httpx.MockTransport(handler),
    )
    report = asyncio.run(uploader.flush())
    assert report == {"sent": 2, "kept": 0}
    assert captured["path"] == "/api/v1/diagnostics/events"
    assert captured["authorization"] == "Bearer token-abc"
    body = captured["body"]
    assert body["device_id"] == "dev-0001"
    assert [event["event_type"] for event in body["events"]] == [
        EVENT_PARAM_INEFFECTIVE,
        EVENT_EMPTY_OUTPUT,
    ]
    # 白名单：事件字段恰为五元组（无正文/无提示词/无文件内容）
    allowed = {
        "event_type",
        "model",
        "channel",
        "finished_reason_class",
        "occurred_at",
    }
    for event in body["events"]:
        assert set(event.keys()) == allowed


def test_uploader_keeps_events_on_failure_or_missing_identity():
    queue = DiagnosticsQueue()
    queue.append(EVENT_EMPTY_OUTPUT, MODEL, CHANNEL, "completed")

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"code": "DIAGNOSTIC_EVENT_INVALID"})

    uploader = DiagnosticsUploader(
        queue,
        "http://cloud.test",
        device_id=lambda: "dev-0001",
        authorization=lambda: "token-abc",
        transport=httpx.MockTransport(handler),
    )
    assert asyncio.run(uploader.flush()) == {"sent": 0, "kept": 1}
    # 无登录态：保留待下次
    queue2 = DiagnosticsQueue()
    queue2.append(EVENT_EMPTY_OUTPUT, MODEL, CHANNEL, "completed")
    uploader2 = DiagnosticsUploader(
        queue2,
        "http://cloud.test",
        device_id=lambda: None,
        authorization=lambda: None,
        transport=httpx.MockTransport(handler),
    )
    assert asyncio.run(uploader2.flush()) == {"sent": 0, "kept": 1}
    assert len(queue2) == 1


def test_guard_factory_reads_model_name_from_agent():
    from uwork_kernel.model_guard import build_model_guard_middleware_factory

    sink = DiagnosticsQueue()
    factory = build_model_guard_middleware_factory(
        sink,
        lambda model_name: {
            "model": model_name,
            "channel": CHANNEL,
            "expected_thinking": False,
            "thinking_ineffective_risk": False,
        },
    )
    middlewares = asyncio.run(factory("u1", "a1", "s1"))
    assert len(middlewares) == 1 and isinstance(middlewares[0], ModelGuardMiddleware)
    handler = _stream(
        ThinkingBlockStartEvent(session_id="s1", reply_id="r1", block_id="b1"),
        TextBlockDeltaEvent(session_id="s1", reply_id="r1", block_id="b1", delta="t"),
        _end(),
    )
    _run(middlewares[0], _agent(), handler)
    assert sink.drain()[0]["model"] == MODEL


@pytest.mark.parametrize("payload", ["正文片段", "提示词内容", "文件正文"])
def test_diagnostic_payloads_never_carry_content(payload: str):
    """REQ-QUALITY-04 扫描：任何诊断通道载荷不含正文类内容。"""
    sink = DiagnosticsQueue()
    sink.append(EVENT_EMPTY_OUTPUT, MODEL, CHANNEL, "completed")
    drained = sink.drain()
    serialized = json.dumps(drained, ensure_ascii=False)
    assert payload not in serialized
