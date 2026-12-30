"""对账窗口内连续触发点段的批量求法（§10.6）。

间隔型按锚点等比序列以序号算术求段，日历型按触发器逐日跳转并复用常量偏移日模板；
全部触发点仍由 APScheduler 触发器计算，不自研时间解析，超大窗口下不逐点枚举。
"""

from __future__ import annotations

from bisect import bisect_left, bisect_right
from collections.abc import Mapping, Sequence
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from apscheduler.triggers.cron import CronTrigger

from uwork_kernel.automation.schedule import (
    _as_utc,
    _calendar_trigger,
    _first_cron_fire_after,
    resolve_timezone,
)

# 连续触发点段：(首点, 末点, 次数)
Run = tuple[datetime, datetime, int]
_US = timedelta(microseconds=1)
_DAY = timedelta(hours=24)


def _delta_us(later: datetime, earlier: datetime) -> int:
    return (later - earlier) // _US


def _point_at(day_start: datetime, offset_us: int) -> datetime:
    return day_start + timedelta(microseconds=offset_us)


def interval_runs(
    schedule: Mapping[str, Any],
    effective_at: datetime,
    since: datetime,
    until: datetime,
    excluded: Sequence[tuple[datetime, datetime]],
) -> list[Run]:
    """间隔型 (since, until] 内的连续触发点段，扣除 excluded 闭区间。

    触发点是锚点等间隔序列，按序号算术求段，不逐点枚举（与窗口长度无关）。
    """
    anchor = _as_utc(effective_at)
    since = _as_utc(since)
    until = _as_utc(until)
    step_us = int(schedule["every_seconds"]) * 1_000_000
    if until < anchor:
        return []
    first_index = 0 if anchor > since else _delta_us(since, anchor) // step_us + 1
    last_index = _delta_us(until, anchor) // step_us
    if first_index > last_index:
        return []
    blocked: list[tuple[int, int]] = []
    for start, end in excluded:
        start = _as_utc(start)
        end = _as_utc(end)
        if end < anchor:
            continue
        low = (
            0
            if start <= anchor
            else (_delta_us(start, anchor) + step_us - 1) // step_us
        )
        high = _delta_us(end, anchor) // step_us
        low = max(low, first_index)
        high = min(high, last_index)
        if low <= high:
            blocked.append((low, high))
    blocked.sort()

    def moment(index: int) -> datetime:
        return anchor + timedelta(microseconds=step_us * index)

    runs: list[Run] = []
    cursor = first_index
    for low, high in blocked:
        if high < cursor:
            continue
        if low > cursor:
            runs.append((moment(cursor), moment(low - 1), low - cursor))
        cursor = max(cursor, high + 1)
        if cursor > last_index:
            break
    if cursor <= last_index:
        runs.append((moment(cursor), moment(last_index), last_index - cursor + 1))
    return runs


def _merge_excluded(
    excluded: Sequence[tuple[datetime, datetime]],
) -> list[tuple[datetime, datetime]]:
    merged: list[tuple[datetime, datetime]] = []
    for start, end in sorted(
        (_as_utc(start), _as_utc(end)) for start, end in excluded
    ):
        if start > end:
            continue
        if merged and start <= merged[-1][1]:
            if end > merged[-1][1]:
                merged[-1] = (merged[-1][0], end)
        else:
            merged.append((start, end))
    return merged


def _day_bounds(day: date, zone: ZoneInfo) -> tuple[datetime, datetime, bool]:
    """本地日期对应的 UTC 起止与是否整日常量偏移（无夏令时切换）。"""
    following = day + timedelta(days=1)
    start_local = datetime(day.year, day.month, day.day, tzinfo=zone)
    end_local = datetime(following.year, following.month, following.day, tzinfo=zone)
    start_utc = start_local.astimezone(UTC)
    end_utc = end_local.astimezone(UTC)
    start_zone = start_utc.astimezone(zone)
    last_zone = (end_utc - _US).astimezone(zone)
    constant = (
        end_utc - start_utc == _DAY
        and start_zone.date() == day
        and start_zone.utcoffset() == last_zone.utcoffset()
    )
    return start_utc, end_utc, constant


def _next_fire(trigger: CronTrigger, moment: datetime) -> datetime | None:
    """严格晚于 moment 的下一个触发点；入参须保留触发器时区（含 fold）。"""
    return trigger.get_next_fire_time(moment, moment)


def _day_pattern(
    trigger: CronTrigger, start_utc: datetime, day: date, zone: ZoneInfo
) -> tuple[int, ...]:
    """常量偏移日的日内触发点相对本地零点的微秒偏移（同一计划每日相同）。"""
    offsets: list[int] = []
    moment = trigger.get_next_fire_time(None, start_utc)
    while moment is not None:
        point = _as_utc(moment)
        if point.astimezone(zone).date() != day:
            break
        offsets.append(_delta_us(point, start_utc))
        moment = trigger.get_next_fire_time(moment, moment)
    return tuple(offsets)


def calendar_runs(
    schedule: Mapping[str, Any],
    effective_at: datetime,
    since: datetime,
    until: datetime,
    excluded: Sequence[tuple[datetime, datetime]],
) -> list[Run]:
    """日历型 (since, until] 内的连续触发点段，扣除 excluded 闭区间。

    匹配日由触发器逐日跳转得到；常量偏移日复用同一日内触发点模板（O(匹配日数)），
    只有夏令时切换日逐点枚举。触发点仍全部由 APScheduler 触发器计算，不自行解析时间。
    """
    since = _as_utc(since)
    until = _as_utc(until)
    if until <= since:
        return []
    zone = resolve_timezone(schedule.get("timezone"))
    trigger = _calendar_trigger(schedule)
    merged = _merge_excluded(excluded)
    starts = [start for start, _ in merged]
    ends = [end for _, end in merged]

    runs: list[Run] = []
    current: Run | None = None
    blocked_since_current = False

    def add_block(first: datetime, last: datetime, count: int) -> None:
        nonlocal current, blocked_since_current
        if count <= 0:
            return
        if current is not None and not blocked_since_current:
            current = (current[0], last, current[2] + count)
        else:
            if current is not None:
                runs.append(current)
            current = (first, last, count)
        blocked_since_current = False

    def is_excluded(point: datetime) -> bool:
        index = bisect_right(starts, point) - 1
        return index >= 0 and ends[index] >= point

    fire = _first_cron_fire_after(trigger, since)
    offsets: tuple[int, ...] | None = None
    while fire is not None and _as_utc(fire) <= until:
        day = fire.astimezone(zone).date()
        start_utc, end_utc, constant_offset = _day_bounds(day, zone)
        if not constant_offset:
            segment_first: datetime | None = None
            segment_last: datetime | None = None
            segment_count = 0
            cursor_fire: datetime | None = fire
            next_fire: datetime | None = None
            while (
                cursor_fire is not None
                and cursor_fire.astimezone(zone).date() == day
            ):
                point = _as_utc(cursor_fire)
                if point > until:
                    next_fire = cursor_fire
                    break
                if is_excluded(point):
                    if segment_count > 0 and segment_first is not None and segment_last is not None:
                        add_block(segment_first, segment_last, segment_count)
                        segment_first = None
                        segment_last = None
                        segment_count = 0
                    blocked_since_current = True
                else:
                    if segment_count == 0:
                        segment_first = point
                    segment_last = point
                    segment_count += 1
                cursor_fire = _next_fire(trigger, cursor_fire)
            else:
                next_fire = cursor_fire
            if segment_count > 0 and segment_first is not None and segment_last is not None:
                add_block(segment_first, segment_last, segment_count)
            fire = next_fire
            continue
        if offsets is None:
            offsets = _day_pattern(trigger, start_utc, day, zone)
        low = bisect_right(offsets, _delta_us(since, start_utc))
        high = bisect_right(offsets, _delta_us(until, start_utc))
        if low < high:
            blocked: list[tuple[int, int]] = []
            index = bisect_left(ends, start_utc)
            while index < len(merged) and starts[index] < end_utc:
                block_start, block_end = merged[index]
                block_low = bisect_left(offsets, _delta_us(block_start, start_utc))
                block_high = bisect_right(offsets, _delta_us(block_end, start_utc))
                block_low = max(block_low, low)
                block_high = min(block_high, high)
                if block_low < block_high:
                    blocked.append((block_low, block_high))
                index += 1
            cursor = low
            for block_low, block_high in blocked:
                if block_high <= cursor:
                    continue
                if block_low > cursor:
                    add_block(
                        _point_at(start_utc, offsets[cursor]),
                        _point_at(start_utc, offsets[block_low - 1]),
                        block_low - cursor,
                    )
                blocked_since_current = True
                cursor = max(cursor, block_high)
                if cursor >= high:
                    break
            if cursor < high:
                add_block(
                    _point_at(start_utc, offsets[cursor]),
                    _point_at(start_utc, offsets[high - 1]),
                    high - cursor,
                )
        last_local = _point_at(start_utc, offsets[-1]).astimezone(zone)
        fire = _next_fire(trigger, last_local)
    if current is not None:
        runs.append(current)
    return runs
