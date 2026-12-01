"""空间永久删除服务与装配（聊天窗口重设计 Task 17；软件设计 §8.15）。

拆分自删除域（GUARDRAIL-16 单文件上限）：本模块承载空间删除编排、官方删除面
适配器（``OfficialClient`` → 删除服务协议）与 §8.14 永久删除端点组；会话域
判据（资格预检、本地清理、默认空间级联）见 ``spaces_delete``。

空间删除流程（设计 §14.4）：confirm 必填、组织空间拒绝、全量预检零改动、
逐会话删除可续跑（失败保留剩余行与空间行）、最后关记忆＋清目录→同事务删
文件夹绑定＋空间行；不调 Workspace.reset()、不删用户磁盘文件。
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

from uwork_kernel.attachment_store import AttachmentStore
from uwork_kernel.audit import AuditWriter
from uwork_kernel.db import connect_db, tx_db
from uwork_kernel.errors import CodeMessageError, error_to_http
from uwork_kernel.official_client import OfficialClientError
from uwork_kernel.spaces_crud import SPACE_DELETE_FORBIDDEN
from uwork_kernel.spaces_delete import (
    MANAGED_SESSION_DELETE_FORBIDDEN,
    SPACE_DELETE_BLOCKED,
    SPACE_DELETE_CONFIRM_REQUIRED,
    DeleteSessionCommand,
    LocalCleanupError,
    MemoryCleanupError,
    OfficialDeleteUnavailable,
    SessionDeleteBlocked,
    SessionDeleteService,
)

_DELETE_STATUS_BY_CODE: dict[str, int] = {
    SPACE_DELETE_BLOCKED: 409,
    SPACE_DELETE_CONFIRM_REQUIRED: 422,
    SPACE_DELETE_FORBIDDEN: 409,
    MANAGED_SESSION_DELETE_FORBIDDEN: 409,
}


class SpaceDeleteBlocked(CodeMessageError):
    """空间删除资格拒绝（confirm/组织归属/任一会话不合格）。"""


class DeleteSpaceCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    space_id: str = Field(min_length=1)
    confirm: bool = False


class DeleteSpacePayload(BaseModel):
    """DELETE /v1/spaces 请求体（§8.14：必须 {confirm:true}）。"""

    confirm: bool = False


@dataclass(frozen=True, slots=True)
class SpaceDeleteResult:
    space_id: str
    session_count: int = 0
    deleted_sessions: int = 0
    already_deleted: bool = False
    warnings: tuple[str, ...] = ()


class OfficialDeleteGateway:
    """OfficialClient 公开路由 → 删除服务协议适配（存在性/状态/托管来源/删除）。"""

    def __init__(self, official: Any, account_id: str, storage: Any = None) -> None:
        self._official = official
        self._account = account_id
        self._storage = storage

    async def locate_session(self, session_id: str) -> dict[str, Any] | None:
        try:
            located: dict[str, Any] | None = await self._official.locate_session(session_id)
            return located
        except OfficialClientError as exc:
            raise OfficialDeleteUnavailable(session_id) from exc

    async def session_view(self, agent_id: str, session_id: str) -> dict[str, Any] | None:
        try:
            status = await self._official.status(agent_id, session_id)
        except OfficialClientError as exc:
            if exc.status_code == 404:
                return None
            raise OfficialDeleteUnavailable(session_id) from exc
        return {
            "status": str(status.get("status", "unknown")),
            "management_kind": await self._management_kind(agent_id, session_id),
        }

    async def _management_kind(self, agent_id: str, session_id: str) -> str:
        """外部托管来源（官方 storage 会话记录 origin.type；无记录按普通会话）。"""
        if self._storage is None:
            return "session"
        record = await self._storage.get_session(self._account, agent_id, session_id)
        return str(getattr(getattr(record, "origin", None), "type", "") or "session")

    async def queue(self, agent_id: str, session_id: str) -> list[dict[str, Any]]:
        try:
            items: list[dict[str, Any]] = await self._official.queue(agent_id, session_id)
            return items
        except OfficialClientError as exc:
            raise OfficialDeleteUnavailable(session_id) from exc

    async def delete_session(self, agent_id: str, session_id: str) -> bool:
        """官方删除；False＝官方本就不存在（already_deleted）。"""
        try:
            await self._official.delete_session(agent_id, session_id)
            return True
        except OfficialClientError as exc:
            if exc.status_code == 404:
                return False
            raise OfficialDeleteUnavailable(session_id) from exc


class SpaceDeleteService:
    """空间永久删除编排：全量预检零改动→逐会话删除可续跑→记忆→绑定＋空间行。"""

    def __init__(
        self,
        account_id: str,
        db_path: Path,
        official: Any,
        attachments: Any = None,
        audit: Any = None,
        memory: Any = None,
        sessions: Any = None,
        cloud: Any = None,
    ) -> None:
        self._account = account_id
        self._db_path = db_path
        self._official = official
        self._audit = audit
        self.memory = memory
        self._guard = sessions or SessionDeleteService(
            account_id, db_path, official, attachments=attachments,
            audit=audit if audit is not None else AuditWriter(),
            memory=memory, cloud=cloud,
        )

    async def delete_space(self, command: DeleteSpaceCommand) -> SpaceDeleteResult:
        if not command.confirm:
            raise SpaceDeleteBlocked(
                SPACE_DELETE_CONFIRM_REQUIRED,
                "空间永久删除须携带 {confirm:true}",
                {"reason": "confirm_required"},
            )
        space = self._space_row(command.space_id)
        if space is None:
            return SpaceDeleteResult(space_id=command.space_id, already_deleted=True)
        if space["owner_type"] == "organization":
            raise SpaceDeleteBlocked(
                SPACE_DELETE_FORBIDDEN,
                "组织空间只归档，不永久删除",
                {"reason": "organization", "space_id": command.space_id},
            )
        session_ids = self._session_ids(command.space_id)
        await self._preflight_all(session_ids)
        # §14.4 第 5 条三数量在删除前快照（逐会话清理会顺带删附件行）
        counts = self._audit_counts(command.space_id, session_ids)
        # 逐会话删除可续跑：失败保留空间行与剩余行，已删不恢复（§14.4）
        for sid in session_ids:
            try:
                await self._guard.delete(sid)
            except SessionDeleteBlocked as exc:
                raise _space_blocked(exc, sid, len(session_ids)) from exc
        deleted_count = len(session_ids)
        warnings: list[str] = []
        if self.memory is not None:
            try:
                await self.memory.close_space(command.space_id)
                self.memory.cleanup_directory(command.space_id)
            except Exception as exc:
                warnings.append("memory_cleanup")
                self._warn_audit(command.space_id, counts, warnings)
                raise MemoryCleanupError(command.space_id) from exc
        self._delete_space_rows(command.space_id, trigger="space_delete", counts=counts)
        return SpaceDeleteResult(
            space_id=command.space_id,
            session_count=deleted_count,
            deleted_sessions=deleted_count,
            warnings=tuple(warnings),
        )

    async def _preflight_all(self, session_ids: list[str]) -> None:
        """全量预检：任一不合格整体拒绝且零改动（§14.4）。"""
        for sid in session_ids:
            try:
                await self._guard.preflight(sid)
            except SessionDeleteBlocked as exc:
                raise _space_blocked(exc, sid, len(session_ids)) from exc

    def _session_ids(self, space_id: str) -> list[str]:
        with connect_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT session_id FROM business_space_session WHERE space_id=?"
                " ORDER BY session_id",
                (space_id,),
            ).fetchall()
        return [str(row[0]) for row in rows]

    def _space_row(self, space_id: str) -> dict[str, Any] | None:
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT owner_type FROM business_space WHERE id=?", (space_id,)
            ).fetchone()
        return None if row is None else {"owner_type": str(row[0])}

    def _audit_counts(self, space_id: str, session_ids: list[str]) -> dict[str, int]:
        """§14.4 第 5 条三数量快照：会话数量、附件数量、绑定数量（文件夹绑定行）。"""
        attachments = 0
        with connect_db(self._db_path) as conn:
            for sid in session_ids:
                (n,) = conn.execute(
                    "SELECT COUNT(*) FROM business_chat_attachment"
                    " WHERE account_id=? AND owner_type='session' AND owner_id=?",
                    (self._account, sid),
                ).fetchone()
                attachments += int(n)
            (bindings,) = conn.execute(
                "SELECT COUNT(*) FROM business_space_folder WHERE space_id=?",
                (space_id,),
            ).fetchone()
        return {
            "session_count": len(session_ids),
            "attachment_count": attachments,
            "binding_count": int(bindings),
        }

    def _delete_space_rows(
        self, space_id: str, *, trigger: str, counts: dict[str, int] | None = None
    ) -> None:
        """同事务删文件夹绑定与空间行并写 space.deleted 审计（元数据＋§14.4 三数量）。"""
        with tx_db(self._db_path) as conn:
            conn.execute(
                "DELETE FROM business_space_folder WHERE space_id=?", (space_id,)
            )
            conn.execute("DELETE FROM business_space WHERE id=?", (space_id,))
            if self._audit is not None:
                payload: dict[str, Any] = {
                    "account_id": self._account,
                    "space_id": space_id,
                    "result": "deleted",
                    "trigger": trigger,
                }
                if counts is not None:
                    payload.update(counts)
                self._audit.append(conn, "space.deleted", payload)

    def _warn_audit(
        self, space_id: str, counts: dict[str, int], warnings: list[str]
    ) -> None:
        """warning 元数据审计（独立事务；空间行与绑定保留供重试；三数量同快照）。"""
        if self._audit is None:
            return
        with tx_db(self._db_path) as conn:
            self._audit.append(
                conn,
                "space.deleted",
                {
                    "account_id": self._account,
                    "space_id": space_id,
                    **counts,
                    "result": "warning",
                    "warnings": list(warnings),
                },
            )


def _space_blocked(
    exc: SessionDeleteBlocked, session_id: str, session_count: int
) -> SpaceDeleteBlocked:
    """会话级拒绝整体升级为空间级拒绝（附会话定位与任务数）。"""
    extra = dict(exc.extra or {})
    extra.update({"session_id": session_id, "session_count": session_count})
    return SpaceDeleteBlocked(exc.code, exc.message, extra)


def build_spaces_delete_router(
    *,
    account_id: str,
    account_dir: Path,
    official: Any,
    cloud: Any = None,
    memory: Any = None,
) -> APIRouter:
    """§8.14 永久删除端点组（账号运行时装配；服务与审计写入器随 builder 单例）。

    ``official``＝删除服务协议（生产经 ``OfficialDeleteGateway`` 适配
    ``OfficialClient``，见 app.py 装配段）。
    """
    db_path = account_dir / "platform.db"
    audit = AuditWriter()
    attachments = AttachmentStore(db_path)
    sessions = SessionDeleteService(
        account_id, db_path, official, attachments=attachments, audit=audit,
        memory=memory, cloud=cloud,
    )
    spaces = SpaceDeleteService(
        account_id, db_path, official, attachments=attachments, audit=audit,
        memory=memory, sessions=sessions, cloud=cloud,
    )
    router = APIRouter()

    @router.delete("/v1/sessions/{session_id}", status_code=204)
    async def delete_session_endpoint(session_id: str) -> Response:
        try:
            await sessions.delete_session(DeleteSessionCommand(session_id=session_id))
        except CodeMessageError as exc:
            raise error_to_http(exc, _DELETE_STATUS_BY_CODE) from exc
        except (OfficialDeleteUnavailable, LocalCleanupError, MemoryCleanupError) as exc:
            raise HTTPException(
                status_code=503, detail={"message": f"删除未完成，可重试：{exc}"}
            ) from exc
        return Response(status_code=204)

    @router.delete("/v1/spaces/{space_id}", status_code=204)
    async def delete_space_endpoint(
        space_id: str, payload: DeleteSpacePayload
    ) -> Response:
        try:
            await spaces.delete_space(
                DeleteSpaceCommand(space_id=space_id, confirm=payload.confirm)
            )
        except CodeMessageError as exc:
            raise error_to_http(exc, _DELETE_STATUS_BY_CODE) from exc
        except (OfficialDeleteUnavailable, LocalCleanupError, MemoryCleanupError) as exc:
            raise HTTPException(
                status_code=503, detail={"message": f"删除未完成，可重试：{exc}"}
            ) from exc
        return Response(status_code=204)

    return router
