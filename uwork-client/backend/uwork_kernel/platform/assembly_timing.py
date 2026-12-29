"""官方装配 1–6 步可观测打点（设计 §8.17.8）。

官方 run 路径只暴露有限的公开扩展点：`/chat/` 受理（sent）、工作区解析
（官方步骤 1 末）、调用方中间件工厂（步骤 2）、额外工具工厂（步骤 3）、
模型构造（步骤 4）、Agent 构造（步骤 5）、REPLY_START（步骤 7 起点）。
本模块以这些边界切分 S1–S6；S1 含队列等待，S2/S3 含相邻步骤尾部，
均为**可观测边界**而非官方逐行打点。总时长＝REPLY_START－sent，六段之和
与总时长一致；未观测到的边界不伪造。
"""

from __future__ import annotations

import logging
import time
from contextvars import ContextVar
from typing import Any

from agentscope.agent import Agent

from uwork_kernel.platform.environment import build_injection_config

_LOGGER = logging.getLogger("uwork_kernel.platform.assembly_timing")
_session: ContextVar[str | None] = ContextVar("assembly_session", default=None)
_marks: dict[str, dict[str, float]] = {}
_SEGMENTS = (
    ("S1", "1", "sent", "workspace"),
    ("S2", "2", "workspace", "factory"),
    ("S3", "3", "factory", "tools"),
    ("S4", "4", "tools", "model"),
    ("S5", "5", "s5_start", "s5_end"),
    ("S6", "6", "s5_end", "reply_start"),
)


def bind_assembly_session(session_id: str) -> None:
    _session.set(session_id)


def mark_assembly(name: str, session_id: str | None = None) -> None:
    """记录唯一边界（同轮同名只取首次）；无 sent 前置的预热调用忽略。"""
    sid = session_id or _session.get()
    if not sid:
        return
    if name == "sent":
        _marks[sid] = {"sent": time.monotonic()}
        return
    marks = _marks.get(sid)
    if marks is None or "sent" not in marks:
        return
    marks.setdefault(name, time.monotonic())


def consume_segments(session_id: str) -> dict[str, Any] | None:
    """消费本轮打点并生成 monitor.assembly；缺 REPLY_START 不生成。"""
    marks = _marks.pop(session_id, None)
    if not marks or "sent" not in marks or "reply_start" not in marks:
        return None
    segments: list[dict[str, Any]] = []
    for key, step, start_name, end_name in _SEGMENTS:
        start, end = marks.get(start_name), marks.get(end_name)
        if start is None or end is None:
            continue
        segments.append({
            "step": step,
            "key": key,
            "duration_ms": round(max(end - start, 0.0) * 1000, 1),
        })
    if len(segments) != len(_SEGMENTS):
        return None  # 打点不完整（如测试替身/被中断路径）：不写半截形状
    total_ms = round(max(marks["reply_start"] - marks["sent"], 0.0) * 1000, 1)
    return {"segments": segments, "total_ms": total_ms}


SCHEDULE_TOOL_GROUP = "schedule_tools"


def drop_official_schedule_tools(toolkit: Any) -> None:
    """移除官方 schedule_tools 工具组（§10.1：定时任务不经官方调度工具创建）。

    就地改写 tool_groups：官方元工具 ResetTools 持同一列表引用并按它动态生成入参，
    重新绑定会让该组继续出现在元工具入参里。形状不符即抛错，避免静默放行官方调度工具。
    """
    if toolkit is None:
        return
    groups = getattr(toolkit, "tool_groups", None)
    if not isinstance(groups, list):
        raise RuntimeError("官方 Toolkit 形状变化：无法过滤 schedule_tools 工具组")
    groups[:] = [
        group for group in groups
        if getattr(group, "name", None) != SCHEDULE_TOOL_GROUP
    ]


class TracedAgent(Agent):
    """默认 Agent 的同构子类：记录官方步骤 5 边界，并挂内核环境事实注入。"""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        mark_assembly("s5_start")
        # 官方 ChatService 每轮构造 Agent 且不传 injection_config；此处是唯一接缝，
        # 主 Agent 与子 Agent 同一路径，故环境事实不会漏到子 Agent。
        kwargs["injection_config"] = build_injection_config()
        # 官方 toolkit 以关键字传入；位置形态（Agent 第 4 参）同样过滤
        drop_official_schedule_tools(kwargs.get("toolkit", args[3] if len(args) > 3 else None))
        super().__init__(*args, **kwargs)
        mark_assembly("s5_end")