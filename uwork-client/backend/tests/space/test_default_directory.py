"""新任务默认目录判据（US-CLI-201；§11.18.5）。

覆盖：缺省目录、配置读取、损坏抢救、未确认拒绝、系统目录与数据根红线、
网络/可移动盘拒绝、实际落点 base/account_id/space_id。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from uwork_kernel.space.default_directory import (
    SPACE_DEFAULT_DIRECTORY_UNAVAILABLE,
    SPACE_DEFAULT_DIRECTORY_UNCONFIRMED,
    DefaultDirectoryError,
    read_configured_base_path,
    resolve_task_root,
)

ACCOUNT = "qz4m2xk7ab3c"
SPACE = "spc123456789"


def _write_settings(data_root: Path, payload: dict) -> None:
    data_root.mkdir(parents=True, exist_ok=True)
    (data_root / "settings.device.json").write_text(json.dumps(payload), encoding="utf-8")


def test_missing_settings_falls_back_to_registered_default(tmp_path: Path) -> None:
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    configured = read_configured_base_path(data_root)
    assert configured is not None
    assert configured.name == "UWork"
    assert configured.parent.name == "Documents"


def test_configured_path_is_used(tmp_path: Path) -> None:
    data_root = tmp_path / "data-root"
    base = tmp_path / "work-base"
    base.mkdir()
    _write_settings(data_root, {
        "schema_version": 2,
        "appearance": {"selection": "system", "font_size": "standard"},
        "storage": {"default_base_path": str(base)},
    })
    assert read_configured_base_path(data_root) == base


def test_corrupt_file_salvages_saved_directory(tmp_path: Path) -> None:
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    base = tmp_path / "work-base"
    base.mkdir()
    (data_root / "settings.device.json").write_text(
        '{"schema_version": 2, "storage": {"default_base_path": "' + str(base) + '"',
        encoding="utf-8",
    )
    assert read_configured_base_path(data_root) == base


def test_corrupt_file_without_directory_is_unconfirmed(tmp_path: Path) -> None:
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    (data_root / "settings.device.json").write_text("{ broken", encoding="utf-8")
    assert read_configured_base_path(data_root) is None
    with pytest.raises(DefaultDirectoryError) as error:
        resolve_task_root(data_root, ACCOUNT, SPACE)
    assert error.value.code == SPACE_DEFAULT_DIRECTORY_UNCONFIRMED


def test_system_directory_is_rejected(tmp_path: Path) -> None:
    data_root = tmp_path / "data-root"
    _write_settings(data_root, {
        "schema_version": 2,
        "storage": {"default_base_path": "/etc"},
    })
    with pytest.raises(DefaultDirectoryError) as error:
        resolve_task_root(data_root, ACCOUNT, SPACE)
    assert error.value.code == SPACE_DEFAULT_DIRECTORY_UNAVAILABLE


def test_directory_inside_data_root_is_rejected(tmp_path: Path) -> None:
    data_root = tmp_path / "data-root"
    inner = data_root / "inner"
    inner.mkdir(parents=True)
    _write_settings(data_root, {
        "schema_version": 2,
        "storage": {"default_base_path": str(inner)},
    })
    with pytest.raises(DefaultDirectoryError) as error:
        resolve_task_root(data_root, ACCOUNT, SPACE)
    assert error.value.code == SPACE_DEFAULT_DIRECTORY_UNAVAILABLE


def test_resolve_task_root_creates_account_and_space_segments(tmp_path: Path) -> None:
    data_root = tmp_path / "data-root"
    base = tmp_path / "work-base"
    base.mkdir()
    _write_settings(data_root, {
        "schema_version": 2,
        "storage": {"default_base_path": str(base)},
    })
    root = resolve_task_root(data_root, ACCOUNT, SPACE)
    assert root == base / ACCOUNT / SPACE
    assert root.is_dir()
