"""工作空间执行根、会话关联与原子创建（US-CLI-11；§8.3/§8.6/§8.13）。

实体 CRUD 与文件夹域由父类持有；本模块负责建空间＋首文件夹、会话绑定。
执行根使用持久化快照，不随主文件夹切换漂移。
"""

from __future__ import annotations

import base64
import hashlib
import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from uwork_kernel.platform.db import connect_db, tx_db
from uwork_kernel.platform.errors import SPACE_SESSION_UNBOUND
from uwork_kernel.space.crud import (
    SPACE_DELETE_FORBIDDEN,
    SPACE_EXECUTION_ROOT_UNAVAILABLE,
    SPACE_FOLDER_CONFIRM_REQUIRED,
    SPACE_FOLDER_OUT_OF_SCOPE,
    SPACE_LIMIT_REACHED,
    SPACE_NAME_TAKEN,
    SpaceError,
    SpaceRow,
)
from uwork_kernel.space.folders import (
    SPACE_FOLDER_DUPLICATE,
    SPACE_FOLDER_IN_USE,
    SPACE_PRIMARY_REQUIRED,
    SpaceFolderManager,
)


@dataclass(frozen=True)
class SessionBinding:
    """business_space_session 持久化快照（执行根以本快照为准，§8.3）。"""

    session_id: str
    space_id: str
    execution_root: str
    device_id: str
    created_at: str


@dataclass(frozen=True)
class PreparedSessionBinding:
    """官方会话创建前的空间/执行根/设备预检快照（§8.6 构造参数化时序）。"""

    space_id: str
    execution_root: str
    device_id: str
    default_owner_key: str | None
    created_default: bool


class SpaceWorkspaceManager(SpaceFolderManager):
    """账号级工作空间管理器（account_dir=runtime_paths.account_dir 产物，
    目录名即账号键；device_id 经 §7.14 设备身份登记读取）。继承链：
    CRUD（spaces_crud）→ 文件夹域（spaces_folders）→ 会话关联域（本模块）。"""

    # —— 产品接口 ——

    def create_with_folder(
        self,
        name: str,
        real_path: str,
        *,
        confirmed: bool = False,
        icon: str | None = None,
        color: str | None = None,
    ) -> SpaceRow:
        """建空间＋绑首文件夹（设为主）同事务；校验不过不落空间行（§8.6）。"""
        device_id = self._require_device_id()
        raw, resolved = self._check_folder(real_path, confirmed)

        def bind(conn: sqlite3.Connection, space_id: str) -> None:
            self._insert_folder(
                conn, space_id, str(raw), str(resolved), device_id, is_primary=True,
            )

        return self.create_space(name, icon=icon, color=color, bind=bind)

    def prepare_session_binding(
        self, space_id: str | None, *, owner_key: str
    ) -> PreparedSessionBinding:
        """官方会话创建前完成空间/执行根/设备预检（§8.6；失败不留官方会话）。

        ``owner_key`` 为确定性 workspace_id（账号＋草稿标识）；未指定 space 时以
        其派生确定性默认空间 ID，重试可幂等找回，不重复建空间。
        """
        device_id = self._require_device_id()
        created_default = False
        default_owner_key: str | None = None
        with tx_db(self._db_path) as conn:
            if space_id is None:
                deterministic_id = _default_space_id(self.account_id, owner_key)
                existing = conn.execute(
                    "SELECT id FROM business_space WHERE id=?", (deterministic_id,)
                ).fetchone()
                if existing is None:
                    space = self._insert_space(
                        conn, self._next_default_name(conn), "default", owner_key,
                        space_id=deterministic_id,
                    )
                    target = space.id
                    created_default = True
                else:
                    target = str(existing[0])
                default_owner_key = owner_key
            else:
                self._load_space(conn, space_id)
                target = space_id
            root = self._resolve_root_for_bind(conn, target, device_id)
        return PreparedSessionBinding(
            space_id=target,
            execution_root=str(root),
            device_id=device_id,
            default_owner_key=default_owner_key,
            created_default=created_default,
        )

    def bind_prepared(self, session_id: str, prepared: PreparedSessionBinding) -> SessionBinding:
        """官方会话已建后落映射；默认空间归属从 owner_key 收口到真实 session_id。"""
        with tx_db(self._db_path) as conn:
            if prepared.default_owner_key is not None:
                conn.execute(
                    "UPDATE business_space SET default_session_id=?"
                    " WHERE id=? AND kind='default' AND default_session_id=?",
                    (session_id, prepared.space_id, prepared.default_owner_key),
                )
            now = datetime.now(UTC).isoformat()
            conn.execute(
                "INSERT INTO business_space_session"
                " (session_id, space_id, execution_root, device_id, created_at)"
                " VALUES (?, ?, ?, ?, ?)"
                " ON CONFLICT(session_id) DO UPDATE SET"
                "  space_id=excluded.space_id,"
                "  execution_root=excluded.execution_root,"
                "  device_id=excluded.device_id",
                (session_id, prepared.space_id, prepared.execution_root,
                 prepared.device_id, now),
            )
        return SessionBinding(
            session_id=session_id,
            space_id=prepared.space_id,
            execution_root=prepared.execution_root,
            device_id=prepared.device_id,
            created_at=now,
        )

    def discard_prepared(self, prepared: PreparedSessionBinding) -> None:
        """官方建会话失败：只清理本次预创建且尚未被任何会话绑定的默认空间。"""
        if not prepared.created_default:
            return
        with tx_db(self._db_path) as conn:
            bound = conn.execute(
                "SELECT 1 FROM business_space_session WHERE space_id=?",
                (prepared.space_id,),
            ).fetchone()
            if bound is None:
                conn.execute(
                    "DELETE FROM business_space WHERE id=? AND kind='default'"
                    " AND default_session_id=?",
                    (prepared.space_id, prepared.default_owner_key),
                )

    def bind_session(self, session_id: str, space_id: str | None = None) -> SessionBinding:
        """会话关联空间：官方会话已建（§8.6 消费形态）后落业务关联。

        - space_id=None → 按会话默认空间（D-09：每会话各自一个 kind=default）；
        - 同空间重复绑定幂等返回既有快照（切主不影响已绑定会话，§8.3）；
        - 空间与关联同一事务：写入失败零残留、可幂等补齐（a01-2 判据）。
        """
        device_id = self._require_device_id()
        with tx_db(self._db_path) as conn:
            existing = self._load_binding(conn, session_id)
            if space_id is None:
                if existing is not None and self._is_own_default(
                    conn, existing.space_id, session_id
                ):
                    return existing  # 本会话默认空间幂等补齐
                space = self._insert_space(
                    conn, self._next_default_name(conn), "default", session_id
                )
                target = space.id
            else:
                self._load_space(conn, space_id)  # 校验空间存在且未删除
                if existing is not None and existing.space_id == space_id:
                    return existing  # 同空间幂等：不动旧快照
                target = space_id
            root = self._resolve_root_for_bind(conn, target, device_id)
            now = datetime.now(UTC).isoformat()
            conn.execute(
                "INSERT INTO business_space_session"
                " (session_id, space_id, execution_root, device_id, created_at)"
                " VALUES (?, ?, ?, ?, ?)"
                " ON CONFLICT(session_id) DO UPDATE SET"
                "  space_id=excluded.space_id,"
                "  execution_root=excluded.execution_root,"
                "  device_id=excluded.device_id",
                (session_id, target, str(root), device_id, now),
            )
            return SessionBinding(
                session_id=session_id,
                space_id=target,
                execution_root=str(root),
                device_id=device_id,
                created_at=now,
            )

    def list_bindings(self) -> list[dict[str, str]]:
        """会话→空间归属未归档清单（US-CLI-16 侧栏半边；§8.13 登记端点的数据面）。

        只读 business_space_session 行（session_id→space_id）；空间删除态由
        消费侧组合 /v1/spaces 视图时过滤，已归档会话不进入侧栏绑定视图。
        """
        with connect_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT session_id, space_id FROM business_space_session"
                " WHERE archived_at IS NULL ORDER BY created_at"
            ).fetchall()
        return [{"session_id": str(r[0]), "space_id": str(r[1])} for r in rows]

    def archive_session(self, session_id: str) -> None:
        with tx_db(self._db_path) as conn:
            conn.execute(
                "UPDATE business_space_session SET archived_at=?"
                " WHERE session_id=? AND archived_at IS NULL",
                (datetime.now(UTC).isoformat(timespec="seconds"), session_id),
            )

    def unarchive_session(self, session_id: str) -> None:
        with tx_db(self._db_path) as conn:
            conn.execute(
                "UPDATE business_space_session SET archived_at=NULL WHERE session_id=?",
                (session_id,),
            )

    def list_archived_sessions(self) -> list[dict[str, str]]:
        with connect_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT session_id, space_id, archived_at FROM business_space_session"
                " WHERE archived_at IS NOT NULL ORDER BY archived_at DESC"
            ).fetchall()
        return [
            {"session_id": str(row[0]), "space_id": str(row[1]), "archived_at": str(row[2])}
            for row in rows
        ]

    def resolve_execution_root(self, session_id: str) -> Path:
        """按已验证账号和 session_id 读取执行根快照（§8.3 恢复或执行会话）。

        不重新读取当前主文件夹；设备或根未就绪显式报错提示重新绑定。
        """
        device_id = self._require_device_id()
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT execution_root, device_id FROM business_space_session"
                " WHERE session_id=?",
                (session_id,),
            ).fetchone()
        if row is None:
            raise SpaceError(
                SPACE_SESSION_UNBOUND,
                f"会话未建立空间关联：{session_id}（请先绑定空间再执行，§8.3）",
            )
        root_text, bound_device = str(row[0]), str(row[1])
        if bound_device != device_id:
            raise SpaceError(
                SPACE_EXECUTION_ROOT_UNAVAILABLE,
                "当前设备与关联设备不一致（换机须重新确认绑定，§8.3）",
            )
        root = Path(root_text)
        if not root.is_dir():
            raise SpaceError(
                SPACE_EXECUTION_ROOT_UNAVAILABLE,
                f"执行根不可用：{root}（请重新绑定空间文件夹后再执行）",
            )
        return root

    def policy_inputs(self, session_id: str) -> tuple[Path, list[str]] | None:
        """策略中间件输入（T-a04；§8.4）：执行根＋本设备附加文件夹清单。

        无绑定/空间已删除/设备未登记返回 None（不装配策略——无归属会话
        不运行，§8.3）；执行根快照不重读主文件夹。
        """
        try:
            device_id = self._require_device_id()
            with connect_db(self._db_path) as conn:
                row = conn.execute(
                    "SELECT space_id, execution_root FROM business_space_session"
                    " WHERE session_id=?",
                    (session_id,),
                ).fetchone()
                if row is None:
                    return None
                space_id, root_text = str(row[0]), str(row[1])
                self._load_space(conn, space_id)  # 已删除→静默不装配
                folders = conn.execute(
                    "SELECT real_path FROM business_space_folder"
                    " WHERE space_id=? AND device_id=? ORDER BY added_at",
                    (space_id, device_id),
                ).fetchall()
        except (SpaceError, LookupError):
            return None
        return Path(root_text), [str(item[0]) for item in folders]

    # —— 内部设施 ——

    def session_space_status(self, session_id: str) -> tuple[str, str] | None:
        """会话所属空间的 (space_id, status)；无绑定/空间已删除返回 None。

        供记忆注册表装配门禁（§8.7 写入门禁按空间状态判定）。
        """
        try:
            with connect_db(self._db_path) as conn:
                row = conn.execute(
                    "SELECT space_id FROM business_space_session WHERE session_id=?",
                    (session_id,),
                ).fetchone()
                if row is None:
                    return None
                space = self._load_space(conn, str(row[0]))
        except LookupError:
            return None
        return space.id, space.status

    def _load_binding(
        self, conn: sqlite3.Connection, session_id: str
    ) -> SessionBinding | None:
        row = conn.execute(
            "SELECT session_id, space_id, execution_root, device_id, created_at"
            " FROM business_space_session WHERE session_id=?",
            (session_id,),
        ).fetchone()
        if row is None:
            return None
        return SessionBinding(
            session_id=str(row[0]),
            space_id=str(row[1]),
            execution_root=str(row[2]),
            device_id=str(row[3]),
            created_at=str(row[4]),
        )

    def _is_own_default(self, conn: sqlite3.Connection, space_id: str, session_id: str) -> bool:
        """判定空间是否为本会话的按会话默认空间（D-09 归属标记）。"""
        row = conn.execute(
            "SELECT kind, default_session_id FROM business_space WHERE id=?",
            (space_id,),
        ).fetchone()
        if row is None:
            return False
        return str(row[0]) == "default" and row[1] == session_id

    def _resolve_root_for_bind(
        self, conn: sqlite3.Connection, space_id: str, device_id: str
    ) -> Path:
        """绑定期执行根解析（§8.3）：本机当前主文件夹；无主回落账号层目录。"""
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
                    f"主文件夹路径不可用：{root}（请重新绑定可用文件夹）",
                )
            return root
        root = self.account_dir / "spaces" / space_id  # §1.3 账号层空间目录
        root.mkdir(parents=True, exist_ok=True)
        return root


def _default_space_id(account_id: str, owner_key: str) -> str:
    """默认空间确定性 ID（workspace_id 重试可找回，避免重复建空间）。"""
    digest = hashlib.sha256(f"{account_id}:{owner_key}".encode()).digest()
    return base64.b32encode(digest).decode("ascii").rstrip("=").lower()[:12]

__all__ = [
    "SPACE_DELETE_FORBIDDEN",
    "SPACE_EXECUTION_ROOT_UNAVAILABLE",
    "SPACE_FOLDER_CONFIRM_REQUIRED",
    "SPACE_FOLDER_DUPLICATE",
    "SPACE_FOLDER_IN_USE",
    "SPACE_FOLDER_OUT_OF_SCOPE",
    "SPACE_LIMIT_REACHED",
    "SPACE_NAME_TAKEN",
    "SPACE_PRIMARY_REQUIRED",
    "PreparedSessionBinding",
    "SessionBinding",
    "SpaceError",
    "SpaceRow",
    "SpaceWorkspaceManager",
]
