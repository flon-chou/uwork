"""空间文件夹绑定/解绑/主文件夹（T-a03；US-CLI-12/13/15；§8.2/§8.5-L1/§8.13）。

spaces.py 续扩触 400 行的第二个拆分产物（计划 §7 预算台账口径）：
``business_space_folder`` 的绑定校验（L1）、判重、设主、解绑与
``/v1/spaces/{id}/folders`` 端点族落本模块。

- L1 红线（§8.5）：存在/可读/非数据根内任何目录/非记忆根/非系统目录；
  真实路径归一（``Path.resolve()``，符号链接归一）后判重。
- 首绑默认主（§8.2 一空间一主按设备；并发首绑撞部分索引回落非主）；
  设主＝同事务清位＋置位，并发不变量由 ``uq_space_primary`` 部分索引兜底。
- 解绑：主文件夹须先指定新主（SPACE_PRIMARY_REQUIRED）；被执行根持久化
  引用的文件夹拒绝并附占用会话清单（SPACE_FOLDER_IN_USE，§8.3「查询持久化
  execution_root 引用，不以缓存是否命中判断占用」）；磁盘文件一律保留。
- 换机探测标 broken＝列表时按本机路径存在性派生 ``available``（DDL 零增量，
  不落库）。网络盘/可移动盘绑定需确认（``confirmed``），探测为保守启发式。
"""

from __future__ import annotations

import contextlib
import os
import secrets
import sqlite3
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel import runtime_paths
from uwork_kernel.spaces_crud import (
    _SPACE_ID_ALPHABET,
    SPACE_FOLDER_OUT_OF_SCOPE,
    SPACE_LIMIT_REACHED,
    SPACE_NAME_TAKEN,
    SpaceCrudManager,
    SpaceError,
    _utc_now,
)

SPACE_FOLDER_DUPLICATE = "SPACE_FOLDER_DUPLICATE"
SPACE_FOLDER_IN_USE = "SPACE_FOLDER_IN_USE"
SPACE_PRIMARY_REQUIRED = "SPACE_PRIMARY_REQUIRED"

# 错误码→HTTP 状态映射（§8.13 登记语义；422=红线校验、409=状态冲突）
FOLDER_STATUS_BY_CODE: dict[str, int] = {
    SPACE_FOLDER_OUT_OF_SCOPE: 422,
    SPACE_FOLDER_DUPLICATE: 409,
    SPACE_FOLDER_IN_USE: 409,
    SPACE_PRIMARY_REQUIRED: 409,
    SPACE_LIMIT_REACHED: 409,
    SPACE_NAME_TAKEN: 409,
}

# L1 系统目录黑名单（§8.5「非系统目录」；posix/darwin 保守集，根目录自身同拒）
_SYSTEM_DIR_DENYLIST: frozenset[str] = frozenset(
    {
        "/",
        "/System",
        "/Library",
        "/Applications",
        "/usr",
        "/etc",
        "/private/etc",
        "/bin",
        "/sbin",
        "/var",
        "/dev",
        "/proc",
        "/sys",
    }
)


def _new_folder_id() -> str:
    return "fld" + "".join(secrets.choice(_SPACE_ID_ALPHABET) for _ in range(9))


def _looks_removable(resolved: Path) -> bool:
    """网络盘/可移动盘保守启发式（darwin /Volumes 挂载点、Windows UNC/软驱）。"""
    parts = resolved.parts
    if len(parts) >= 2 and parts[0] == "/" and parts[1] == "Volumes":
        return True  # 挂载卷（含网络盘/可移动盘）；启动卷一般不在此绑定场景
    raw_str = str(resolved)
    if raw_str.startswith("\\\\"):  # Windows UNC 网络路径
        return True
    return raw_str[:3].lower() in ("a:\\", "b:\\")  # 软驱位


@dataclass(frozen=True)
class FolderRow:
    """business_space_folder 行视图＋本机可用性派生位（换机探测 broken 语义）。"""

    id: str
    space_id: str
    path: str
    real_path: str
    alias: str | None
    mode: str
    is_primary: bool
    device_id: str
    added_at: str
    available: bool


def _folder_view(row: FolderRow) -> dict[str, object]:
    return {
        "id": row.id,
        "space_id": row.space_id,
        "path": row.path,
        "real_path": row.real_path,
        "alias": row.alias,
        "mode": row.mode,
        "is_primary": row.is_primary,
        "device_id": row.device_id,
        "added_at": row.added_at,
        "available": row.available,  # 换机/失效探测（派生，不落库）
    }


class SpaceFolderManager(SpaceCrudManager):
    """文件夹绑定域（继承 CRUD 基座；会话关联主体仍居 spaces.py）。"""

    def bind_folder(
        self,
        space_id: str,
        real_path: str,
        device_id: str | None = None,
        *,
        confirmed: bool = False,
    ) -> FolderRow:
        """绑定本机目录（L1 校验＋归一判重＋上限；首绑默认主，§8.5/§8.2）。"""
        if device_id is None:
            device_id = self._require_device_id()
        raw = Path(real_path).expanduser()
        if not raw.is_dir():
            raise SpaceError(
                SPACE_FOLDER_OUT_OF_SCOPE, f"绑定目标不存在或不是目录：{real_path}"
            )
        resolved = raw.resolve()
        if not os.access(resolved, os.R_OK):
            raise SpaceError(SPACE_FOLDER_OUT_OF_SCOPE, f"绑定目标不可读：{resolved}")
        self._ensure_out_of_redline(resolved)
        if _looks_removable(resolved) and not confirmed:
            raise ValueError(
                "网络盘/可移动盘绑定后路径可能失效，请确认后携带 confirmed 重试"
            )
        with contextlib.closing(self._connect()) as conn:
            with conn:
                space = self._load_space(conn, space_id)  # 组织缓存行同样可绑（§8.8）
                dup = conn.execute(
                    "SELECT 1 FROM business_space_folder"
                    " WHERE space_id=? AND device_id=? AND real_path=?",
                    (space_id, device_id, str(resolved)),
                ).fetchone()
                if dup is not None:
                    raise SpaceError(
                        SPACE_FOLDER_DUPLICATE,
                        f"同真实路径已绑定本空间：{resolved}（§8.2 判重）",
                    )
                (count,) = conn.execute(
                    "SELECT COUNT(*) FROM business_space_folder WHERE space_id=?",
                    (space_id,),
                ).fetchone() or (0,)
                if int(count) >= space.folder_limit:
                    raise SpaceError(
                        SPACE_LIMIT_REACHED,
                        f"空间文件夹已达上限 {space.folder_limit} 个（§8.2）",
                    )
                has_primary = (
                    conn.execute(
                        "SELECT 1 FROM business_space_folder"
                        " WHERE space_id=? AND device_id=? AND is_primary=1",
                        (space_id, device_id),
                    ).fetchone()
                    is not None
                )
                return self._insert_folder(
                    conn, space_id, str(raw), str(resolved), device_id,
                    is_primary=not has_primary,
                )

    def list_folders(self, space_id: str) -> list[FolderRow]:
        """绑定清单（含本机可用性派生：换机/失效即 available=False）。"""
        with contextlib.closing(self._connect()) as conn:
            self._load_space(conn, space_id)
            rows = conn.execute(
                "SELECT id, space_id, path, real_path, alias, mode, is_primary,"
                " device_id, added_at FROM business_space_folder"
                " WHERE space_id=? ORDER BY added_at",
                (space_id,),
            ).fetchall()
        return [self._folder_row(row) for row in rows]

    def set_primary(self, space_id: str, folder_id: str) -> FolderRow:
        """设主（每设备一主）：同事务清位＋置位；并发兜底=部分索引。"""
        with contextlib.closing(self._connect()) as conn:
            with conn:
                folder = self._load_folder(conn, space_id, folder_id)
                conn.execute(
                    "UPDATE business_space_folder SET is_primary=0"
                    " WHERE space_id=? AND device_id=? AND is_primary=1",
                    (space_id, folder.device_id),
                )
                conn.execute(
                    "UPDATE business_space_folder SET is_primary=1 WHERE id=?",
                    (folder_id,),
                )
            return self._folder_row(
                conn.execute(
                    "SELECT id, space_id, path, real_path, alias, mode, is_primary,"
                    " device_id, added_at FROM business_space_folder WHERE id=?",
                    (folder_id,),
                ).fetchone()
            )

    def unbind(self, space_id: str, folder_id: str) -> None:
        """解绑（磁盘文件保留）：主文件夹先指定新主；执行根占用列会话拒绝。"""
        with contextlib.closing(self._connect()) as conn:
            with conn:
                folder = self._load_folder(conn, space_id, folder_id)
                if folder.is_primary:
                    raise SpaceError(
                        SPACE_PRIMARY_REQUIRED,
                        "解绑主文件夹前须先指定新主文件夹（§8.2）",
                    )
                sessions = conn.execute(
                    "SELECT session_id, execution_root FROM business_space_session"
                    " WHERE space_id=?",
                    (space_id,),
                ).fetchall()
                normalized = Path(folder.real_path)
                occupied = [
                    str(row[0])
                    for row in sessions
                    if Path(str(row[1])).resolve() == normalized
                ]
                if occupied:
                    raise SpaceError(
                        SPACE_FOLDER_IN_USE,
                        f"文件夹被执行根占用（{len(occupied)} 个会话）："
                        "请先迁移会话再解绑（§8.3）",
                        extra={"occupied_by": occupied},
                    )
                conn.execute(
                    "DELETE FROM business_space_folder WHERE id=?", (folder_id,)
                )

    # —— 内部设施 ——

    def _ensure_out_of_redline(self, resolved: Path) -> None:
        """L1 红线（§8.5）：数据根内任何目录、记忆根、系统目录不可绑定。"""
        data_root = runtime_paths.data_root().resolve()
        if resolved == data_root or data_root in resolved.parents:
            raise SpaceError(
                SPACE_FOLDER_OUT_OF_SCOPE,
                "数据根内的目录不可绑定为工作文件夹（§8.5 L1 红线）",
            )
        memory_root = (self.account_dir / "memory").resolve()
        if resolved == memory_root or memory_root in resolved.parents:
            raise SpaceError(
                SPACE_FOLDER_OUT_OF_SCOPE,
                "记忆根不可绑定为工作文件夹（§8.5 L1 红线）",
            )
        if str(resolved) in _SYSTEM_DIR_DENYLIST:
            raise SpaceError(
                SPACE_FOLDER_OUT_OF_SCOPE, f"系统目录不可绑定：{resolved}（§8.5 L1）"
            )

    def _insert_folder(
        self,
        conn: sqlite3.Connection,
        space_id: str,
        path: str,
        real_path: str,
        device_id: str,
        *,
        is_primary: bool,
    ) -> FolderRow:
        while True:
            folder_id = _new_folder_id()
            (taken,) = conn.execute(
                "SELECT 1 FROM business_space_folder WHERE id=?", (folder_id,)
            ).fetchone() or (None,)
            if not taken:
                break
        try:
            conn.execute(
                "INSERT INTO business_space_folder"
                " (id, space_id, path, real_path, alias, mode, is_primary, device_id,"
                "  added_at) VALUES (?, ?, ?, ?, NULL, 'readwrite', ?, ?, ?)",
                (folder_id, space_id, path, real_path, int(is_primary), device_id,
                 _utc_now()),
            )
        except sqlite3.IntegrityError as exc:
            # 并发撞 uq_space_folder（判重）或 uq_space_primary（并发首绑）
            if is_primary:
                return self._insert_folder(
                    conn, space_id, path, real_path, device_id, is_primary=False
                )  # 并发首绑：对方已成主，本绑定回落非主（§8.2 仅一主）
            raise SpaceError(
                SPACE_FOLDER_DUPLICATE, f"同真实路径已绑定本空间：{real_path}（§8.2 判重）"
            ) from exc
        return FolderRow(
            id=folder_id,
            space_id=space_id,
            path=path,
            real_path=real_path,
            alias=None,
            mode="readwrite",
            is_primary=is_primary,
            device_id=device_id,
            added_at=_utc_now(),
            available=True,
        )

    def _load_folder(
        self, conn: sqlite3.Connection, space_id: str, folder_id: str
    ) -> FolderRow:
        row = conn.execute(
            "SELECT id, space_id, path, real_path, alias, mode, is_primary,"
            " device_id, added_at FROM business_space_folder"
            " WHERE id=? AND space_id=?",
            (folder_id, space_id),
        ).fetchone()
        if row is None:
            raise LookupError(f"文件夹不存在或不属于该空间：{folder_id}")
        return self._folder_row(row)

    @staticmethod
    def _folder_row(row: Sequence[object]) -> FolderRow:
        return FolderRow(
            id=str(row[0]),
            space_id=str(row[1]),
            path=str(row[2]),
            real_path=str(row[3]),
            alias=None if row[4] is None else str(row[4]),
            mode=str(row[5]),
            is_primary=bool(row[6]),
            device_id=str(row[7]),
            added_at=str(row[8]),
            available=Path(str(row[3])).is_dir(),  # 换机探测（派生位）
        )


class BindFolderPayload(BaseModel):
    """绑定请求体（confirmed=网络盘/可移动盘绑定确认，§8.5-L1）。"""

    real_path: str
    confirmed: bool = False


def register_space_folder_routes(router: APIRouter, manager: SpaceFolderManager) -> None:
    """§8.13 文件夹端点族（GET/POST/DELETE folders、POST primary）。"""

    @router.get("/v1/spaces/{space_id}/folders")
    def list_folders(space_id: str) -> dict[str, object]:
        try:
            return {"folders": [_folder_view(row) for row in manager.list_folders(space_id)]}
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc

    @router.post("/v1/spaces/{space_id}/folders")
    def bind_folder(space_id: str, payload: BindFolderPayload) -> dict[str, object]:
        try:
            return _folder_view(
                manager.bind_folder(space_id, payload.real_path, confirmed=payload.confirmed)
            )
        except SpaceError as exc:
            detail: dict[str, object] = {"code": exc.code, "message": exc.message}
            if exc.extra:
                detail.update(exc.extra)
            raise HTTPException(
                status_code=FOLDER_STATUS_BY_CODE.get(exc.code, 400), detail=detail
            ) from exc
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail={"message": str(exc)}) from exc
        except sqlite3.Error as exc:
            raise HTTPException(
                status_code=503, detail={"message": f"绑定写入失败，可重试：{exc}"}
            ) from exc

    @router.post("/v1/spaces/{space_id}/folders/{folder_id}/primary")
    def set_primary(space_id: str, folder_id: str) -> dict[str, object]:
        try:
            return _folder_view(manager.set_primary(space_id, folder_id))
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
        except sqlite3.Error as exc:
            raise HTTPException(
                status_code=503, detail={"message": f"设主写入失败，可重试：{exc}"}
            ) from exc

    @router.delete("/v1/spaces/{space_id}/folders/{folder_id}")
    def unbind(space_id: str, folder_id: str) -> dict[str, object]:
        try:
            manager.unbind(space_id, folder_id)
            return {"deleted": True}
        except SpaceError as exc:
            detail: dict[str, object] = {"code": exc.code, "message": exc.message}
            if exc.extra:
                detail.update(exc.extra)
            raise HTTPException(
                status_code=FOLDER_STATUS_BY_CODE.get(exc.code, 400), detail=detail
            ) from exc
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
