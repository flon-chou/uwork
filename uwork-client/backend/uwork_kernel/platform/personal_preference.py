"""账号级个人偏好存储（§11.19；§3.3）。

单账号单 JSON 侧车文件：不新增 platform.db 表/列，不随空间备份与诊断包导出。
读取缺失＝默认空态且不落盘；写入同目录临时文件＋os.replace 原子替换，失败清理
临时文件并保留旧文件。注入路径读取失败只记零正文 WARN 并降级跳过，不阻断对话。
"""

from __future__ import annotations

import json
import logging
import os
import secrets
import unicodedata
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from uwork_kernel.platform import runtime_paths
from uwork_kernel.platform.errors import CodeMessageError
from uwork_kernel.platform.safe_log import safe_error_name

PERSONAL_PREFERENCE_MAX_CHARS = 2000
SCHEMA_VERSION = 1

PERSONAL_PREFERENCE_INVALID = "PERSONAL_PREFERENCE_INVALID"
PERSONAL_PREFERENCE_CORRUPT = "PERSONAL_PREFERENCE_CORRUPT"
PERSONAL_PREFERENCE_READ_FAILED = "PERSONAL_PREFERENCE_READ_FAILED"
PERSONAL_PREFERENCE_WRITE_FAILED = "PERSONAL_PREFERENCE_WRITE_FAILED"

PERSONAL_PREFERENCE_INVALID_MESSAGE = "个人偏好内容不合法，请检查后重试。"
PERSONAL_PREFERENCE_CORRUPT_MESSAGE = "个人偏好读取失败，请重试。"
PERSONAL_PREFERENCE_READ_FAILED_MESSAGE = "个人偏好读取失败，请重试。"
PERSONAL_PREFERENCE_WRITE_FAILED_MESSAGE = "个人偏好保存失败，请重试。"

LOGGER = logging.getLogger("uwork_kernel.platform.personal_preference")

_FIELDS = frozenset({"version", "enabled", "content", "updated_at"})


class PersonalPreferenceError(CodeMessageError):
    """个人偏好域错误（code＋message 固定；不回显正文与物理路径）。"""


class PersonalPreferenceInvalid(PersonalPreferenceError):
    def __init__(self) -> None:
        super().__init__(
            PERSONAL_PREFERENCE_INVALID, PERSONAL_PREFERENCE_INVALID_MESSAGE
        )


class PersonalPreferenceCorrupt(PersonalPreferenceError):
    def __init__(self) -> None:
        super().__init__(
            PERSONAL_PREFERENCE_CORRUPT, PERSONAL_PREFERENCE_CORRUPT_MESSAGE
        )


class PersonalPreferenceReadFailed(PersonalPreferenceError):
    def __init__(self) -> None:
        super().__init__(
            PERSONAL_PREFERENCE_READ_FAILED, PERSONAL_PREFERENCE_READ_FAILED_MESSAGE
        )


class PersonalPreferenceWriteFailed(PersonalPreferenceError):
    def __init__(self) -> None:
        super().__init__(
            PERSONAL_PREFERENCE_WRITE_FAILED, PERSONAL_PREFERENCE_WRITE_FAILED_MESSAGE
        )


@dataclass(frozen=True, slots=True)
class PersonalPreference:
    enabled: bool
    content: str
    updated_at: str | None


DEFAULT_PREFERENCE = PersonalPreference(enabled=True, content="", updated_at=None)


def _normalize_newlines(content: str) -> str:
    return content.replace("\r\n", "\n").replace("\r", "\n")


def _validate_content(content: str) -> None:
    if len(content) > PERSONAL_PREFERENCE_MAX_CHARS:
        raise PersonalPreferenceInvalid()
    for char in content:
        if char in ("\n", "\t"):
            continue
        # 除换行与制表外的控制字符（含 NUL/DEL/C1）与孤立代理项一律拒绝
        if unicodedata.category(char) in ("Cc", "Cs"):
            raise PersonalPreferenceInvalid()


def _parse_record(data: object) -> PersonalPreference:
    if not isinstance(data, dict) or set(data.keys()) != _FIELDS:
        raise PersonalPreferenceCorrupt()
    version = data["version"]
    enabled = data["enabled"]
    content = data["content"]
    updated_at = data["updated_at"]
    if (
        not isinstance(version, int)
        or isinstance(version, bool)
        or version != SCHEMA_VERSION
    ):
        raise PersonalPreferenceCorrupt()
    if not isinstance(enabled, bool) or not isinstance(content, str):
        raise PersonalPreferenceCorrupt()
    if not isinstance(updated_at, str) or not updated_at.strip():
        raise PersonalPreferenceCorrupt()
    try:
        _validate_content(content)
    except PersonalPreferenceInvalid:
        raise PersonalPreferenceCorrupt() from None
    return PersonalPreference(enabled=enabled, content=content, updated_at=updated_at)


def _cleanup(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        return


class PersonalPreferenceStore:
    """账号级个人偏好文件存储（路径单源 runtime_paths helper，不手拼）。"""

    def __init__(self, account_dir: Path) -> None:
        self._path = runtime_paths.account_personal_preference_file(account_dir.name)

    def load(self) -> PersonalPreference:
        try:
            raw_bytes = self._path.read_bytes()
        except FileNotFoundError:
            return DEFAULT_PREFERENCE
        except OSError as exc:
            raise PersonalPreferenceReadFailed() from exc
        try:
            data = json.loads(raw_bytes.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as exc:
            raise PersonalPreferenceCorrupt() from exc
        return _parse_record(data)

    def view(self) -> dict[str, Any]:
        return _view(self.load())

    def save(self, enabled: bool, content: str) -> dict[str, Any]:
        if type(enabled) is not bool or type(content) is not str:
            raise PersonalPreferenceInvalid()
        normalized = _normalize_newlines(content)
        _validate_content(normalized)
        updated_at = datetime.now(UTC).isoformat()
        record: dict[str, object] = {
            "version": SCHEMA_VERSION,
            "enabled": enabled,
            "content": normalized,
            "updated_at": updated_at,
        }
        self._write_atomic(record)
        return _view(
            PersonalPreference(
                enabled=enabled, content=normalized, updated_at=updated_at
            )
        )

    def prompt_snapshot(self) -> str | None:
        """本轮注入快照：仅启用且去空白非空时返回正文；读取失败降级 None。"""
        try:
            preference = self.load()
        except PersonalPreferenceError as exc:
            LOGGER.warning(
                "personal_preference.inject_skipped code=%s error_class=%s",
                exc.code,
                safe_error_name(exc),
            )
            return None
        except Exception as exc:
            LOGGER.warning(
                "personal_preference.inject_skipped code=unexpected error_class=%s",
                safe_error_name(exc),
            )
            return None
        if not preference.enabled:
            return None
        cleaned = preference.content.strip()
        return cleaned or None

    def injection_text(self) -> str | None:
        return self.prompt_snapshot()

    def _write_atomic(self, record: dict[str, object]) -> None:
        tmp = self._path.with_name(f".{self._path.name}.{secrets.token_hex(4)}.tmp")
        try:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            with tmp.open("w", encoding="utf-8", newline="\n") as handle:
                handle.write(json.dumps(record, ensure_ascii=False, indent=2) + "\n")
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, self._path)
        except OSError as exc:
            _cleanup(tmp)
            raise PersonalPreferenceWriteFailed() from exc
        except BaseException:
            _cleanup(tmp)
            raise


def _view(preference: PersonalPreference) -> dict[str, Any]:
    return {
        "enabled": preference.enabled,
        "content": preference.content,
        "max_chars": PERSONAL_PREFERENCE_MAX_CHARS,
        "updated_at": preference.updated_at,
    }
