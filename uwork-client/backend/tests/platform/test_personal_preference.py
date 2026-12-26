"""账号级个人偏好存储判据（§11.19；§3.3/§4）。

覆盖默认态不落盘、schema v1 roundtrip、换行归一与码点上限、严格校验、
禁用/空白不注入、损坏与 IO 失败分类（日志零正文）、原子写失败保留旧文件、
不触碰平台业务库。
"""

from __future__ import annotations

import json
import logging
from datetime import datetime
from pathlib import Path

import pytest

import uwork_kernel.platform.personal_preference as personal_preference
from uwork_kernel.platform import runtime_paths
from uwork_kernel.platform.personal_preference import (
    PERSONAL_PREFERENCE_CORRUPT,
    PERSONAL_PREFERENCE_INVALID,
    PERSONAL_PREFERENCE_MAX_CHARS,
    PERSONAL_PREFERENCE_READ_FAILED,
    PERSONAL_PREFERENCE_WRITE_FAILED,
    SCHEMA_VERSION,
    PersonalPreferenceCorrupt,
    PersonalPreferenceInvalid,
    PersonalPreferenceReadFailed,
    PersonalPreferenceStore,
    PersonalPreferenceWriteFailed,
)

ACCOUNT = "qz4m2xk7ab3c"
UPDATED_AT = "2026-12-26T10:00:00+00:00"


@pytest.fixture(autouse=True)
def _data_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "data-root"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    return root


@pytest.fixture
def account_dir(_data_root: Path) -> Path:
    return runtime_paths.account_dir(ACCOUNT)


@pytest.fixture
def store(account_dir: Path) -> PersonalPreferenceStore:
    return PersonalPreferenceStore(account_dir)


def _raw_record(**overrides: object) -> str:
    record: dict[str, object] = {
        "version": SCHEMA_VERSION,
        "enabled": True,
        "content": "默认内容",
        "updated_at": UPDATED_AT,
    }
    record.update(overrides)
    return json.dumps(record, ensure_ascii=False)


def _tmp_files(account_dir: Path) -> list[Path]:
    return list(account_dir.glob(".personal-preference.json.*.tmp"))


def test_missing_file_returns_default_view_without_creating_file(
    account_dir: Path, store: PersonalPreferenceStore
) -> None:
    path = runtime_paths.account_personal_preference_file(ACCOUNT)

    assert store.view() == {
        "enabled": True,
        "content": "",
        "max_chars": PERSONAL_PREFERENCE_MAX_CHARS,
        "updated_at": None,
    }
    assert store.load().enabled is True
    assert store.load().content == ""
    assert store.load().updated_at is None
    assert store.prompt_snapshot() is None
    assert store.injection_text() is None
    assert not path.exists()
    assert not account_dir.exists()


def test_save_roundtrip_version_updated_at_and_temp_cleanup(
    account_dir: Path, store: PersonalPreferenceStore
) -> None:
    content = "回答先给结论，再列依据。\n- 用中文沟通"
    saved = store.save(True, content)

    assert saved["enabled"] is True
    assert saved["content"] == content
    assert saved["max_chars"] == 2000
    updated_at = saved["updated_at"]
    assert isinstance(updated_at, str)
    parsed = datetime.fromisoformat(updated_at)
    assert parsed.utcoffset() is not None
    assert parsed.utcoffset().total_seconds() == 0

    path = runtime_paths.account_personal_preference_file(ACCOUNT)
    raw = json.loads(path.read_text(encoding="utf-8"))
    assert raw == {
        "version": SCHEMA_VERSION,
        "enabled": True,
        "content": content,
        "updated_at": updated_at,
    }
    assert _tmp_files(account_dir) == []
    assert PersonalPreferenceStore(account_dir).view() == saved


def test_save_normalizes_crlf_and_cr_to_lf(
    account_dir: Path, store: PersonalPreferenceStore
) -> None:
    saved = store.save(True, "第一行\r\n第二行\r第三行\n\t缩进\t")

    assert saved["content"] == "第一行\n第二行\n第三行\n\t缩进\t"
    path = runtime_paths.account_personal_preference_file(ACCOUNT)
    raw = json.loads(path.read_text(encoding="utf-8"))
    assert raw["content"] == saved["content"]
    assert store.load().content == saved["content"]


def test_limit_is_2000_code_points(store: PersonalPreferenceStore) -> None:
    exact = "好" * PERSONAL_PREFERENCE_MAX_CHARS
    assert store.save(True, exact)["content"] == exact
    # 码点口径：emoji 每个按 1 码点计数
    emoji = "😀" * PERSONAL_PREFERENCE_MAX_CHARS
    assert store.save(True, emoji)["content"] == emoji

    with pytest.raises(PersonalPreferenceInvalid) as exc:
        store.save(True, "好" * (PERSONAL_PREFERENCE_MAX_CHARS + 1))
    assert exc.value.code == PERSONAL_PREFERENCE_INVALID
    assert store.view()["content"] == emoji  # 拒绝不写盘、不截断、旧值保留


@pytest.mark.parametrize(
    ("enabled", "content"),
    [
        (1, "ok"),
        ("true", "ok"),
        (None, "ok"),
        (True, 1),
        (True, None),
        (True, b"bytes"),
        (True, []),
    ],
)
def test_save_rejects_non_strict_types(
    account_dir: Path,
    store: PersonalPreferenceStore,
    enabled: object,
    content: object,
) -> None:
    with pytest.raises(PersonalPreferenceInvalid) as exc:
        store.save(enabled, content)  # type: ignore[arg-type]
    assert exc.value.code == PERSONAL_PREFERENCE_INVALID
    assert not runtime_paths.account_personal_preference_file(ACCOUNT).exists()


@pytest.mark.parametrize(
    "control",
    ["\x00", "\x01", "\x07", "\x08", "\x0b", "\x0c", "\x1b", "\x7f", "\x85"],
)
def test_save_rejects_control_characters(
    store: PersonalPreferenceStore, control: str
) -> None:
    with pytest.raises(PersonalPreferenceInvalid) as exc:
        store.save(True, f"前{control}后")
    assert exc.value.code == PERSONAL_PREFERENCE_INVALID
    assert store.view()["content"] == ""


def test_disabled_blank_or_empty_content_not_injected(
    store: PersonalPreferenceStore,
) -> None:
    store.save(True, "  默认回复简洁，先结论后依据  \n")
    assert store.prompt_snapshot() == "默认回复简洁，先结论后依据"
    assert store.injection_text() == "默认回复简洁，先结论后依据"

    store.save(False, "默认回复简洁")
    assert store.prompt_snapshot() is None
    assert store.injection_text() is None

    store.save(True, " \n\t ")
    assert store.prompt_snapshot() is None

    store.save(True, "")
    assert store.prompt_snapshot() is None


@pytest.mark.parametrize(
    "raw",
    [
        "{not json",
        "[]",
        _raw_record(version=2),
        _raw_record(version=True),
        _raw_record(enabled="yes"),
        _raw_record(content=1),
        _raw_record(updated_at=None),
        _raw_record(updated_at=""),
        json.dumps({"version": 1, "enabled": True, "content": "缺 updated_at"}),
        _raw_record(extra="unexpected"),
        _raw_record(content="MARKER-SECRET " * 300),
        _raw_record(content="含\x00控制字符"),
        "\xff\xfe",
    ],
)
async def test_corrupt_file_raises_explicit_error_and_degrades_without_logging_content(
    account_dir: Path,
    store: PersonalPreferenceStore,
    caplog: pytest.LogCaptureFixture,
    raw: str,
) -> None:
    path = runtime_paths.account_personal_preference_file(ACCOUNT)
    account_dir.mkdir(parents=True, exist_ok=True)
    if raw == "\xff\xfe":
        path.write_bytes(b"\xff\xfe")
    else:
        path.write_text(raw, encoding="utf-8")

    with pytest.raises(PersonalPreferenceCorrupt) as exc:
        store.load()
    assert exc.value.code == PERSONAL_PREFERENCE_CORRUPT
    with pytest.raises(PersonalPreferenceCorrupt):
        store.view()

    caplog.clear()
    with caplog.at_level(
        logging.WARNING, logger="uwork_kernel.platform.personal_preference"
    ):
        assert store.prompt_snapshot() is None
    messages = [record.getMessage() for record in caplog.records]
    assert messages
    assert all("MARKER-SECRET" not in message for message in messages)
    assert all("默认内容" not in message for message in messages)


def test_read_oserror_maps_to_read_failed(
    account_dir: Path,
    store: PersonalPreferenceStore,
    caplog: pytest.LogCaptureFixture,
) -> None:
    path = runtime_paths.account_personal_preference_file(ACCOUNT)
    path.mkdir(parents=True)  # 路径被目录占用：读取触发 OSError（IsADirectoryError）

    with pytest.raises(PersonalPreferenceReadFailed) as exc:
        store.load()
    assert exc.value.code == PERSONAL_PREFERENCE_READ_FAILED
    with caplog.at_level(
        logging.WARNING, logger="uwork_kernel.platform.personal_preference"
    ):
        assert store.injection_text() is None
    assert caplog.records


def test_write_failure_keeps_old_file_and_cleans_temp(
    account_dir: Path,
    store: PersonalPreferenceStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store.save(True, "旧内容")

    def fail_replace(src: object, dst: object) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(personal_preference.os, "replace", fail_replace)

    with pytest.raises(PersonalPreferenceWriteFailed) as exc:
        store.save(True, "新内容")
    assert exc.value.code == PERSONAL_PREFERENCE_WRITE_FAILED
    assert store.view()["content"] == "旧内容"
    assert _tmp_files(account_dir) == []


def test_store_does_not_touch_platform_db(
    account_dir: Path, store: PersonalPreferenceStore
) -> None:
    store.view()
    store.save(True, "只写偏好文件")

    assert not (account_dir / "platform.db").exists()
    assert sorted(item.name for item in account_dir.iterdir()) == [
        "personal-preference.json"
    ]


def test_invalid_account_directory_key_rejected(tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        PersonalPreferenceStore(tmp_path / "accounts" / "not-a-valid-key")
