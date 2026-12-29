"""运行时数据根路径常量（生成物：tools/gen_runtime_paths.py；
真源=software-design/data-root.md §1.3）。

勿手改；新增目录先改设计正文与生成器清单再重新生成（§1.6 规则 4）。
数据根：env UWORK_DATA_ROOT 覆盖（开发与测试用）；无 env 缺省开发根
~/.uwork-dev（与生产完全隔离），生产形态由客户端主进程显式设 env。
"""

from __future__ import annotations

import os
import re
from pathlib import Path

ACCOUNT_KEY_PATTERN = r"^[a-z2-7]{12}$"

_CAPABILITY_ID_RE = re.compile(ACCOUNT_KEY_PATTERN)
_ACCOUNT_KEY_RE = _CAPABILITY_ID_RE
_CAPABILITY_KINDS: frozenset[str] = frozenset({"skills", "connectors", "plugins"})


def data_root() -> Path:
    env = os.environ.get("UWORK_DATA_ROOT")
    return Path(env) if env else Path.home() / ".uwork-dev"


def accounts_root() -> Path:
    return data_root() / "accounts"


def account_dir(account_id: str) -> Path:
    if not _ACCOUNT_KEY_RE.match(account_id):
        raise ValueError(f"非法账号键（须 {ACCOUNT_KEY_PATTERN}）：{account_id!r}")
    return accounts_root() / account_id


def capabilities_dir(kind: str) -> Path:
    if kind not in _CAPABILITY_KINDS:
        raise ValueError(f"非法能力种类（须 skills/connectors/plugins）：{kind!r}")
    return data_root() / "capabilities" / kind


def account_skills_dir(account_id: str) -> Path:
    if not _ACCOUNT_KEY_RE.match(account_id):
        raise ValueError(f"非法账号键（须 {ACCOUNT_KEY_PATTERN}）：{account_id!r}")
    return account_dir(account_id) / "skills"


def plugin_data_dir(plugin_id: str) -> Path:
    """插件跨更新保留数据位（PLUGIN_DATA，§1.3；S2b 消费，S1 仅路径生成）。"""
    if not _CAPABILITY_ID_RE.match(plugin_id):
        raise ValueError(f"非法插件 ID（须 {ACCOUNT_KEY_PATTERN}）：{plugin_id!r}")
    return data_root() / "plugin-data" / plugin_id


def managed_bin_dir() -> Path:
    """CLI shim 目录（managed-bin，§1.3/§3.20.7；内核 spawn PATH 前置）。"""
    return data_root() / "managed-bin"


def quarantine_dir() -> Path:
    return data_root() / "quarantine"


def logs_dir() -> Path:
    return data_root() / "logs"


def crash_dir() -> Path:
    return data_root() / "crash"


def tmp_dir() -> Path:
    return data_root() / "tmp"


def capability_downloads_dir() -> Path:
    return data_root() / "cache" / "capability-downloads"


def import_staging_dir() -> Path:
    return data_root() / "cache" / "import-staging"


def update_staging_dir() -> Path:
    return data_root() / "cache" / "update-staging"


def local_data_clear_file() -> Path:
    return data_root() / "local-data-clear.json"


def account_notification_state_file(account_id: str) -> Path:
    if not _ACCOUNT_KEY_RE.match(account_id):
        raise ValueError(f"非法账号键（须 {ACCOUNT_KEY_PATTERN}）：{account_id!r}")
    return account_dir(account_id) / "notification-state.json"


def account_personal_preference_file(account_id: str) -> Path:
    if not _ACCOUNT_KEY_RE.match(account_id):
        raise ValueError(f"非法账号键（须 {ACCOUNT_KEY_PATTERN}）：{account_id!r}")
    return account_dir(account_id) / "personal-preference.json"


def account_user_hooks_file(account_id: str) -> Path:
    if not _ACCOUNT_KEY_RE.match(account_id):
        raise ValueError(f"非法账号键（须 {ACCOUNT_KEY_PATTERN}）：{account_id!r}")
    return account_dir(account_id) / "hooks" / "hooks.json"


def account_hook_data_dir(account_id: str) -> Path:
    if not _ACCOUNT_KEY_RE.match(account_id):
        raise ValueError(f"非法账号键（须 {ACCOUNT_KEY_PATTERN}）：{account_id!r}")
    return account_dir(account_id) / "hook-data"
