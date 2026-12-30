"""计划三型校验、规范化与应触发点计算（§10.2／§10.6）。

应触发点一律由 APScheduler 触发器计算（与官方同一底层库），不自研时间解析；
本模块只做入参校验、时区补齐、UTC 归一与窗口枚举。
"""

from __future__ import annotations

from bisect import bisect_left, bisect_right
from collections.abc import Iterator, Mapping, Sequence
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.date import DateTrigger
from apscheduler.triggers.interval import IntervalTrigger
from tzlocal import get_localzone

from uwork_kernel.automation.errors import (
    AUTOMATION_SCHEDULE_INVALID,
    AutomationError,
)

_CRON_FIELD_COUNT = 5
# cron 星期数字（0/7=周日）与 APScheduler 星期数字（0=周一）语义相反，必须映射成名称
_CRON_WEEKDAY_NAMES = {
    0: "sun",
    1: "mon",
    2: "tue",
    3: "wed",
    4: "thu",
    5: "fri",
    6: "sat",
    7: "sun",
}


def _invalid(detail: str) -> AutomationError:
    return AutomationError(AUTOMATION_SCHEDULE_INVALID, f"运行时间设置无效：{detail}")


def _as_utc(moment: datetime) -> datetime:
    return moment.astimezone(UTC) if moment.tzinfo else moment.replace(tzinfo=UTC)


def iso_utc(moment: datetime) -> str:
    """任意带时区时刻 → UTC ISO8601（落库与水位比较统一 UTC）。"""
    return moment.astimezone(UTC).isoformat()


def parse_moment(text: str, *, require_offset: bool = False) -> datetime:
    """ISO8601 → UTC 时刻；require_offset 时拒绝无偏移写法（§10.2 once 须带偏移）。"""
    try:
        moment = datetime.fromisoformat(text.strip())
    except ValueError as exc:
        raise _invalid("时间格式无法识别") from exc
    if moment.tzinfo is None:
        if require_offset:
            raise _invalid("时间必须带时区偏移")
        return moment.replace(tzinfo=UTC)
    return moment.astimezone(UTC)


def resolve_timezone(value: object) -> ZoneInfo:
    """IANA 时区；缺省按本机系统时区补齐（§10.2：不要求用户或模型提供）。"""
    if value is None or (isinstance(value, str) and not value.strip()):
        local = get_localzone()
        return local if isinstance(local, ZoneInfo) else ZoneInfo(str(local))
    if not isinstance(value, str):
        raise _invalid("时区设置无效")
    try:
        return ZoneInfo(value.strip())
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise _invalid("时区设置无效") from exc


def normalize_schedule(
    raw: object, *, now: datetime | None = None, check_future_once: bool = True
) -> dict[str, Any]:
    """校验并规范化三型计划：时区缺省补齐、once 落 UTC、间隔取正整数秒。

    check_future_once=False 只做结构规范化：编辑时先与原计划比较，原样回传已过点的
    单次计划不算计划变更，不能因用户没碰运行时间而拒绝保存。
    """
    if not isinstance(raw, Mapping):
        raise _invalid("须提供运行时间设置")
    kind = raw.get("type")
    if kind == "once":
        return _normalize_once(
            raw, now=now or datetime.now(UTC), check_future=check_future_once
        )
    if kind == "interval":
        return _normalize_interval(raw)
    if kind == "calendar":
        return _normalize_calendar(raw)
    raise _invalid("运行方式必须是单次、间隔或日历")


def _normalize_once(
    raw: Mapping[Any, Any], *, now: datetime, check_future: bool = True
) -> dict[str, Any]:
    at = raw.get("at")
    if not isinstance(at, str) or not at.strip():
        raise _invalid("单次运行须提供执行时间")
    moment = parse_moment(at, require_offset=True)
    if check_future and moment <= now:
        # 水位＝创建时刻：早于水位的单次点会被判为已覆盖而静默丢弃，故直接拒绝
        raise _invalid("单次执行时间必须晚于当前时刻")
    return {"type": "once", "at": iso_utc(moment)}


def _normalize_interval(raw: Mapping[Any, Any]) -> dict[str, Any]:
    seconds = raw.get("every_seconds")
    if isinstance(seconds, bool) or not isinstance(seconds, int) or seconds <= 0:
        raise _invalid("间隔运行须提供正整数秒数")
    return {"type": "interval", "every_seconds": seconds}


def _normalize_calendar(raw: Mapping[Any, Any]) -> dict[str, Any]:
    cron = raw.get("cron")
    if not isinstance(cron, str) or not cron.split():
        raise _invalid("日历运行须提供时间设置")
    fields = " ".join(cron.split())
    zone = resolve_timezone(raw.get("timezone"))
    _cron_trigger(fields, zone)
    return {"type": "calendar", "cron": fields, "timezone": str(zone)}


def _calendar_trigger(schedule: Mapping[str, Any]) -> CronTrigger:
    return _cron_trigger(str(schedule["cron"]), resolve_timezone(schedule.get("timezone")))


def _cron_trigger(cron: str, zone: ZoneInfo) -> CronTrigger:
    fields = cron.split()
    if len(fields) != _CRON_FIELD_COUNT:
        raise _invalid("日历运行的时间设置须为 5 段")
    minute, hour, day, month, weekday = fields
    try:
        return CronTrigger.from_crontab(
            " ".join((minute, hour, day, month, _cron_weekday_to_names(weekday))),
            timezone=zone,
        )
    except (ValueError, TypeError) as exc:
        raise _invalid("日历运行的时间设置无法识别") from exc


def _cron_weekday_to_names(field: str) -> str:
    return ",".join(_map_weekday_token(token) for token in field.split(","))


def _map_weekday_token(token: str) -> str:
    body, slash, step = token.partition("/")
    if slash and not step.isdigit():
        return token  # 形态异常交给触发器报错，不在此处静默放行
    mapped = [
        _CRON_WEEKDAY_NAMES.get(int(piece), piece) if piece.isdigit() else piece
        for piece in body.split("-")
    ]
    return "-".join(mapped) + (f"/{step}" if slash else "")


def build_trigger(
    schedule: Mapping[str, Any], effective_at: datetime
) -> CronTrigger | DateTrigger | IntervalTrigger:
    """按规范化计划构造 APScheduler 触发器（间隔以 schedule_effective_at 为锚点）。"""
    kind = schedule.get("type")
    if kind == "once":
        return DateTrigger(run_date=parse_moment(str(schedule["at"])))
    if kind == "interval":
        return IntervalTrigger(
            seconds=int(schedule["every_seconds"]),
            start_date=effective_at.astimezone(UTC),
            timezone=UTC,
        )
    if kind == "calendar":
        return _calendar_trigger(schedule)
    raise _invalid("运行方式必须是单次、间隔或日历")


def _first_after(
    schedule: Mapping[str, Any],
    trigger: CronTrigger | DateTrigger | IntervalTrigger,
    since: datetime,
) -> datetime | None:
    """since 之后的首个触发点（UTC）；单次计划过点后不再有触发点。"""
    kind = schedule.get("type")
    if kind == "once":
        at = parse_moment(str(schedule["at"]))
        return at if at > since else None
    if kind == "interval":
        upcoming = trigger.get_next_fire_time(None, since)
        if upcoming is None:
            return None
        if upcoming <= since:
            # 触发器只保证「不早于 now」：since 恰为触发点时须再进一格
            upcoming = upcoming + timedelta(seconds=int(schedule["every_seconds"]))
        return _as_utc(upcoming)
    following = _first_cron_fire_after(_calendar_trigger(schedule), since)
    return None if following is None else _as_utc(following)


def _first_cron_fire_after(trigger: CronTrigger, since: datetime) -> datetime | None:
    """严格晚于 since 的首个日历触发点；保留触发器返回的本地时间（含 fold）。

    触发器在 now 恰为触发点时可能返回该点本身，故显式跳过等于 since 的点。
    """
    moment = trigger.get_next_fire_time(None, since)
    while moment is not None and _as_utc(moment) <= since:
        moment = trigger.get_next_fire_time(moment, moment)
    return moment


def next_due_moment(
    schedule: Mapping[str, Any], effective_at: datetime, after: datetime
) -> datetime | None:
    """after 之后的首个应触发点（UTC），无则 None（§10.2 next_due_at）。"""
    return _first_after(schedule, build_trigger(schedule, effective_at), after)


def due_points(
    schedule: Mapping[str, Any],
    effective_at: datetime,
    since: datetime,
    until: datetime,
) -> Iterator[datetime]:
    """(since, until] 内的应触发点（UTC），按时间升序。"""
    kind = schedule.get("type")
    if kind == "calendar":
        trigger = _calendar_trigger(schedule)
        # 迭代必须保留触发器返回的本地时间（含 fold），转 UTC 会丢失回拨重复小时的位置
        following = _first_cron_fire_after(trigger, since)
        while following is not None:
            point = _as_utc(following)
            if point > until:
                return
            yield point
            following = trigger.get_next_fire_time(following, following)
        return
    moment: datetime | None = _first_after(schedule, build_trigger(schedule, effective_at), since)
    while moment is not None and moment <= until:
        yield moment
        if kind == "once":
            return
        step = timedelta(seconds=int(schedule["every_seconds"]))
        # 固定锚点等间隔：首点由触发器给出，后续按同一锚点等差推进
        moment = moment + step


# 连续触发点段：(首点, 末点, 点数)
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
