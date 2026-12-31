"""设备设置只读通道（settings.device.json 的 composer 域）。

settings.device.json 由客户端主进程写入（客户端 settings.ts，schema v2）；内核只读，
先例见 ``space/default_directory.py``（读 ``storage.default_base_path``）。定时任务在
任务未指定模型（§10.2）与 unattended=0（§10.4）时与新建会话草稿同一解析规则，取这
里记录的「上次使用」；缺失、损坏或值不可用时由调用方回落默认。
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

SETTINGS_FILE = "settings.device.json"


@dataclass(frozen=True, slots=True)
class ComposerPreferences:
    """设备设置 composer 域（按账号）；未登记为 None。"""

    last_model_id: str | None = None
    last_permission_mode: str | None = None


def read_composer_preferences(data_root: Path, account_id: str) -> ComposerPreferences:
    """读取该账号的上次模型与上次权限档；文件缺失、损坏或形状不符一律缺省。"""
    try:
        parsed = json.loads((data_root / SETTINGS_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return ComposerPreferences()
    if not isinstance(parsed, dict):
        return ComposerPreferences()
    composer = parsed.get("composer")
    if not isinstance(composer, dict):
        return ComposerPreferences()
    return ComposerPreferences(
        last_model_id=_account_value(composer.get("last_model_id"), account_id),
        last_permission_mode=_account_value(
            composer.get("last_permission_mode"), account_id
        ),
    )


def _account_value(raw: object, account_id: str) -> str | None:
    if not isinstance(raw, dict):
        return None
    value = raw.get(account_id)
    if not isinstance(value, str):
        return None
    return value.strip() or None
