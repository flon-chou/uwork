"""工作区文件清单与空间内文件解根（附件整改 W 泳道；设计 §13.7/§13.9）。

绑定空间根＝本机主文件夹，未绑定回落账号层空间目录（与绑定期解析同口径）。
清单逐层列目录、不整树递归：只呈现根内条目，指向根外的符号链接与 hard deny
命中项不进入清单；``..``、绝对路径与盘符路径一律拒绝。space-file 登记把相对
路径解回根内真实路径后交既有附件登记编排——绝对路径不出内核/main。
"""

from __future__ import annotations

import mimetypes
import stat as stat_module
from pathlib import Path, PureWindowsPath

from uwork_kernel.platform import path_policy
from uwork_kernel.platform.db import connect_db
from uwork_kernel.platform.device import read_device_record
from uwork_kernel.space.crud import SPACE_EXECUTION_ROOT_UNAVAILABLE, SpaceCrudManager, SpaceError

SPACE_FILE_OUT_OF_SCOPE = "SPACE_FILE_OUT_OF_SCOPE"

# 错误码→HTTP 状态（spaces 路由与 space-file 登记共用；422=路径校验不通过）
SPACE_FILES_STATUS_BY_CODE: dict[str, int] = {SPACE_FILE_OUT_OF_SCOPE: 422}


def current_device_id(account_id: str) -> str | None:
    """本账号已登记设备号（与空间绑定的设备维度同源）；未登记返回 None。"""
    record = read_device_record()
    entry = record.accounts.get(account_id) if record is not None else None
    return entry.device_id if entry is not None else None


def space_root(manager: SpaceCrudManager, space_id: str) -> Path:
    """绑定空间根：本机主文件夹优先，未绑定回落账号层空间目录（§8.3）。"""
    manager.get_space(space_id)  # 空间不存在/已删除→LookupError（端点 404）
    device_id = current_device_id(manager.account_id)
    if device_id is not None:
        with connect_db(manager.account_dir / "platform.db") as conn:
            row = conn.execute(
                "SELECT real_path FROM business_space_folder"
                " WHERE space_id=? AND device_id=? AND is_primary=1",
                (space_id, device_id),
            ).fetchone()
        if row is not None:
            root = Path(str(row[0]))
            if not root.is_dir():
                raise SpaceError(
                    SPACE_EXECUTION_ROOT_UNAVAILABLE,
                    f"空间主文件夹不可用：{root}（请重新绑定文件夹）",
                )
            return root
    return manager.account_dir / "spaces" / space_id


def list_space_files(
    manager: SpaceCrudManager, space_id: str, rel_path: str = ""
) -> dict[str, object]:
    """绑定空间根内逐层列目录（相对路径寻址；条目含 name/rel_path/is_dir/size/mime）。"""
    root = space_root(manager, space_id)
    parts = _rel_parts(rel_path)
    if not root.is_dir():
        # 未绑定文件夹且账号层空间目录尚未建立＝空空间（不代建目录）
        if parts:
            raise LookupError(f"路径不存在或不可访问：{rel_path}")
        return {"path": "", "entries": []}
    root = root.resolve()
    directory = _resolve_under(root, rel_path, want_directory=True)
    entries: list[dict[str, object]] = []
    for child in directory.iterdir():
        try:
            real = child.resolve(strict=True)
        except OSError:
            continue  # 断链或列目录竞态：不呈现
        try:
            real.relative_to(root)
        except ValueError:
            continue  # 指向根外的符号链接不外显
        if path_policy.hard_denied(str(real)):
            continue
        info = real.stat()
        is_dir = stat_module.S_ISDIR(info.st_mode)
        guessed = mimetypes.guess_type(child.name)[0] if not is_dir else None
        entries.append(
            {
                "name": child.name,
                "rel_path": "/".join((*parts, child.name)),
                "is_dir": is_dir,
                "size": 0 if is_dir else int(info.st_size),
                "mime": "" if is_dir else (guessed or "application/octet-stream"),
            }
        )
    entries.sort(key=lambda entry: (not bool(entry["is_dir"]), str(entry["name"]).casefold()))
    return {"path": "/".join(parts), "entries": entries}


def resolve_space_file(manager: SpaceCrudManager, space_id: str, rel_path: str) -> Path:
    """空间内文件解根（space-file 登记入口）：相对路径→根内真实文件路径。"""
    if not _rel_parts(rel_path):
        raise SpaceError(SPACE_FILE_OUT_OF_SCOPE, "缺少文件相对路径")
    root = space_root(manager, space_id).resolve()
    if not root.is_dir():
        raise LookupError(f"空间目录不存在：{space_id}")
    return _resolve_under(root, rel_path, want_directory=False)


def _rel_parts(rel_path: str) -> tuple[str, ...]:
    """相对路径归一：绝对路径/盘符/``..`` 一律拒绝（清单与登记同门）。"""
    text = rel_path.replace("\\", "/")
    if text.startswith("/") or PureWindowsPath(rel_path).drive:
        raise SpaceError(SPACE_FILE_OUT_OF_SCOPE, f"仅接受空间内相对路径：{rel_path}")
    parts = tuple(part for part in text.split("/") if part not in ("", "."))
    if any(part == ".." for part in parts):
        raise SpaceError(SPACE_FILE_OUT_OF_SCOPE, f"路径不得越出空间根：{rel_path}")
    return parts


def _resolve_under(root: Path, rel_path: str, *, want_directory: bool) -> Path:
    """根内解析：realpath 后须仍在根内、不命中 hard deny，且类型符合预期。"""
    target = root.joinpath(*_rel_parts(rel_path))
    try:
        real = target.resolve(strict=True)
    except OSError as exc:
        raise LookupError(f"路径不存在或不可访问：{rel_path or '/'}") from exc
    try:
        real.relative_to(root)
    except ValueError as exc:
        raise SpaceError(
            SPACE_FILE_OUT_OF_SCOPE, f"路径越出空间根（含符号链接指向根外）：{rel_path}"
        ) from exc
    if path_policy.hard_denied(str(real)):
        raise SpaceError(SPACE_FILE_OUT_OF_SCOPE, f"路径命中硬拒清单：{rel_path}")
    if want_directory and not real.is_dir():
        raise SpaceError(SPACE_FILE_OUT_OF_SCOPE, f"目标不是目录：{rel_path}")
    if not want_directory and real.is_dir():
        raise SpaceError(SPACE_FILE_OUT_OF_SCOPE, f"目标是目录而非文件：{rel_path}")
    return real