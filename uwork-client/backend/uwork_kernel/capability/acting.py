"""on_acting 观测输入规范化（阶段 capability_permission_rebuild R2）。

官方 ``on_acting`` 只收到原始 ``ToolCallBlock``；官方修复发生在
``Toolkit.call_tool`` 内部。本模块只经官方公开 ``check_tool_available`` 取
工具 schema，并用公开 ``json_repair`` 复现最佳努力解析，结果仅供观测/
Skill 归属/资源收集，绝不作为执行参数，也绝不阻断官方 ``next_handler``。
"""

from __future__ import annotations

import json
from typing import Any


async def normalized_tool_arguments(agent: Any, tool_call: Any) -> dict[str, Any] | None:
    """返回可安全用于观测的参数字典；不可得返回 None（调用方继续执行官方工具）。"""
    raw = str(getattr(tool_call, "input", "") or "")
    if not raw.strip():
        return {}
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            return parsed
    except (TypeError, ValueError):
        pass
    try:
        from json_repair import repair_json

        toolkit = getattr(agent, "toolkit", None)
        if toolkit is None:
            return None
        state = getattr(agent, "state", None)
        context = getattr(state, "tool_context", None)
        groups = list(getattr(context, "activated_groups", None) or [])
        tool = await toolkit.check_tool_available(str(tool_call.name), groups)
        repaired = repair_json(
            raw,
            stream_stable=True,
            schema=getattr(tool, "input_schema", None),
            return_objects=True,
        )
    except Exception:
        return None
    return repaired if isinstance(repaired, dict) else None
