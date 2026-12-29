"""计划人读回显（§10.2）：界面唯一显示来源，不出现时间表达式与字段名。

无法人读的形态一律拒绝（AUTOMATION_SCHEDULE_INVALID），避免界面退化成展示原始设置。
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any

from tzlocal import get_localzone

from uwork_kernel.automation.errors import (
    AUTOMATION_SCHEDULE_INVALID,
    AutomationError,
)
from uwork_kernel.automation.schedule import parse_moment

_WEEKDAY_NAMES = {
    "0": "日",
    "7": "日",
    "1": "一",
    "2": "二",
    "3": "三",
    "4": "四",
    "5": "五",
    "6": "六",
    "sun": "日",
    "mon": "一",
    "tue": "二",
    "wed": "三",
    "thu": "四",
    "fri": "五",
    "sat": "六",
}
_WORKDAYS = ("1-5", "mon-fri")
_SINGLE = re.compile(r"\d+|[a-zA-Z]{3}")


def _invalid() -> AutomationError:
    return AutomationError(AUTOMATION_SCHEDULE_INVALID, "运行时间设置无效")


def schedule_text(schedule: Mapping[str, Any]) -> str:
    """三型计划 → 界面人读文案（§10.2）。"""
    kind = schedule.get("type")
    if kind == "once":
        return _once_text(str(schedule.get("at", "")))
    if kind == "interval":
        return _interval_text(schedule.get("every_seconds"))
    if kind == "calendar":
        return _calendar_text(str(schedule.get("cron", "")))
    raise _invalid()


def _once_text(at: str) -> str:
    if not at:
        raise _invalid()
    moment = parse_moment(at).astimezone(get_localzone())
    return f"{moment.year}年{moment.month}月{moment.day}日 {moment:%H:%M}（仅一次）"


def _interval_text(every_seconds: object) -> str:
    if (
        isinstance(every_seconds, bool)
        or not isinstance(every_seconds, int)
        or every_seconds <= 0
    ):
        raise _invalid()
    for unit, size in (("天", 86400), ("小时", 3600), ("分钟", 60)):
        if every_seconds % size == 0:
            return f"每隔 {every_seconds // size} {unit}"
    return f"每隔 {every_seconds} 秒"


def _calendar_text(cron: str) -> str:
    fields = cron.split()
    if len(fields) != 5:
        raise _invalid()
    minute, hour, day, month, weekday = fields
    return f"{_date_text(day, month, weekday)} {_time_text(hour, minute)}"


def _date_text(day: str, month: str, weekday: str) -> str:
    if month == "*" and day == "*":
        if weekday == "*":
            return "每天"
        if weekday.lower() in _WORKDAYS:
            return "工作日"
        if _SINGLE.fullmatch(weekday):
            return f"每周{_weekday_name(weekday)}"
    if month == "*" and weekday == "*" and _SINGLE.fullmatch(day):
        return f"每月{_require_number(day, 1, 31)}日"
    parts: list[str] = []
    if month != "*":
        parts.append(_numbers_text(month, "月", 1, 12, step_unit="个月"))
    if day != "*":
        parts.append(_numbers_text(day, "日", 1, 31, step_unit="天", prefix="每月"))
    elif weekday == "*":
        parts.append("每天")
    if weekday != "*":
        parts.append("每周" + _weekday_field_text(weekday))
    text = "，".join(part for part in parts if part)
    if not text:
        raise _invalid()
    return text


def _time_text(hour: str, minute: str) -> str:
    if _SINGLE.fullmatch(hour) and _SINGLE.fullmatch(minute):
        return f"{_require_number(hour, 0, 23):02d}:{_require_number(minute, 0, 59):02d}"
    if hour == "*" and minute == "*":
        return "每分钟"
    parts = [
        "每小时" if hour == "*" else _numbers_text(hour, "点", 0, 23, step_unit="小时"),
        "每分钟"
        if minute == "*"
        else _numbers_text(minute, "分", 0, 59, step_unit="分钟"),
    ]
    return "，".join(part for part in parts if part)


def _require_number(text: str, low: int, high: int) -> int:
    if not text.isdigit() or not low <= int(text) <= high:
        raise _invalid()
    return int(text)


def _numbers_text(
    field: str,
    unit: str,
    low: int,
    high: int,
    *,
    step_unit: str,
    prefix: str = "",
) -> str:
    """数字列表/范围/步长的人读组合（不含字段名与表达式符号）。"""
    pieces: list[str] = []
    valued = False
    for piece in field.split(","):
        body, slash, step = piece.partition("/")
        if slash:
            _require_number(step, 1, high)
        if body == "*":
            text = ""
        elif "-" in body:
            valued = True
            start, _, end = body.partition("-")
            text = f"{_require_number(start, low, high)}至{_require_number(end, low, high)}{unit}"
        else:
            valued = True
            text = f"{_require_number(body, low, high)}{unit}"
        if slash:
            step_text = f"每隔{int(step)}{step_unit}"
            text = f"{text}{step_text}" if text else step_text
        if text:
            pieces.append(text)
    if not pieces:
        raise _invalid()
    text = "、".join(pieces)
    return f"{prefix}{text}" if valued and prefix else text


def _weekday_field_text(field: str) -> str:
    pieces: list[str] = []
    for piece in field.split(","):
        body, slash, step = piece.partition("/")
        if slash:
            _require_number(step, 1, 7)
        if body == "*":
            text = ""
        elif "-" in body:
            start, _, end = body.partition("-")
            text = f"{_weekday_name(start)}至{_weekday_name(end)}"
        else:
            text = _weekday_name(body)
        if slash:
            text = f"{text}每隔{int(step)}天" if text else f"每隔{int(step)}天"
        if text:
            pieces.append(text)
    if not pieces:
        raise _invalid()
    return "、".join(pieces)


def _weekday_name(token: str) -> str:
    name = _WEEKDAY_NAMES.get(token.strip().lower())
    if name is None:
        raise _invalid()
    return name
