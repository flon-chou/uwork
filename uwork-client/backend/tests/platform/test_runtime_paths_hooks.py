"""用户级 hooks 路径判据（§1.3/§1.4；账号层派生，入口与账号目录同口径校验）。"""

from pathlib import Path

import pytest

from uwork_kernel.platform import runtime_paths

ACCOUNT = "qz4m2xk7ab3c"


@pytest.fixture(autouse=True)
def _dev_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path))
    return tmp_path


def test_account_user_hooks_file(tmp_path: Path) -> None:
    assert runtime_paths.account_user_hooks_file(ACCOUNT) == (
        tmp_path / "accounts" / ACCOUNT / "hooks" / "hooks.json"
    )


def test_account_hook_data_dir(tmp_path: Path) -> None:
    assert runtime_paths.account_hook_data_dir(ACCOUNT) == (
        tmp_path / "accounts" / ACCOUNT / "hook-data"
    )


@pytest.mark.parametrize(
    "bad",
    ["", "short1", "QZ4M2XK7AB3C", "qz4m2xk7ab3c0", "018945abcdef", "qz4m2xk7ab3"],
)
def test_account_user_hooks_file_rejects_invalid_key(bad: str) -> None:
    with pytest.raises(ValueError):
        runtime_paths.account_user_hooks_file(bad)


@pytest.mark.parametrize(
    "bad",
    ["", "short1", "QZ4M2XK7AB3C", "qz4m2xk7ab3c0", "018945abcdef", "qz4m2xk7ab3"],
)
def test_account_hook_data_dir_rejects_invalid_key(bad: str) -> None:
    with pytest.raises(ValueError):
        runtime_paths.account_hook_data_dir(bad)