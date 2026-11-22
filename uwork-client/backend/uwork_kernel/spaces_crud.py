"""空间实体 CRUD（T-a02；US-CLI-11/16；§8.2/§8.6/§8.13）。

spaces.py 续扩触 400 行的拆分产物（计划 §7 预算台账口径）：business_space
活跃行的创建/列表/改名/转普通/归档/回收站删除、设备维度设施与
``/v1/spaces`` CRUD 端点落本模块；文件夹域（spaces_folders）与会话关联域
（spaces.py）经继承复用。

- 同账号活跃名唯一＝部分索引 ``uq_space_name`` 兜底＋产品面显式校验；删除
  后可重建同名（索引只统计未删除行）。
- 上限 20＝同账号活跃自定义空间（kind=normal）计数；按会话默认空间为自动
  落位不占额（§8.6）。默认空间不可删除只可归档；普通空间删除进 30 天回收站。
"""

from __future__ import annotations

import contextlib
import secrets
import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.device import read_device_record

# 错误码登记（软件设计 §8.2；提示语中文）
SPACE_NAME_TAKEN = "SPACE_NAME_TAKEN"
SPACE_LIMIT_REACHED = "SPACE_LIMIT_REACHED"
SPACE_DELETE_FORBIDDEN = "SPACE_DELETE_FORBIDDEN"
# §8.5 L1 红线（Q-1 补登）：数据根/记忆根等禁区绑定拒绝
SPACE_FOLDER_OUT_OF_SCOPE = "SPACE_FOLDER_OUT_OF_SCOPE"
# §8.3 登记：设备或执行根未就绪（设备维度设施随 CRUD 基座共用，本模块定义）
SPACE_EXECUTION_ROOT_UNAVAILABLE = "SPACE_EXECUTION_ROOT_UNAVAILABLE"
# §8.3/§8.6 登记：会话关联与迁移域（路由拆分至 spaces_router，码随基座共用）
SPACE_SESSION_UNBOUND = "SPACE_SESSION_UNBOUND"
SPACE_SESSION_BUSY = "SPACE_SESSION_BUSY"
SPACE_MIGRATE_FORBIDDEN = "SPACE_MIGRATE_FORBIDDEN"

# 短 ID 规范（§2.3.1）：纯随机 60 bit、base32 小写、12 字符，表内 PK 兜底
_SPACE_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567"
_SPACE_ID_LENGTH = 12
_DEFAULT_SPACE_NAME = "默认空间"
SPACE_ACTIVE_LIMIT = 20  # US-CLI-11：同账号活跃自定义空间上限（默认 20）
_SPACE_PURGE_DAYS = 30  # §8.6：普通空间删除进 30 天回收站


class SpaceError(Exception):
    """空间域产品错误（code 为 §8.2 登记错误码，message 中文提示）。

    extra 携带结构化附注（如解绑占用会话清单 occupied_by），供端点层并入
    detail；无附注时为 None。
    """

    def __init__(
        self, code: str, message: str, extra: dict[str, object] | None = None
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.extra = extra


@dataclass(frozen=True)
class SpaceRow:
    """business_space 活跃行视图（删除/云端缓存字段不在骨架面）。"""

    id: str
    owner_type: str
    owner_id: str
    name: str
    kind: str
    default_session_id: str | None
    status: str
    folder_limit: int
    created_at: str
    updated_at: str


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def _new_space_id() -> str:
    return "".join(secrets.choice(_SPACE_ID_ALPHABET) for _ in range(_SPACE_ID_LENGTH))


class SpaceCrudManager:
    """business_space 活跃行 CRUD 基座（account_dir=runtime_paths.account_dir
    产物，目录名即账号键）；SpaceWorkspaceManager 继承本类获得实体面。"""

    def __init__(self, account_dir: Path) -> None:
        self.account_dir = account_dir
        self.account_id = account_dir.name
        self._db_path = account_dir / "platform.db"

    # —— 产品接口 ——

    def create_space(self, name: str, kind: str = "normal") -> SpaceRow:
        """显式创建普通空间（默认空间按会话自动落位，§8.6/§8.13）。"""
        if kind != "normal":
            raise ValueError("默认空间由会话关联自动落位（§8.6），不走显式创建")
        clean = name.strip()
        if not clean:
            raise ValueError("空间名不能为空")
        with contextlib.closing(self._connect()) as conn:
            with conn:
                self._ensure_within_limit(conn)
                self._ensure_name_free(conn, clean)
                return self._insert_space(conn, clean, "normal", None)

    def get_space(self, space_id: str) -> SpaceRow:
        """读取活跃空间行（不存在或已删除→LookupError）。"""
        with contextlib.closing(self._connect()) as conn:
            return self._load_space(conn, space_id)

    def list_spaces(self, *, include_archived: bool = False) -> list[SpaceRow]:
        """空间列表（左侧两组数据面：kind 供「按会话/自定义空间」分组）。"""
        query = (
            "SELECT id, owner_type, owner_id, name, kind, default_session_id,"
            " status, folder_limit, created_at, updated_at FROM business_space"
            " WHERE owner_type='account' AND owner_id=? AND deleted_at IS NULL"
        )
        if not include_archived:
            query += " AND status='active'"
        query += " ORDER BY created_at"
        with contextlib.closing(self._connect()) as conn:
            rows = conn.execute(query, (self.account_id,)).fetchall()
        return [
            SpaceRow(
                id=str(row[0]),
                owner_type=str(row[1]),
                owner_id=str(row[2]),
                name=str(row[3]),
                kind=str(row[4]),
                default_session_id=None if row[5] is None else str(row[5]),
                status=str(row[6]),
                folder_limit=int(row[7]),
                created_at=str(row[8]),
                updated_at=str(row[9]),
            )
            for row in rows
        ]

    def rename_space(self, space_id: str, name: str) -> SpaceRow:
        """重命名（含默认空间，§8.6 命名行）；活跃名唯一（§8.2）。"""
        clean = name.strip()
        if not clean:
            raise ValueError("空间名不能为空")
        with contextlib.closing(self._connect()) as conn:
            with conn:
                self._load_space(conn, space_id)
                self._ensure_name_free(conn, clean, exclude_id=space_id)
                conn.execute(
                    "UPDATE business_space SET name=?, updated_at=?"
                    " WHERE id=? AND deleted_at IS NULL",
                    (clean, _utc_now(), space_id),
                )
            return self._load_space(conn, space_id)

    def convert_default(self, space_id: str) -> SpaceRow:
        """默认空间转普通（§8.6 转换行；归属会话标记清空）。"""
        with contextlib.closing(self._connect()) as conn:
            with conn:
                row = self._load_space(conn, space_id)
                if row.kind != "default":
                    raise ValueError("仅默认空间可转普通空间（§8.6）")
                conn.execute(
                    "UPDATE business_space SET kind='normal', default_session_id=NULL,"
                    " updated_at=? WHERE id=? AND deleted_at IS NULL",
                    (_utc_now(), space_id),
                )
            return self._load_space(conn, space_id)

    def archive_space(self, space_id: str) -> SpaceRow:
        """归档（默认与普通空间同口径：不可删只可归档/进回收站，§8.6）。"""
        with contextlib.closing(self._connect()) as conn:
            with conn:
                self._load_space(conn, space_id)
                conn.execute(
                    "UPDATE business_space SET status='archived', updated_at=?"
                    " WHERE id=? AND deleted_at IS NULL",
                    (_utc_now(), space_id),
                )
            return self._load_space(conn, space_id)

    def delete_space(self, space_id: str) -> None:
        """删除：默认空间拒绝（§8.6）；普通空间进 30 天回收站（软删）。"""
        with contextlib.closing(self._connect()) as conn:
            with conn:
                row = self._load_space(conn, space_id)
                if row.kind == "default":
                    raise SpaceError(
                        SPACE_DELETE_FORBIDDEN, "默认空间不可删除，只能归档（§8.6）"
                    )
                now = datetime.now(UTC)
                conn.execute(
                    "UPDATE business_space SET deleted_at=?, purge_after=?, updated_at=?"
                    " WHERE id=? AND deleted_at IS NULL",
                    (
                        now.isoformat(),
                        (now + timedelta(days=_SPACE_PURGE_DAYS)).isoformat(),
                        now.isoformat(),
                        space_id,
                    ),
                )

    # —— 内部设施 ——

    def _require_device_id(self) -> str:
        """设备维度必落库（§8.2）；未登记显式报设备未就绪。"""
        record = read_device_record()
        entry = record.accounts.get(self.account_id) if record is not None else None
        if entry is None:
            raise SpaceError(
                SPACE_EXECUTION_ROOT_UNAVAILABLE,
                "设备身份未登记（先完成设备登记再绑定会话，§7.14）",
            )
        return entry.device_id

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self._db_path)
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

    def _ensure_within_limit(self, conn: sqlite3.Connection) -> None:
        (count,) = conn.execute(
            "SELECT COUNT(*) FROM business_space"
            " WHERE owner_type='account' AND owner_id=? AND kind='normal'"
            "   AND status='active' AND deleted_at IS NULL",
            (self.account_id,),
        ).fetchone() or (0,)
        if int(count) >= SPACE_ACTIVE_LIMIT:
            raise SpaceError(
                SPACE_LIMIT_REACHED,
                f"活跃自定义空间已达上限 {SPACE_ACTIVE_LIMIT} 个（归档或删除后可再建）",
            )

    def _ensure_name_free(
        self, conn: sqlite3.Connection, name: str, exclude_id: str | None = None
    ) -> None:
        row = conn.execute(
            "SELECT 1 FROM business_space"
            " WHERE owner_type='account' AND owner_id=? AND name=?"
            "   AND deleted_at IS NULL AND id<>?",
            (self.account_id, name, exclude_id or ""),
        ).fetchone()
        if row is not None:
            raise SpaceError(SPACE_NAME_TAKEN, f"已存在同名活跃空间：{name}")

    def _insert_space(
        self,
        conn: sqlite3.Connection,
        name: str,
        kind: str,
        default_session_id: str | None,
    ) -> SpaceRow:
        now = _utc_now()
        while True:
            space_id = _new_space_id()
            (taken,) = conn.execute(
                "SELECT 1 FROM business_space WHERE id=?", (space_id,)
            ).fetchone() or (None,)
            if not taken:
                break
        try:
            conn.execute(
                "INSERT INTO business_space"
                " (id, owner_type, owner_id, name, kind, default_session_id, status,"
                "  folder_limit, created_at, updated_at)"
                " VALUES (?, 'account', ?, ?, ?, ?, 'active', 16, ?, ?)",
                (space_id, self.account_id, name, kind, default_session_id, now, now),
            )
        except sqlite3.IntegrityError as exc:
            # 并发撞 uq_space_name 部分索引（§8.2 兜底）→ 产品码统一映射
            raise SpaceError(
                SPACE_NAME_TAKEN, f"已存在同名活跃空间：{name}"
            ) from exc
        return SpaceRow(
            id=space_id,
            owner_type="account",
            owner_id=self.account_id,
            name=name,
            kind=kind,
            default_session_id=default_session_id,
            status="active",
            folder_limit=16,
            created_at=now,
            updated_at=now,
        )

    def _load_space(self, conn: sqlite3.Connection, space_id: str) -> SpaceRow:
        row = conn.execute(
            "SELECT id, owner_type, owner_id, name, kind, default_session_id,"
            " status, folder_limit, created_at, updated_at"
            " FROM business_space WHERE id=? AND deleted_at IS NULL",
            (space_id,),
        ).fetchone()
        if row is None:
            raise LookupError(f"空间不存在或已删除：{space_id}")
        return SpaceRow(
            id=str(row[0]),
            owner_type=str(row[1]),
            owner_id=str(row[2]),
            name=str(row[3]),
            kind=str(row[4]),
            default_session_id=None if row[5] is None else str(row[5]),
            status=str(row[6]),
            folder_limit=int(row[7]),
            created_at=str(row[8]),
            updated_at=str(row[9]),
        )

    def _next_default_name(self, conn: sqlite3.Connection) -> str:
        (count,) = conn.execute(
            "SELECT COUNT(*) FROM business_space"
            " WHERE owner_id=? AND kind='default' AND deleted_at IS NULL",
            (self.account_id,),
        ).fetchone() or (0,)
        return f"{_DEFAULT_SPACE_NAME} · {int(count) + 1}"


class CreateSpacePayload(BaseModel):
    """创建请求体（§8.13：创建 kind='normal'；默认空间不走显式创建）。"""

    name: str


class PatchSpacePayload(BaseModel):
    """PATCH 请求体（§8.13：重命名/转普通/归档，至少一项）。"""

    name: str | None = None
    convert_default: bool = False
    archived: bool | None = None


# 错误码→HTTP 状态映射（§8.13 登记语义；409=状态冲突）
STATUS_BY_CODE: dict[str, int] = {
    SPACE_NAME_TAKEN: 409,
    SPACE_LIMIT_REACHED: 409,
    SPACE_DELETE_FORBIDDEN: 409,
}


def _space_view(space: SpaceRow) -> dict[str, object]:
    return {
        "id": space.id,
        "owner_type": space.owner_type,
        "owner_id": space.owner_id,
        "name": space.name,
        "kind": space.kind,
        "default_session_id": space.default_session_id,
        "status": space.status,
        "folder_limit": space.folder_limit,
        "created_at": space.created_at,
        "updated_at": space.updated_at,
    }


def register_space_crud_routes(router: APIRouter, manager: SpaceCrudManager) -> None:
    """§8.13 空间 CRUD 端点（GET/POST /v1/spaces、PATCH /v1/spaces/{id}）。"""

    @router.get("/v1/spaces")
    def list_spaces() -> dict[str, object]:
        return {"spaces": [_space_view(row) for row in manager.list_spaces()]}

    @router.post("/v1/spaces")
    def create_space(payload: CreateSpacePayload) -> dict[str, object]:
        try:
            return _space_view(manager.create_space(payload.name))
        except SpaceError as exc:
            raise _space_http(exc) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail={"message": str(exc)}) from exc

    @router.patch("/v1/spaces/{space_id}")
    def patch_space(space_id: str, payload: PatchSpacePayload) -> dict[str, object]:
        if payload.name is None and not payload.convert_default and payload.archived is None:
            raise HTTPException(
                status_code=422, detail={"message": "PATCH 须至少携带一项变更"}
            )
        if payload.archived is not None and not payload.archived:
            raise HTTPException(
                status_code=422, detail={"message": "空间恢复不在本端点登记面（§8.13）"}
            )
        try:
            if payload.convert_default:
                manager.convert_default(space_id)
            if payload.archived:
                manager.archive_space(space_id)
            if payload.name is not None:
                return _space_view(manager.rename_space(space_id, payload.name))
            return _space_view(manager.get_space(space_id))
        except SpaceError as exc:
            raise _space_http(exc) from exc
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail={"message": str(exc)}) from exc


def _space_http(exc: SpaceError) -> HTTPException:
    detail: dict[str, object] = {"code": exc.code, "message": exc.message}
    if exc.extra:
        detail.update(exc.extra)
    return HTTPException(status_code=STATUS_BY_CODE.get(exc.code, 400), detail=detail)
