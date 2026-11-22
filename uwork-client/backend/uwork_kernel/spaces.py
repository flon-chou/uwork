"""工作空间执行根与会话关联（T-a01；US-CLI-11 半边；§8.2/§8.3/§8.6/§8.13）。

SpaceWorkspaceManager 骨架：空间实体落账号 platform.db（business_space /
business_space_folder / business_space_session，DDL 真源=§2.7.2
local_schema.sql，零 DDL 增量），向官方 ``workspace.workdir`` 提供会话执行根
（§8.3 解析算法，非官方方法签名）：

- ``bind_session``：官方会话创建（``POST /sessions/``，不传 cwd、不把
  space_id 传为官方 workspace_id，§8.6）之后落业务关联；space_id 省缺＝
  按会话默认空间（D-09：kind=default、命名「默认空间 · <序号>」、执行根=
  账号层 spaces/<space_id>/）。空间与关联同一事务写入：中断零残留，可幂等补齐。
- ``resolve_execution_root``：读持久化快照，不重新读取当前主文件夹；
  无关联报 SPACE_SESSION_UNBOUND；设备或执行根未就绪报
  SPACE_EXECUTION_ROOT_UNAVAILABLE（提示重新绑定，不静默切账号层目录）。

本地端点按 §8.13 登记：``POST /v1/sessions/{session_id}/bind``（本任务面；
空间 CRUD 端点随 T-a02 扩展本路由）。
"""

from __future__ import annotations

import contextlib
import secrets
import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.device import read_device_record

# 错误码登记（软件设计 §8.3；提示语面向重新绑定，不静默切换执行根）
SPACE_SESSION_UNBOUND = "SPACE_SESSION_UNBOUND"
SPACE_EXECUTION_ROOT_UNAVAILABLE = "SPACE_EXECUTION_ROOT_UNAVAILABLE"

# 短 ID 规范（§2.3.1）：纯随机 60 bit、base32 小写、12 字符，表内 PK 兜底
_SPACE_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567"
_SPACE_ID_LENGTH = 12
_DEFAULT_SPACE_NAME = "默认空间"


class SpaceError(Exception):
    """空间域产品错误（code 为 §8.2/§8.3 登记错误码，message 中文提示）。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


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


@dataclass(frozen=True)
class SessionBinding:
    """business_space_session 持久化快照（执行根以本快照为准，§8.3）。"""

    session_id: str
    space_id: str
    execution_root: str
    device_id: str
    created_at: str


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def _new_space_id() -> str:
    return "".join(secrets.choice(_SPACE_ID_ALPHABET) for _ in range(_SPACE_ID_LENGTH))


class SpaceWorkspaceManager:
    """账号级工作空间管理器（account_dir=runtime_paths.account_dir 产物，
    目录名即账号键；device_id 经 §7.14 设备身份登记读取）。"""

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
                return self._insert_space(conn, clean, "normal", None)

    def get_space(self, space_id: str) -> SpaceRow:
        """读取活跃空间行（不存在或已删除→LookupError）。"""
        with contextlib.closing(self._connect()) as conn:
            return self._load_space(conn, space_id)

    def bind_session(self, session_id: str, space_id: str | None = None) -> SessionBinding:
        """会话关联空间：官方会话已建（§8.6 消费形态）后落业务关联。

        - space_id=None → 按会话默认空间（D-09：每会话各自一个 kind=default）；
        - 同空间重复绑定幂等返回既有快照（切主不影响已绑定会话，§8.3）；
        - 空间与关联同一事务：写入失败零残留、可幂等补齐（a01-2 判据）。
        """
        device_id = self._require_device_id()
        with contextlib.closing(self._connect()) as conn:
            with conn:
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
                now = _utc_now()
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

    def resolve_execution_root(self, session_id: str) -> Path:
        """按已验证账号和 session_id 读取执行根快照（§8.3 恢复或执行会话）。

        不重新读取当前主文件夹；设备或根未就绪显式报错提示重新绑定。
        """
        device_id = self._require_device_id()
        with contextlib.closing(self._connect()) as conn:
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

    # —— 内部设施 ——

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self._db_path)
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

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
        conn.execute(
            "INSERT INTO business_space"
            " (id, owner_type, owner_id, name, kind, default_session_id, status,"
            "  folder_limit, created_at, updated_at)"
            " VALUES (?, 'account', ?, ?, ?, ?, 'active', 16, ?, ?)",
            (space_id, self.account_id, name, kind, default_session_id, now, now),
        )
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

    def _is_own_default(
        self, conn: sqlite3.Connection, space_id: str, session_id: str
    ) -> bool:
        """判定空间是否为本会话的按会话默认空间（D-09 归属标记）。"""
        row = conn.execute(
            "SELECT kind, default_session_id FROM business_space WHERE id=?",
            (space_id,),
        ).fetchone()
        if row is None:
            return False
        return str(row[0]) == "default" and row[1] == session_id

    def _next_default_name(self, conn: sqlite3.Connection) -> str:
        (count,) = conn.execute(
            "SELECT COUNT(*) FROM business_space"
            " WHERE owner_id=? AND kind='default' AND deleted_at IS NULL",
            (self.account_id,),
        ).fetchone() or (0,)
        return f"{_DEFAULT_SPACE_NAME} · {int(count) + 1}"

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


class BindSessionPayload(BaseModel):
    """bind 请求体：space_id 省缺＝按会话默认空间（§8.6/D-09）。"""

    space_id: str | None = None


# 错误码→HTTP 状态映射（内核本地端点沿 §8.13 登记语义；409=状态冲突）
_STATUS_BY_CODE: dict[str, int] = {
    SPACE_SESSION_UNBOUND: 409,
    SPACE_EXECUTION_ROOT_UNAVAILABLE: 409,
}


def build_spaces_router(manager: SpaceWorkspaceManager) -> APIRouter:
    """泳道 a 空间产品面路由（§8.13 登记；账号运行时挂接，票据鉴权复用壳层）。"""

    router = APIRouter()

    @router.post("/v1/sessions/{session_id}/bind")
    def bind_session(
        session_id: str, payload: BindSessionPayload | None = None
    ) -> dict[str, object]:
        try:
            binding = manager.bind_session(
                session_id, payload.space_id if payload is not None else None
            )
            space = manager.get_space(binding.space_id)
        except SpaceError as exc:
            status = _STATUS_BY_CODE.get(exc.code, 400)
            raise HTTPException(
                status_code=status,
                detail={"code": exc.code, "message": exc.message},
            ) from exc
        except LookupError as exc:
            raise HTTPException(status_code=404, detail={"message": str(exc)}) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail={"message": str(exc)}) from exc
        except sqlite3.Error as exc:
            # a01-2：本地关联写入失败（注入中断）显式报错，客户端可幂等补齐
            raise HTTPException(
                status_code=503,
                detail={"message": f"本地关联写入失败，可重试补齐：{exc}"},
            ) from exc
        return {
            "session_id": binding.session_id,
            "space_id": binding.space_id,
            "space_name": space.name,
            "kind": space.kind,
            "execution_root": binding.execution_root,
            "device_id": binding.device_id,
            "created_at": binding.created_at,
        }

    return router
