"""设备设置只读（settings.device.json 的 composer 域，§10.2／§10.4）。"""

from __future__ import annotations

import json
from pathlib import Path

from uwork_kernel.platform.device_settings import (
    SETTINGS_FILE,
    ComposerPreferences,
    read_composer_preferences,
)


def _write(root: Path, payload: object) -> None:
    (root / SETTINGS_FILE).write_text(json.dumps(payload), encoding="utf-8")


def test_reads_last_model_and_permission_mode_by_account(tmp_path: Path) -> None:
    _write(
        tmp_path,
        {
            "schema_version": 2,
            "composer": {
                "last_model_id": {"acct-a": "m-a", "acct-b": "m-b"},
                "last_permission_mode": {"acct-a": "bypass"},
            },
        },
    )
    assert read_composer_preferences(tmp_path, "acct-a") == ComposerPreferences("m-a", "bypass")
    assert read_composer_preferences(tmp_path, "acct-b") == ComposerPreferences("m-b", None)
    assert read_composer_preferences(tmp_path, "acct-c") == ComposerPreferences()


def test_missing_corrupt_or_malformed_settings_fall_back_to_empty(tmp_path: Path) -> None:
    assert read_composer_preferences(tmp_path, "acct") == ComposerPreferences()
    (tmp_path / SETTINGS_FILE).write_text("{broken", encoding="utf-8")
    assert read_composer_preferences(tmp_path, "acct") == ComposerPreferences()
    _write(
        tmp_path,
        {"composer": {"last_model_id": {"acct": 7}, "last_permission_mode": {"acct": "  "}}},
    )
    assert read_composer_preferences(tmp_path, "acct") == ComposerPreferences()
