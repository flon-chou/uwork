"""计划三型校验、应触发点与人读回显（§10.2／§10.6）。"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from tzlocal import get_localzone

from uwork_kernel.automation.errors import (
    AUTOMATION_SCHEDULE_INVALID,
    AutomationError,
)
from uwork_kernel.automation.runs import calendar_runs, interval_runs
from uwork_kernel.automation.schedule import (
    build_trigger,
    due_points,
    next_due_moment,
    normalize_schedule,
    parse_moment,
    resolve_timezone,
)
from uwork_kernel.automation.schedule_text import schedule_text

NOW = datetime(2026, 12, 30, 0, 0, tzinfo=UTC)


def _calendar(cron: str, timezone: str | None = None) -> dict[str, object]:
    payload: dict[str, object] = {"type": "calendar", "cron": cron}
    if timezone is not None:
        payload["timezone"] = timezone
    return payload


def _assert_invalid(payload: object) -> None:
    with pytest.raises(AutomationError) as excinfo:
        normalize_schedule(payload, now=NOW)
    assert excinfo.value.code == AUTOMATION_SCHEDULE_INVALID


def test_once_normalized_to_utc() -> None:
    normalized = normalize_schedule(
        {"type": "once", "at": "2027-01-01T09:00:00+08:00"}, now=NOW
    )
    assert normalized == {"type": "once", "at": "2027-01-01T01:00:00+00:00"}


@pytest.mark.parametrize(
    "at",
    [
        "2027-01-01T09:00:00",  # 无偏移
        "2026-12-01T00:00:00+00:00",  # 早于当前时刻
        "明天上午",
        "",
    ],
)
def test_once_rejects_unusable_time(at: str) -> None:
    _assert_invalid({"type": "once", "at": at})


def test_once_without_future_check_normalizes_elapsed_time() -> None:
    payload = {"type": "once", "at": "2026-12-01T00:00:00+08:00"}
    assert normalize_schedule(payload, now=NOW, check_future_once=False) == {
        "type": "once",
        "at": "2026-11-30T16:00:00+00:00",
    }
    _assert_invalid(payload)


def test_interval_requires_positive_integer() -> None:
    assert normalize_schedule({"type": "interval", "every_seconds": 3600}, now=NOW) == {
        "type": "interval",
        "every_seconds": 3600,
    }
    for bad in (0, -60, "3600", True, None):
        _assert_invalid({"type": "interval", "every_seconds": bad})


def test_calendar_fills_local_timezone_when_missing() -> None:
    normalized = normalize_schedule(_calendar("0 9 * * *"), now=NOW)
    assert normalized == {
        "type": "calendar",
        "cron": "0 9 * * *",
        "timezone": str(resolve_timezone(None)),
    }
    explicit = normalize_schedule(
        _calendar("0 9 * * *", "Asia/Shanghai"), now=NOW
    )
    assert explicit["timezone"] == "Asia/Shanghai"


@pytest.mark.parametrize(
    "payload",
    [
        _calendar("0 9 * *"),  # 非 5 段
        _calendar("0 9 * * 8"),  # 星期越界
        _calendar("0 25 * * *"),  # 小时越界
        _calendar("0 9 * * *", "Not/AZone"),
        _calendar("0 9 * * *", 42),
        {"type": "calendar"},
        {"type": "weekly", "cron": "0 9 * * *"},
        "0 9 * * *",
    ],
)
def test_calendar_rejects_unusable_input(payload: object) -> None:
    _assert_invalid(payload)


@pytest.mark.parametrize(
    ("cron", "weekday"),
    [("0 9 * * 1", 0), ("0 9 * * 0", 6), ("0 9 * * 7", 6), ("0 9 * * mon", 0)],
)
def test_cron_weekday_numbers_follow_cron_semantics(cron: str, weekday: int) -> None:
    schedule = normalize_schedule(_calendar(cron, "Asia/Shanghai"), now=NOW)
    moment = next_due_moment(schedule, NOW, NOW)
    assert moment is not None
    assert moment.weekday() == weekday
    assert moment.astimezone(get_localzone()).hour == 9


def test_interval_points_are_anchor_aligned() -> None:
    schedule = {"type": "interval", "every_seconds": 1800}
    effective = datetime(2026, 12, 30, 0, 15, tzinfo=UTC)
    points = list(
        due_points(
            schedule,
            effective,
            datetime(2026, 12, 30, 0, 0, tzinfo=UTC),
            datetime(2026, 12, 30, 3, 0, tzinfo=UTC),
        )
    )
    assert points[0] == effective
    assert len(points) == 6
    assert all(
        later - earlier == timedelta(minutes=30)
        for earlier, later in zip(points, points[1:], strict=False)
    )


def test_interval_skips_point_equal_to_since() -> None:
    schedule = {"type": "interval", "every_seconds": 3600}
    effective = datetime(2026, 12, 30, 0, 0, tzinfo=UTC)
    points = list(
        due_points(
            schedule,
            effective,
            datetime(2026, 12, 30, 1, 0, tzinfo=UTC),
            datetime(2026, 12, 30, 3, 0, tzinfo=UTC),
        )
    )
    assert points[0] == datetime(2026, 12, 30, 2, 0, tzinfo=UTC)


def test_interval_points_match_trigger_iteration() -> None:
    schedule = {"type": "interval", "every_seconds": 1800}
    effective = datetime(2026, 12, 30, 0, 15, tzinfo=UTC)
    since = effective + timedelta(minutes=7)
    until = effective + timedelta(hours=3)
    trigger = build_trigger(schedule, effective)
    expected: list[datetime] = []
    moment = trigger.get_next_fire_time(None, since)
    while moment is not None and moment <= until:
        expected.append(moment.astimezone(UTC))
        moment = trigger.get_next_fire_time(moment, moment)
    assert list(due_points(schedule, effective, since, until)) == expected


def test_calendar_points_in_window() -> None:
    schedule = normalize_schedule(_calendar("0 9 * * *", "Asia/Shanghai"), now=NOW)
    points = list(due_points(schedule, NOW, NOW, datetime(2027, 1, 2, 0, 0, tzinfo=UTC)))
    assert [point.isoformat() for point in points] == [
        "2026-12-30T01:00:00+00:00",
        "2026-12-31T01:00:00+00:00",
        "2027-01-01T01:00:00+00:00",
    ]


def test_once_points_and_next_due() -> None:
    schedule = {"type": "once", "at": "2027-01-01T01:00:00+00:00"}
    assert list(due_points(schedule, NOW, NOW, NOW)) == []
    assert list(
        due_points(schedule, NOW, NOW, datetime(2027, 1, 2, 0, 0, tzinfo=UTC))
    ) == [datetime(2027, 1, 1, 1, 0, tzinfo=UTC)]
    assert next_due_moment(schedule, NOW, NOW) == datetime(2027, 1, 1, 1, 0, tzinfo=UTC)
    assert next_due_moment(schedule, NOW, datetime(2027, 1, 2, 0, 0, tzinfo=UTC)) is None


def test_calendar_due_points_advance_across_fall_back() -> None:
    schedule = normalize_schedule(_calendar("* * * * *", "America/New_York"), now=NOW)
    since = datetime(2026, 11, 1, 5, 58, tzinfo=UTC)
    points = list(due_points(schedule, since, since, datetime(2026, 11, 1, 6, 2, tzinfo=UTC)))
    assert [point.isoformat() for point in points] == [
        "2026-11-01T05:59:00+00:00",
        "2026-11-01T06:00:00+00:00",
        "2026-11-01T06:01:00+00:00",
        "2026-11-01T06:02:00+00:00",
    ]


def test_interval_runs_compute_count_arithmetically() -> None:
    since = datetime(2025, 12, 30, tzinfo=UTC)
    until = datetime(2026, 12, 30, tzinfo=UTC)
    runs = interval_runs({"type": "interval", "every_seconds": 1}, since, since, until, [])
    assert runs == [(since + timedelta(seconds=1), until, 31_536_000)]


def test_interval_runs_split_around_excluded_range() -> None:
    anchor = datetime(2026, 12, 30, tzinfo=UTC)
    schedule = {"type": "interval", "every_seconds": 60}
    excluded = [(anchor + timedelta(minutes=2), anchor + timedelta(minutes=3))]
    runs = interval_runs(
        schedule, anchor, anchor, anchor + timedelta(minutes=5), excluded
    )
    assert runs == [
        (anchor + timedelta(minutes=1), anchor + timedelta(minutes=1), 1),
        (anchor + timedelta(minutes=4), anchor + timedelta(minutes=5), 2),
    ]


def test_calendar_runs_reuse_day_pattern_across_dst() -> None:
    schedule = normalize_schedule(
        _calendar("*/20 1-3 * * *", "America/New_York"), now=NOW
    )
    since = datetime(2026, 10, 31, tzinfo=UTC)
    until = datetime(2026, 11, 3, tzinfo=UTC)
    points = list(due_points(schedule, since, since, until))
    assert calendar_runs(schedule, since, since, until, []) == [
        (points[0], points[-1], len(points))
    ]


def test_calendar_runs_aggregate_large_window() -> None:
    schedule = normalize_schedule(_calendar("* * * * *", "Asia/Shanghai"), now=NOW)
    since = datetime(2025, 12, 30, tzinfo=UTC)
    until = datetime(2026, 12, 30, tzinfo=UTC)
    runs = calendar_runs(schedule, since, since, until, [])
    assert runs == [
        (since + timedelta(minutes=1), until, 525_600),
    ]


def test_schedule_text_once_uses_local_time() -> None:
    moment = parse_moment("2027-01-01T01:00:00+00:00").astimezone(get_localzone())
    expected = (
        f"{moment.year}年{moment.month}月{moment.day}日 {moment:%H:%M}（仅一次）"
    )
    assert schedule_text({"type": "once", "at": "2027-01-01T01:00:00+00:00"}) == expected


@pytest.mark.parametrize(
    ("schedule", "expected"),
    [
        ({"type": "interval", "every_seconds": 86400}, "每隔 1 天"),
        ({"type": "interval", "every_seconds": 7200}, "每隔 2 小时"),
        ({"type": "interval", "every_seconds": 1800}, "每隔 30 分钟"),
        ({"type": "interval", "every_seconds": 90}, "每隔 90 秒"),
        ({"type": "calendar", "cron": "0 9 * * *"}, "每天 09:00"),
        ({"type": "calendar", "cron": "0 8 * * 1-5"}, "工作日 08:00"),
        ({"type": "calendar", "cron": "0 17 * * 5"}, "每周五 17:00"),
        ({"type": "calendar", "cron": "0 9 * * 0"}, "每周日 09:00"),
        ({"type": "calendar", "cron": "0 9 * * mon"}, "每周一 09:00"),
        ({"type": "calendar", "cron": "0 10 1 * *"}, "每月1日 10:00"),
        ({"type": "calendar", "cron": "30 9 1,15 * *"}, "每月1日、15日 09:30"),
        ({"type": "calendar", "cron": "0 9 * * 1,3"}, "每周一、三 09:00"),
        ({"type": "calendar", "cron": "0 */2 * * *"}, "每天 每隔2小时，0分"),
        ({"type": "calendar", "cron": "* * * * *"}, "每天 每分钟"),
    ],
)
def test_schedule_text_forms(schedule: dict[str, object], expected: str) -> None:
    assert schedule_text(schedule) == expected


@pytest.mark.parametrize(
    "schedule",
    [
        {"type": "calendar", "cron": "0 9 * * L"},
        {"type": "calendar", "cron": "0 9 * *"},
        {"type": "calendar", "cron": "0 9 * * 8"},
        {"type": "interval", "every_seconds": 0},
        {"type": "unknown"},
    ],
)
def test_schedule_text_rejects_unreadable(schedule: dict[str, object]) -> None:
    with pytest.raises(AutomationError) as excinfo:
        schedule_text(schedule)
    assert excinfo.value.code == AUTOMATION_SCHEDULE_INVALID
