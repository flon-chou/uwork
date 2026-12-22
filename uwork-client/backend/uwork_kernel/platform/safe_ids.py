"""日志/路径安全 ID（§12.3.2）：trace_id 与账号键的唯一形态。"""

from __future__ import annotations

import re
import secrets

ACCOUNT_KEY_PATTERN = re.compile(r"^[a-z2-7]{12}$")
TRACE_ID_PATTERN = re.compile(r"^tr[a-z2-7]{10}$")
_TRACE_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567"


def is_account_key(value: str | None) -> bool:
    return value is not None and ACCOUNT_KEY_PATTERN.match(value) is not None


def is_trace_id(value: str | None) -> bool:
    return value is not None and TRACE_ID_PATTERN.match(value) is not None


def new_trace_id() -> str:
    return "tr" + "".join(secrets.choice(_TRACE_ID_ALPHABET) for _ in range(10))


def require_account_key(value: str | None) -> str:
    if value is None:
        return "bootstrap"
    if not is_account_key(value):
        raise ValueError("非法账号键")
    return value
