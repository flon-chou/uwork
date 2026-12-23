"""新任务默认目录（US-CLI-201；§11.18.5）。

内核**只读**设备设置（``settings.device.json`` 的 ``storage.default_base_path``），
在创建新任务绑定时使用 ``base/account_id/space_id``；既有 ``execution_root`` 快照
不改、不搬移文件。设备设置不存在时按登记缺省（OS 文档目录下的 ``UWork``）；
设备设置损坏时不吞掉已保存的目录：尽力抢救原文中的路径，抢救失败则拒绝创建
新任务根（未确认的新任务根拒绝），**不回落**临时目录或旧内部目录。

路径安全与主进程同口径（``space/folders.py`` 的系统目录黑名单复用），另覆盖：
Windows 卷类型（官方 ``GetDriveTypeW``；UNC 先识别，未知不伪称固定盘）与
macOS 挂载卷保守确认。
"""

from __future__ import annotations

import ctypes
import json
import os
import re
import sys
from pathlib import Path

from uwork_kernel.space.folders import _SYSTEM_DIR_DENYLIST

SETTINGS_FILE = "settings.device.json"
DEFAULT_BASE_DIR_NAME = "UWork"

# 错误码（登记见 §8.13 空间域错误码；§11.18.5 新增）
SPACE_DEFAULT_DIRECTORY_UNCONFIRMED = "SPACE_DEFAULT_DIRECTORY_UNCONFIRMED"
SPACE_DEFAULT_DIRECTORY_UNAVAILABLE = "SPACE_DEFAULT_DIRECTORY_UNAVAILABLE"

_STORAGE_PATH_PATTERN = re.compile(r'"default_base_path"\s*:\s*"([^"]*)"')


class DefaultDirectoryError(Exception):
    """默认目录域错误（带错误码，供上层映射 HTTP 状态）。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _default_base_path() -> Path:
    """登记缺省：OS 文档目录下的 UWork 子目录。"""
    home = Path.home()
    if sys.platform == "win32":
        documents = os.environ.get("USERPROFILE")
        base = Path(documents) / "Documents" if documents else home
    else:
        base = home / "Documents"
    return base / DEFAULT_BASE_DIR_NAME


def _salvage_storage_path(raw: str) -> Path | None:
    """从损坏原文抢救默认目录（不吞掉已保存的存储目录）。"""
    match = _STORAGE_PATH_PATTERN.search(raw)
    if match is None:
        return None
    candidate = Path(match.group(1).strip())
    if not candidate.is_absolute():
        return None
    return candidate


def read_configured_base_path(data_root: Path) -> Path | None:
    """读取设备设置中的默认目录。

    返回 ``None`` 表示「配置不可用且未能抢救」——调用方须拒绝创建新任务根。
    设置文件不存在时返回登记缺省目录。
    """
    settings_file = data_root / SETTINGS_FILE
    if not settings_file.is_file():
        return _default_base_path()
    try:
        raw = settings_file.read_text(encoding="utf-8")
    except OSError:
        return None
    try:
        parsed = json.loads(raw)
    except (ValueError, TypeError):
        salvaged = _salvage_storage_path(raw)
        return salvaged if salvaged is not None else None
    if not isinstance(parsed, dict):
        return None
    storage = parsed.get("storage")
    if not isinstance(storage, dict):
        return _default_base_path()
    value = storage.get("default_base_path")
    if value is None:
        return _default_base_path()
    if not isinstance(value, str) or not value.strip():
        return None
    candidate = Path(value.strip())
    if not candidate.is_absolute():
        return None
    return candidate


def _is_user_owned(path: Path) -> bool:
    """当前用户自有且非全局可写的目录（如 macOS /var/folders、Linux 用户临时目录）。

    这类目录虽位于系统根之下，但不是系统状态，允许作为用户自选目录。
    """
    try:
        stats = path.stat()
    except OSError:
        return False
    if sys.platform == "win32":
        return False
    try:
        if stats.st_uid != os.getuid():
            return False
    except AttributeError:  # pragma: no cover - 无 getuid 的平台
        return False
    return not (stats.st_mode & 0o002)


def _is_system_directory(target: Path) -> bool:
    """系统目录判定：**目录树**比对（不只字符串相等），覆盖 macOS /var→/private/var 双形态。

    系统根（``/``、``/var``、``/tmp`` 等）之下，若目标本身是当前用户自有且非全局
    可写的目录，则不算系统目录（用户自选目录允许）；其余（系统状态目录）一律拒绝。
    """
    try:
        resolved = target.resolve()
    except OSError:
        resolved = target
    for denied in _SYSTEM_DIR_DENYLIST:
        denied_path = Path(denied)
        try:
            denied_resolved = denied_path.resolve()
        except OSError:
            denied_resolved = denied_path
        if resolved == denied_resolved:
            return True
        try:
            resolved.relative_to(denied_resolved)
        except ValueError:
            continue
        if _is_user_owned(resolved):
            continue
        return True
    return False


def _is_inside_data_root(target: Path, data_root: Path) -> bool:
    try:
        resolved = target.resolve()
    except OSError:
        resolved = target
    try:
        root = data_root.resolve()
    except OSError:
        root = data_root
    if resolved == root:
        return True
    try:
        resolved.relative_to(root)
    except ValueError:
        return False
    return True


# Windows GetDriveTypeW 返回值
_DRIVE_UNKNOWN = 0
_DRIVE_NO_ROOT_DIR = 1
_DRIVE_REMOVABLE = 2
_DRIVE_FIXED = 3
_DRIVE_REMOTE = 4
_DRIVE_CDROM = 5
_DRIVE_RAMDISK = 6


def _windows_drive_type(path: Path) -> int:
    """官方 GetDriveTypeW；非 Windows 或调用失败返回未知（不伪称固定盘）。"""
    if sys.platform != "win32":
        return _DRIVE_UNKNOWN
    root = os.path.splitdrive(str(path))[0]
    if not root:
        return _DRIVE_UNKNOWN
    try:
        kernel32 = ctypes.windll.kernel32
        get_drive_type = kernel32.GetDriveTypeW
        get_drive_type.restype = ctypes.c_uint
        get_drive_type.argtypes = [ctypes.c_wchar_p]
        return int(get_drive_type(f"{root}\\"))  # 卷根须带尾部反斜杠
    except (AttributeError, OSError, ValueError):
        return _DRIVE_UNKNOWN


def _is_network_or_removable(path: Path) -> bool:
    """网络盘/可移动盘判定（保守）：需人工确认才可作为默认目录。"""
    raw = str(path)
    if raw.startswith("\\\\"):
        return True  # UNC 网络路径
    drive_type = _windows_drive_type(path)
    if drive_type in (_DRIVE_REMOVABLE, _DRIVE_REMOTE, _DRIVE_RAMDISK, _DRIVE_CDROM):
        return True
    if drive_type == _DRIVE_FIXED:
        return False  # FIXED 也不保证非 USB，但不按移动盘拦截
    if drive_type in (_DRIVE_UNKNOWN, _DRIVE_NO_ROOT_DIR):
        return False  # 未知不伪称固定盘，也不误判为移动盘
    if sys.platform == "darwin":
        parts = path.resolve().parts
        if len(parts) >= 2 and parts[0] == "/" and parts[1] == "Volumes":
            return True
    return False


def resolve_task_root(data_root: Path, account_id: str, space_id: str) -> Path:
    """解析并创建新任务的执行根（``base/account_id/space_id``）。

    既有任务的 ``execution_root`` 快照不走本函数（§11.18.5：改动只影响之后新建的任务）。
    """
    configured = read_configured_base_path(data_root)
    if configured is None:
        raise DefaultDirectoryError(
            SPACE_DEFAULT_DIRECTORY_UNCONFIRMED,
            "默认任务目录未确认（设备设置文件无法读取），请在设置中重新选择后创建新任务。",
        )
    if _is_system_directory(configured):
        raise DefaultDirectoryError(
            SPACE_DEFAULT_DIRECTORY_UNAVAILABLE,
            f"默认任务目录位于系统目录，不可使用：{configured}",
        )
    if _is_inside_data_root(configured, data_root):
        raise DefaultDirectoryError(
            SPACE_DEFAULT_DIRECTORY_UNAVAILABLE,
            f"默认任务目录位于应用数据目录内，不可使用：{configured}",
        )
    if _is_network_or_removable(configured):
        raise DefaultDirectoryError(
            SPACE_DEFAULT_DIRECTORY_UNAVAILABLE,
            f"默认任务目录位于网络盘或可移动盘，请改选本机固定目录：{configured}",
        )
    root = configured / account_id / space_id
    try:
        root.mkdir(parents=True, exist_ok=True)
    except OSError as error:
        raise DefaultDirectoryError(
            SPACE_DEFAULT_DIRECTORY_UNAVAILABLE,
            f"默认任务目录不可创建：{root}（{error.strerror or 'unknown'}）",
        ) from error
    return root


def default_base_path(data_root: Path) -> Path:
    """当前生效的默认目录（读取用；与 resolve_task_root 同源）。"""
    configured = read_configured_base_path(data_root)
    return configured if configured is not None else _default_base_path()


__all__ = [
    "SPACE_DEFAULT_DIRECTORY_UNAVAILABLE",
    "SPACE_DEFAULT_DIRECTORY_UNCONFIRMED",
    "DefaultDirectoryError",
    "default_base_path",
    "read_configured_base_path",
    "resolve_task_root",
]
