"""runtime_paths 判据（§1.3 抽样 + §2.3.4 目录名规则；Task 4）。"""

from pathlib import Path

import pytest

from uwork_kernel.platform import runtime_paths


@pytest.fixture(autouse=True)
def _dev_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path))
    return tmp_path


def test_data_root_env_override(tmp_path: Path) -> None:
    assert runtime_paths.data_root() == tmp_path


def test_default_dev_root(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("UWORK_DATA_ROOT", raising=False)
    assert runtime_paths.data_root() == Path.home() / ".uwork-dev"


def test_account_dir_layout(tmp_path: Path) -> None:
    assert runtime_paths.account_dir("qz4m2xk7ab3c") == (
        tmp_path / "accounts" / "qz4m2xk7ab3c"
    )
    assert (runtime_paths.account_dir("qz4m2xk7ab3c") / "platform.db") == (
        tmp_path / "accounts" / "qz4m2xk7ab3c" / "platform.db"
    )


@pytest.mark.parametrize(
    "bad",
    ["", "short1", "QZ4M2XK7AB3C", "qz4m2xk7ab3c0", "018945abcdef", "qz4m2xk7ab3"],
)
def test_account_dir_rejects_invalid_key(bad: str) -> None:
    with pytest.raises(ValueError):
        runtime_paths.account_dir(bad)


def test_capabilities_dir(tmp_path: Path) -> None:
    assert runtime_paths.capabilities_dir("skills") == tmp_path / "capabilities" / "skills"
    with pytest.raises(ValueError):
        runtime_paths.capabilities_dir("other")


def test_account_skills_dir(tmp_path: Path) -> None:
    """自持技能目录（§1.3）：账号层派生目录，入口与账号目录同口径校验。"""
    assert runtime_paths.account_skills_dir("qz4m2xk7ab3c") == (
        tmp_path / "accounts" / "qz4m2xk7ab3c" / "skills"
    )
    with pytest.raises(ValueError):
        runtime_paths.account_skills_dir("short1")


def test_account_personal_preference_file(tmp_path: Path) -> None:
    """账号级个人偏好文件（§1.3/§11.19）：账号层派生，入口与账号目录同口径校验。"""
    assert runtime_paths.account_personal_preference_file("qz4m2xk7ab3c") == (
        tmp_path / "accounts" / "qz4m2xk7ab3c" / "personal-preference.json"
    )
    with pytest.raises(ValueError):
        runtime_paths.account_personal_preference_file("short1")


@pytest.mark.parametrize(
    "bad",
    ["", "short1", "QZ4M2XK7AB3C", "qz4m2xk7ab3c0", "018945abcdef", "qz4m2xk7ab3"],
)
def test_account_personal_preference_file_rejects_invalid_key(bad: str) -> None:
    with pytest.raises(ValueError):
        runtime_paths.account_personal_preference_file(bad)


def test_quarantine_dir(tmp_path: Path) -> None:
    assert runtime_paths.quarantine_dir() == tmp_path / "quarantine"
