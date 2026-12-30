"""自动任务定义域字段校验（§10.2）：文本、模型、输出方式、执行授权与到期日期。"""

from __future__ import annotations

from datetime import datetime

from uwork_kernel.automation.errors import (
    AUTOMATION_MODEL_INVALID,
    AUTOMATION_TASK_INVALID,
    AutomationError,
)
from uwork_kernel.automation.schedule import iso_utc, parse_moment

NAME_MAX = 80
PROMPT_MAX = 8000
OUTPUT_MODES = ("new_session", "merged")


def require_text(value: object, label: str, max_chars: int = PROMPT_MAX) -> str:
    if not isinstance(value, str) or not value.strip():
        raise AutomationError(AUTOMATION_TASK_INVALID, f"{label}不能为空")
    clean = value.strip()
    if len(clean) > max_chars:
        raise AutomationError(AUTOMATION_TASK_INVALID, f"{label}不能超过 {max_chars} 字")
    return clean


def clean_model_id(value: object) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise AutomationError(AUTOMATION_MODEL_INVALID, "所选模型不可用")
    clean = value.strip()
    return clean or None


def clean_output_mode(value: object) -> str:
    if value not in OUTPUT_MODES:
        raise AutomationError(AUTOMATION_TASK_INVALID, "任务输出方式无效")
    return str(value)


def clean_unattended(value: object) -> bool:
    if not isinstance(value, bool):
        raise AutomationError(AUTOMATION_TASK_INVALID, "执行授权无效")
    return value


def normalize_expires(value: object, now: datetime) -> str | None:
    """到期日期：前端把本地日期当天结束（次日 00:00 本地）换算成 UTC 时刻提交。"""
    if value is None:
        return None
    if not isinstance(value, str) or not value.strip():
        raise AutomationError(AUTOMATION_TASK_INVALID, "到期日期无效")
    try:
        moment = parse_moment(value.strip())
    except AutomationError:
        raise AutomationError(AUTOMATION_TASK_INVALID, "到期日期无效") from None
    if moment <= now:
        raise AutomationError(AUTOMATION_TASK_INVALID, "到期日期必须晚于当前时刻")
    return iso_utc(moment)


def expires_moment(value: str | None) -> datetime | None:
    return None if value is None else parse_moment(value)

