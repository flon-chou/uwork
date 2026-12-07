"""官方时间字段的一次性规范化（设计 §8.17.3）。

官方返回的 naive 时间按 UTC 解释；已有 ``Z``/偏移保持原样。只改时间字段
（键名以 ``_at`` 结尾或显式时间键），不触碰正文/名称。
"""

from __future__ import annotations

import re
from typing import Any

_NAIVE_DATETIME = re.compile(
    r"^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$"
)
_TIME_KEYS = frozenset({
    "created_at", "updated_at", "started_at", "finished_at", "terminal_at",
    "committed_at", "expires_at", "segment_started_at", "target_created_at",
})


def normalize_time(value: str) -> str:
    """naive ISO8601 → UTC（``+00:00``）；已有偏移/``Z`` 与非时间文本不处理。"""
    if not _NAIVE_DATETIME.match(value):
        return value
    return value.replace(" ", "T") + "+00:00"


def normalize_timestamps(value: Any) -> Any:
    if isinstance(value, dict):
        return {
            key: normalize_time(item) if isinstance(item, str)
            and (key in _TIME_KEYS or key.endswith("_at"))
            else normalize_timestamps(item)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [normalize_timestamps(item) for item in value]
    return value