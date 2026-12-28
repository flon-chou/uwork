"""空间实体 CRUD（US-CLI-11/16；§8.2/§8.6/§8.13/§8.15）。

实体、文件夹与会话关联按域拆分；显式创建仅普通空间，默认空间按会话自动落位。
活跃名唯一、自定义空间上限 20；回收站已作废（§8.15）：旧 30 天软删路径退役，
只保留归档与永久删除（永久删除见 spaces_delete），旧墓碑行经迁移转归档。
"""

from __future__ import annotations

import secrets
import sqlite3
from collections.abc import Callable
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path

from uwork_kernel.platform.db import connect_db, tx_db
from uwork_kernel.platform.device import read_device_record
from uwork_kernel.platform.errors import SPACE_SESSION_UNBOUND, CodeMessageError

# 错误码登记（软件设计 §8.2；提示语中文）
SPACE_NAME_TAKEN = "SPACE_NAME_TAKEN"
SPACE_LIMIT_REACHED = "SPACE_LIMIT_REACHED"
SPACE_DELETE_FORBIDDEN = "SPACE_DELETE_FORBIDDEN"
# §8.5 L1 红线（Q-1 补登）：数据根/记忆根等禁区绑定拒绝
SPACE_FOLDER_OUT_OF_SCOPE = "SPACE_FOLDER_OUT_OF_SCOPE"
# §8.3 登记：设备或执行根未就绪（设备维度设施随 CRUD 基座共用，本模块定义）
SPACE_EXECUTION_ROOT_UNAVAILABLE = "SPACE_EXECUTION_ROOT_UNAVAILABLE"
SPACE_FOLDER_CONFIRM_REQUIRED = "SPACE_FOLDER_CONFIRM_REQUIRED"
# §11.18.5 默认任务目录（US-CLI-201）：不可用/未确认均为 409 状态冲突
SPACE_DEFAULT_DIRECTORY_UNCONFIRMED = "SPACE_DEFAULT_DIRECTORY_UNCONFIRMED"
SPACE_DEFAULT_DIRECTORY_UNAVAILABLE = "SPACE_DEFAULT_DIRECTORY_UNAVAILABLE"

SPACE_ICONS = frozenset(
    {"folder", "doc", "table", "chart", "seal", "robot", "bell", "experiment"}
)
SPACE_COLORS = frozenset(
    {"teal", "blue", "amber", "seal", "violet", "cyan", "rose", "slate"}
)

# 短 ID 规范（§2.3.1）：纯随机 60 bit、base32 小写、12 字符，表内 PK 兜底
_SPACE_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567"
_SPACE_ID_LENGTH = 12
SPACE_ACTIVE_LIMIT = 20  # US-CLI-11：同账号活跃自定义空间上限（默认 20）

class SpaceError(CodeMessageError):
    """空间域产品错误；extra 携带端点层合并进 detail 的结构化附注。"""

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
    icon: str | None
    color: str | None

def _utc_now() -> str:
    return datetime.now(UTC).isoformat()

def _new_space_id() -> str:
    return "".join(secrets.choice(_SPACE_ID_ALPHABET) for _ in range(_SPACE_ID_LENGTH))

def _row_to_space(row: tuple[object, ...]) -> SpaceRow:
    return SpaceRow(
        id=str(row[0]),
        owner_type=str(row[1]),
        owner_id=str(row[2]),
        name=str(row[3]),
        kind=str(row[4]),
        default_session_id=None if row[5] is None else str(row[5]),
        status=str(row[6]),
        folder_limit=int(str(row[7])),
        created_at=str(row[8]),
        updated_at=str(row[9]),
        icon=None if row[10] is None else str(row[10]),
        color=None if row[11] is None else str(row[11]),
    )

def _check_meta(icon: str | None, color: str | None) -> None:
    if icon is not None and icon not in SPACE_ICONS:
        raise ValueError(f"非法空间图标编号：{icon}")
    if color is not None and color not in SPACE_COLORS:
        raise ValueError(f"非法空间颜色编号：{color}")

class SpaceCrudManager:
    """business_space 活跃行 CRUD 基座（account_dir=runtime_paths.account_dir
    产物，目录名即账号键）；SpaceWorkspaceManager 继承本类获得实体面。"""

    def __init__(self, account_dir: Path) -> None:
        self.account_dir = account_dir
        self.account_id = account_dir.name
        self._db_path = account_dir / "platform.db"

    # —— 产品接口 ——

    def create_space(
        self,
        name: str,
        *,
        icon: str | None = None,
        color: str | None = None,
        bind: Callable[[sqlite3.Connection, str], None] | None = None,
    ) -> SpaceRow:
        """显式创建普通空间；bind＝同事务后续写入（§8.6）。"""
        clean = name.strip()
        if not clean:
            raise ValueError("空间名不能为空")
        _check_meta(icon, color)
        with tx_db(self._db_path) as conn:
            self._ensure_within_limit(conn)
            self._ensure_name_free(conn, clean)
            row = self._insert_space(
                conn, clean, "normal", None, icon=icon, color=color
            )
            if bind is not None:
                bind(conn, row.id)
            return row

    def get_space(self, space_id: str) -> SpaceRow:
        """读取活跃空间行（不存在或已删除→LookupError）。"""
        with connect_db(self._db_path) as conn:
            return self._load_space(conn, space_id)

    def space_owner(self, space_id: str) -> tuple[str, str] | None:
        """空间归属 (owner_type, owner_id)；不存在/已删除/归属不符返回 None（读面不抛错）。"""
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT owner_type, owner_id FROM business_space"
                " WHERE id=? AND deleted_at IS NULL", (space_id,)).fetchone()
        if row is None:
            return None
        owner_type, owner_id = str(row[0]), str(row[1])
        if owner_type not in ("account", "organization"):
            return None
        if owner_type == "account" and owner_id != self.account_id:
            return None
        if owner_type == "organization" and not owner_id:
            return None
        return (owner_type, owner_id)

    def list_spaces(self, *, include_archived: bool = False) -> list[SpaceRow]:
        """空间列表（左侧两组数据面：kind 供「按会话/自定义空间」分组）。"""
        query = (
            "SELECT id, owner_type, owner_id, name, kind, default_session_id,"
            " status, folder_limit, created_at, updated_at, icon, color FROM business_space"
            " WHERE owner_type='account' AND owner_id=?"
        )
        if not include_archived:
            query += " AND status='active'"
        query += " ORDER BY created_at"
        with connect_db(self._db_path) as conn:
            rows = conn.execute(query, (self.account_id,)).fetchall()
        return [_row_to_space(row) for row in rows]

    def session_counts(self, space_ids: list[str]) -> dict[str, int]:
        """空间→绑定会话计数（§14.6 删除确认展示口径）：与空间删除 _session_ids
        同一集合——business_space_session 全部绑定行，含 archived_at 非空的
        已归档会话（空间删除按绑定行全删，不按归档态过滤）。"""
        if not space_ids:
            return {}
        marks = ",".join("?" for _ in space_ids)
        with connect_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT space_id, COUNT(*) FROM business_space_session"
                f" WHERE space_id IN ({marks}) GROUP BY space_id",
                space_ids,
            ).fetchall()
        return {str(row[0]): int(row[1]) for row in rows}

    def update_space(
        self,
        space_id: str,
        *,
        name: str | None = None,
        icon: str | None = None,
        color: str | None = None,
    ) -> SpaceRow:
        """更新名称或展示元数据；未带字段保持原值（§8.6）。"""
        clean = name.strip() if name is not None else None
        if name is not None and not clean:
            raise ValueError("空间名不能为空")
        if clean is None and icon is None and color is None:
            raise ValueError("空间更新须至少携带一项变更")
        _check_meta(icon, color)
        with tx_db(self._db_path) as conn:
            self._load_space(conn, space_id)
            if clean is not None:
                self._ensure_name_free(conn, clean, exclude_id=space_id)
            conn.execute(
                "UPDATE business_space SET name=COALESCE(?,name),"
                " icon=COALESCE(?,icon), color=COALESCE(?,color), updated_at=?"
                " WHERE id=?",
                (clean, icon, color, _utc_now(), space_id),
            )
            return self._load_space(conn, space_id)

    def convert_default(self, space_id: str) -> SpaceRow:
        """默认空间转普通（§8.6 转换行；归属会话标记清空）。"""
        with tx_db(self._db_path) as conn:
            row = self._load_space(conn, space_id)
            if row.kind != "default":
                raise ValueError("仅默认空间可转普通空间（§8.6）")
            conn.execute(
                "UPDATE business_space SET kind='normal', default_session_id=NULL,"
                " updated_at=? WHERE id=?",
                (_utc_now(), space_id),
            )
            return self._load_space(conn, space_id)

    def archive_space(self, space_id: str) -> SpaceRow:
        """归档：各类空间同一入口、可恢复；永久删除见 §8.15（组织空间只归档）。"""
        with tx_db(self._db_path) as conn:
            self._load_space(conn, space_id)
            conn.execute(
                "UPDATE business_space SET status='archived', updated_at=?"
                " WHERE id=?",
                (_utc_now(), space_id),
            )
            return self._load_space(conn, space_id)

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

    def _ensure_within_limit(self, conn: sqlite3.Connection) -> None:
        (count,) = conn.execute(
            "SELECT COUNT(*) FROM business_space"
            " WHERE owner_type='account' AND owner_id=? AND kind='normal'"
            "   AND status='active'",
            (self.account_id,),
        ).fetchone() or (0,)
        if int(count) >= SPACE_ACTIVE_LIMIT:
            raise SpaceError(
                SPACE_LIMIT_REACHED,
                f"活跃自定义空间已达上限 {SPACE_ACTIVE_LIMIT} 个（归档或永久删除后可再建）",
            )

    def _ensure_name_free(
        self, conn: sqlite3.Connection, name: str, exclude_id: str | None = None
    ) -> None:
        row = conn.execute(
            "SELECT 1 FROM business_space"
            " WHERE owner_type='account' AND owner_id=? AND name=?"
            "   AND id<>?",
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
        *,
        icon: str | None = None,
        color: str | None = None,
        space_id: str | None = None,
    ) -> SpaceRow:
        now = _utc_now()
        while space_id is None:
            candidate = _new_space_id()
            (taken,) = conn.execute(
                "SELECT 1 FROM business_space WHERE id=?", (candidate,)
            ).fetchone() or (None,)
            if not taken:
                space_id = candidate
        try:
            conn.execute(
                "INSERT INTO business_space"
                " (id, owner_type, owner_id, name, kind, default_session_id, status,"
                "  folder_limit, created_at, updated_at, icon, color)"
                " VALUES (?, 'account', ?, ?, ?, ?, 'active', 16, ?, ?, ?, ?)",
                (space_id, self.account_id, name, kind, default_session_id, now, now,
                 icon, color),
            )
        except sqlite3.IntegrityError as exc:
            # 并发撞 uq_space_name 部分索引 → 产品码统一映射。
            raise SpaceError(
                SPACE_NAME_TAKEN, f"已存在同名活跃空间：{name}"
            ) from exc
        return self._load_space(conn, space_id)

    def _load_space(self, conn: sqlite3.Connection, space_id: str) -> SpaceRow:
        row = conn.execute(
            "SELECT id, owner_type, owner_id, name, kind, default_session_id,"
            " status, folder_limit, created_at, updated_at, icon, color"
            " FROM business_space WHERE id=?",
            (space_id,),
        ).fetchone()
        if row is None:
            raise LookupError(f"空间不存在或已删除：{space_id}")
        return _row_to_space(row)

    def _next_default_name(self, conn: sqlite3.Connection) -> str:
        """默认空间名 ``YYYYMMDDHHMM-X``（§8.6）：创建时刻本地时区。

        X 按同前缀既有默认空间数量从 0 递增；同分钟删除留空洞时继续递增
        直到不撞名（活跃名唯一约束兜底）。
        """
        prefix = datetime.now().strftime("%Y%m%d%H%M")
        rows = conn.execute(
            "SELECT name FROM business_space"
            " WHERE owner_id=? AND kind='default' AND name LIKE ?",
            (self.account_id, f"{prefix}-%"),
        ).fetchall()
        taken = {str(row[0]) for row in rows}
        index = len(taken)
        while f"{prefix}-{index}" in taken:
            index += 1
        return f"{prefix}-{index}"

# 错误码→HTTP 状态映射（§8.13 登记语义；409=状态冲突）
STATUS_BY_CODE: dict[str, int] = {
    SPACE_NAME_TAKEN: 409,
    SPACE_LIMIT_REACHED: 409,
    SPACE_DELETE_FORBIDDEN: 409,
    # 会话关联域（路由拆分至 spaces_router，码随基座共用；409=状态冲突）
    SPACE_SESSION_UNBOUND: 409,
    SPACE_EXECUTION_ROOT_UNAVAILABLE: 409,
    SPACE_FOLDER_CONFIRM_REQUIRED: 422,
    SPACE_DEFAULT_DIRECTORY_UNCONFIRMED: 409,
    SPACE_DEFAULT_DIRECTORY_UNAVAILABLE: 409,
}

def space_view(space: SpaceRow) -> dict[str, object]:
    # frozen dataclass 字段名与 §8.13 响应键一一对应，asdict 即视图
    return asdict(space)

def space_view_with_count(
    manager: SpaceCrudManager, space: SpaceRow
) -> dict[str, object]:
    """space_view 外层 dict 合并 session_count（不改 SpaceRow 字段；GET/PATCH/
    POST 响应同口径，§14.6 删除确认展示）。"""
    view = space_view(space)
    view["session_count"] = manager.session_counts([space.id]).get(space.id, 0)
    return view
