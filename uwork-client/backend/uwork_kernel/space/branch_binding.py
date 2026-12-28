"""分支任务空间绑定（US-CLI-215；§8.14.1；§8.3/§8.6）。

来源绑定自定义空间时沿用同一空间与执行根快照；来源绑定默认空间时为分支新建
同根默认空间并复制文件夹绑定（不共用专属默认空间，避免来源删除级联带走分支
空间）。不复制磁盘文件；失败清理本次新建空间与绑定行。
"""

from __future__ import annotations

import base64
import hashlib
import secrets
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

from uwork_kernel.platform.db import tx_db
from uwork_kernel.platform.errors import SPACE_SESSION_UNBOUND
from uwork_kernel.space.crud import SpaceError
from uwork_kernel.space.manager import PreparedSessionBinding


def _default_space_id(account_id: str, owner_key: str) -> str:
    """与 ``space.manager`` 同算法的确定性默认空间 ID。"""
    digest = hashlib.sha256(f"{account_id}:{owner_key}".encode()).digest()
    return base64.b32encode(digest).decode("ascii").rstrip("=").lower()[:12]


def _next_default_name(conn: sqlite3.Connection, account_id: str) -> str:
    """与 ``SpaceCrudManager._next_default_name`` 同口径的默认空间名。"""
    prefix = datetime.now().strftime("%Y%m%d%H%M")
    rows = conn.execute(
        "SELECT name FROM business_space"
        " WHERE owner_id=? AND kind='default' AND name LIKE ?",
        (account_id, f"{prefix}-%"),
    ).fetchall()
    taken = {str(row[0]) for row in rows}
    index = len(taken)
    while f"{prefix}-{index}" in taken:
        index += 1
    return f"{prefix}-{index}"


def _copy_folders(
    conn: sqlite3.Connection, source_space_id: str, target_space_id: str
) -> None:
    """把一个空间的文件夹绑定行复制到同设备同路径的新默认空间（仅元数据）。"""
    rows = conn.execute(
        "SELECT path, real_path, alias, mode, is_primary, device_id, added_at"
        " FROM business_space_folder WHERE space_id=? ORDER BY added_at, id",
        (source_space_id,),
    ).fetchall()
    for row in rows:
        folder_id = "fld" + secrets.token_hex(6)
        conn.execute(
            "INSERT INTO business_space_folder"
            " (id, space_id, path, real_path, alias, mode, is_primary, device_id, added_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                folder_id,
                target_space_id,
                row[0],
                row[1],
                row[2],
                row[3],
                row[4],
                row[5],
                row[6],
            ),
        )


def prepare_branch_binding(
    db_path: Path,
    account_id: str,
    source_session_id: str,
    *,
    workspace_id: str,
    owner_key: str,
) -> PreparedSessionBinding:
    """按来源会话的空间与执行根快照构造分支绑定预检快照。"""
    with tx_db(db_path) as conn:
        row = conn.execute(
            "SELECT space_id, execution_root, device_id FROM business_space_session"
            " WHERE session_id=?",
            (source_session_id,),
        ).fetchone()
        if row is None:
            raise SpaceError(
                SPACE_SESSION_UNBOUND,
                f"来源会话未建立空间关联：{source_session_id}（§8.3）",
            )
        space_id, execution_root, device_id = str(row[0]), str(row[1]), str(row[2])
        space = conn.execute(
            "SELECT kind FROM business_space WHERE id=?", (space_id,)
        ).fetchone()
        if space is None:
            raise LookupError(f"空间不存在或已删除：{space_id}")
        if str(space[0]) != "default":
            return PreparedSessionBinding(
                space_id=space_id,
                workspace_id=workspace_id,
                execution_root=execution_root,
                device_id=device_id,
                default_owner_key=None,
                created_default=False,
            )
        new_space_id = _default_space_id(account_id, owner_key)
        existing = conn.execute(
            "SELECT default_session_id FROM business_space WHERE id=?",
            (new_space_id,),
        ).fetchone()
        if existing is not None and existing[0] is not None and str(existing[0]) != owner_key:
            raise SpaceError(
                SPACE_SESSION_UNBOUND,
                f"分支默认空间已被占用：{new_space_id}",
            )
        if existing is None:
            now = datetime.now(UTC).isoformat()
            conn.execute(
                "INSERT INTO business_space"
                " (id, owner_type, owner_id, name, kind, default_session_id, status,"
                "  folder_limit, created_at, updated_at)"
                " VALUES (?, 'account', ?, ?, 'default', ?, 'active', 16, ?, ?)",
                (
                    new_space_id,
                    account_id,
                    _next_default_name(conn, account_id),
                    owner_key,
                    now,
                    now,
                ),
            )
            _copy_folders(conn, space_id, new_space_id)
        else:
            (folders,) = conn.execute(
                "SELECT COUNT(*) FROM business_space_folder WHERE space_id=?",
                (new_space_id,),
            ).fetchone() or (0,)
            if int(folders) == 0:
                _copy_folders(conn, space_id, new_space_id)
    return PreparedSessionBinding(
        space_id=new_space_id,
        workspace_id=workspace_id,
        execution_root=execution_root,
        device_id=device_id,
        default_owner_key=owner_key,
        created_default=True,
    )


def cleanup_branch_binding(
    db_path: Path, session_id: str, *, created_default_space_id: str | None = None
) -> None:
    """失败清理：删会话绑定行；本次新建默认空间且无其他会话绑定时一并删除。"""
    with tx_db(db_path) as conn:
        conn.execute(
            "DELETE FROM business_space_session WHERE session_id=?", (session_id,)
        )
        if created_default_space_id is None:
            return
        others = conn.execute(
            "SELECT 1 FROM business_space_session WHERE space_id=? LIMIT 1",
            (created_default_space_id,),
        ).fetchone()
        if others is not None:
            return
        conn.execute(
            "DELETE FROM business_space_folder WHERE space_id=?",
            (created_default_space_id,),
        )
        conn.execute(
            "DELETE FROM business_space WHERE id=? AND kind='default'",
            (created_default_space_id,),
        )


__all__ = [
    "cleanup_branch_binding",
    "prepare_branch_binding",
]
