"""账号目录与本地双库的登录后初始化（控制面代理回调）。"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

ACCOUNT_READY_PATHS = frozenset({"/v1/auth/register/email", "/v1/auth/login/email"})


def account_ready_hook(
    account_dir_of: Callable[[str], Path], init_databases: Callable[[Path], None]
) -> Callable[[str], None]:
    def hook(account_id: str) -> None:
        directory = account_dir_of(account_id)
        init_databases(directory)

    return hook
