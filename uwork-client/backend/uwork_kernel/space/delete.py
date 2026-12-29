"""任务永久删除与删除域共享面（聊天窗口重设计 Task 17；设计 §14、软件设计 §8.15）。

回收站作废后的唯一删除路径（端点组见 spaces_delete_space）：

- 资格预检（§14.2）：官方非 running＋queue 空＋本地无 dispatching/unknown
  dispatch＋无非终态 pending＋billable 轮云端 closed（查询失败不删除）；停驻态
  由本地未收尾轮裁决（失败轮残留 ASKING 的陈旧停驻不阻塞删除）；官方不存在＝
  already_deleted；5xx 后复查不存在同口径；外部托管（team/sop/channel）拒绝；
- 任务删除（§14.3）：官方 delete→专属默认空间级联（先关记忆实例）→本地单
  事务清理（保留 settle outbox 全状态/账本/审计）→记忆目录清理→删空间绑定行；
- 边界：不调 Workspace.reset()、不删用户磁盘文件与共享 data/ blob；审计只写
  元数据（标识/任务数/结果/warning），不含正文、路径或凭据。
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from uwork_kernel.platform.db import connect_db, tx_db
from uwork_kernel.platform.errors import CodeMessageError
from uwork_kernel.turn.contract import CLOUD_TERMINAL_STATUSES, PARKED_STATUSES
from uwork_kernel.turn.store import PendingReplyStore

# 错误码（SPACE_DELETE_BLOCKED/CONFIRM_REQUIRED 见软件设计 §8.14 登记）
SPACE_DELETE_BLOCKED = "SPACE_DELETE_BLOCKED"
SPACE_DELETE_CONFIRM_REQUIRED = "SPACE_DELETE_CONFIRM_REQUIRED"
MANAGED_SESSION_DELETE_FORBIDDEN = "MANAGED_SESSION_DELETE_FORBIDDEN"
# 外部托管来源（§8.15：专家团/标准作业流程/消息渠道，官方删除会级联成员会话）
_MANAGED_KINDS = frozenset({"team", "sop", "channel"})


class OfficialDeleteUnavailable(RuntimeError):
    """官方删除面不可用或结果未知（可重试；本地行保留作锚点）。"""


class LocalCleanupError(RuntimeError):
    """本地清理失败（可重试；保留本地行作为重试锚点）。"""


class MemoryCleanupError(RuntimeError):
    """记忆实例关闭或目录清理失败（可重试；保留空间行）。"""


class SessionDeleteBlocked(CodeMessageError):
    """会话删除资格拒绝（托管/in_flight/editing/settling）。"""


class DeleteSessionCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    session_id: str = Field(min_length=1)
    agent_id: str | None = None


@dataclass(frozen=True, slots=True)
class SessionDeleteResult:
    session_id: str
    already_deleted: bool = False
    space_deleted: bool = False
    warnings: tuple[str, ...] = ()


def _blocked(reason: str, session_id: str, message: str) -> SessionDeleteBlocked:
    return SessionDeleteBlocked(
        SPACE_DELETE_BLOCKED, message, {"reason": reason, "session_id": session_id}
    )


class SessionDeleteService:
    """单会话永久删除编排：资格预检→官方删除→本地清理→默认空间级联。"""

    def __init__(
        self,
        account_id: str,
        db_path: Path,
        official: Any,
        attachments: Any = None,
        audit: Any = None,
        memory: Any = None,
        cloud: Any = None,
        hooks: Any = None,
    ) -> None:
        self._account = account_id
        self._db_path = db_path
        self.official = official
        self.attachments = attachments
        self.memory = memory
        self._audit = audit
        self._cloud = cloud
        self._hooks = hooks

    # —— 产品接口（会话直删；空间级联经 preflight/delete 两步守卫复用） ——

    async def delete_session(self, command: DeleteSessionCommand) -> SessionDeleteResult:
        session_id = command.session_id
        space_id = self._binding_space(session_id)
        if space_id is None:
            return SessionDeleteResult(session_id=session_id, already_deleted=True)
        agent_id, present = await self._resolve_agent(session_id, command.agent_id)
        if present and agent_id is not None:
            await self._reject_disqualified(agent_id, session_id)
        already_deleted = not present
        if agent_id is not None:
            deleted = await self._delete_official(agent_id, session_id)
            already_deleted = already_deleted or not deleted
        cascade = self._is_exclusive_default(self._space_row(space_id), space_id, session_id)
        if cascade and self.memory is not None:
            try:
                await self.memory.close_space(space_id)
            except Exception as exc:
                raise MemoryCleanupError(space_id) from exc
        self._cleanup_attachments(session_id)
        self._cleanup_local_rows(session_id, space_id, already_deleted)
        warnings: list[str] = []
        space_deleted = cascade and self._finalize_default_space(space_id, warnings)
        if self._hooks is not None:
            await self._hooks.session_end(session_id, "delete")
        return SessionDeleteResult(
            session_id=session_id,
            already_deleted=already_deleted,
            space_deleted=space_deleted,
            warnings=tuple(warnings),
        )

    async def preflight(self, session_id: str) -> None:
        """删除资格预检（空间全量预检复用）；只读不改动。"""
        agent_id, present = await self._resolve_agent(session_id, None)
        if present and agent_id is not None:
            await self._reject_disqualified(agent_id, session_id)

    async def delete(self, session_id: str) -> SessionDeleteResult:
        return await self.delete_session(DeleteSessionCommand(session_id=session_id))

    # —— 资格预检（§14.2；拒绝原因统一映射 reason=in_flight/editing/settling） ——

    async def _resolve_agent(
        self, session_id: str, agent_id: str | None
    ) -> tuple[str | None, bool]:
        """agent 解析（§14.2）：命令已带 agent_id 优先，旧会话经官方列表反查。"""
        try:
            located = await self.official.locate_session(session_id)
        except OfficialDeleteUnavailable:
            raise
        except Exception as exc:
            raise OfficialDeleteUnavailable(session_id) from exc
        present = located is not None
        if agent_id is not None:
            return agent_id, present
        resolved = str((located or {}).get("agent_id") or "")
        return (resolved or None), present

    async def _reject_disqualified(self, agent_id: str, session_id: str) -> None:
        try:
            view = await self.official.session_view(agent_id, session_id)
            if view is None:
                return  # 官方已不存在：进入 already_deleted 路径
            if str(view.get("management_kind") or "session") in _MANAGED_KINDS:
                raise SessionDeleteBlocked(
                    MANAGED_SESSION_DELETE_FORBIDDEN,
                    "外部托管会话不允许在此删除",
                    {"reason": "managed", "session_id": session_id},
                )
            status = str(view.get("status") or "unknown")
            # running 一律拒绝；停驻态由下方本地未收尾轮/队列裁决——失败轮残留
            # ASKING 工具调用造成的陈旧停驻不构成「在途」。
            if status == "running":
                raise _blocked("in_flight", session_id, "会话仍在执行中，稍后再试")
            if status != "idle" and status not in PARKED_STATUSES:
                raise _blocked("in_flight", session_id, "会话状态未知，暂不能删除")
            if await self.official.queue(agent_id, session_id):
                raise _blocked("in_flight", session_id, "会话仍有待发送消息")
        except (OfficialDeleteUnavailable, CodeMessageError):
            raise
        except Exception as exc:
            raise OfficialDeleteUnavailable(session_id) from exc
        self._reject_local_inflight(session_id)
        await self._reject_unsettled(session_id)

    def _reject_local_inflight(self, session_id: str) -> None:
        """dispatching/unknown 发送或编辑 dispatch、非终态 pending 拒绝。"""
        with connect_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT operation FROM business_chat_dispatch WHERE account_id=?"
                " AND status IN ('dispatching','unknown') AND (session_id=?"
                "  OR (owner_type='session' AND owner_id=?))",
                (self._account, session_id, session_id),
            ).fetchall()
        for row in rows:
            if str(row[0]) == "edit_resend":
                raise _blocked("editing", session_id, "编辑重发尚未完成")
        if rows:
            raise _blocked("in_flight", session_id, "会话有进行中的发送")
        for record in PendingReplyStore(self._db_path).list_nonterminal():
            if record.session_id == session_id:
                raise _blocked("in_flight", session_id, "会话有未收尾执行轮")

    async def _reject_unsettled(self, session_id: str) -> None:
        """billable 轮云端须达终态 closed/stopped/expired；nonbillable/准入拒绝放行。

        云端轮状态查询失败不删除（存在性未知）；终态口径＝§8.15（2026-12-01 回写）。
        """
        with connect_db(self._db_path) as conn:
            rows = conn.execute(
                "SELECT reply_id FROM business_pending_reply WHERE session_id=?"
                " AND billable=1 AND run_state<>'admission_rejected'",
                (session_id,),
            ).fetchall()
        if not rows:
            return
        if self._cloud is None:
            raise OfficialDeleteUnavailable(session_id)  # 无云端面无法核验，不删除
        for row in rows:
            reply_id = str(row[0])
            try:
                round_view = await self._cloud.get_round(reply_id)
            except Exception as exc:
                raise OfficialDeleteUnavailable(session_id) from exc
            if round_view is None or "status" not in round_view:
                raise OfficialDeleteUnavailable(session_id)  # 存在性未知不删除
            if str(round_view["status"]) not in CLOUD_TERMINAL_STATUSES:
                raise _blocked("settling", session_id, "有未结清的计费轮次")

    # —— 官方删除与本地清理（§14.3） ——

    async def _delete_official(self, agent_id: str, session_id: str) -> bool:
        """官方删除；5xx 先复查存在性——已不存在按 already_deleted 继续。"""
        try:
            return bool(await self.official.delete_session(agent_id, session_id))
        except OfficialDeleteUnavailable:
            if await self.official.locate_session(session_id) is None:
                return False
            raise

    def _cleanup_attachments(self, session_id: str) -> None:
        """附件行/引用/授权清理（FK 级联）；只删平台行，不删用户源文件。"""
        if self.attachments is None:
            return
        try:
            self.attachments.cleanup_owner(self._account, "session", session_id)
        except LocalCleanupError:
            raise
        except Exception as exc:
            raise LocalCleanupError(session_id) from exc

    def _cleanup_local_rows(
        self, session_id: str, space_id: str, already_deleted: bool
    ) -> None:
        """本地单事务：删会话关联、dispatch、终态 pending；outbox/账本/审计保留。"""
        with tx_db(self._db_path) as conn:
            conn.execute(
                "DELETE FROM business_space_session WHERE session_id=?", (session_id,)
            )
            conn.execute(
                "DELETE FROM business_chat_dispatch WHERE account_id=? AND"
                " (session_id=? OR (owner_type='session' AND owner_id=?))",
                (self._account, session_id, session_id),
            )
            conn.execute(
                "DELETE FROM business_pending_reply WHERE session_id=?"
                " AND run_state IN ('terminal','admission_rejected')",
                (session_id,),
            )
            if self._audit is not None:
                self._audit.append(
                    conn,
                    "session.deleted",
                    {
                        "account_id": self._account,
                        "session_id": session_id,
                        "space_id": space_id,
                        "result": "already_deleted" if already_deleted else "deleted",
                    },
                )

    def _finalize_default_space(self, space_id: str, warnings: list[str]) -> bool:
        """专属默认空间善后：清记忆目录→同事务删文件夹绑定＋空间行；失败保留行。"""
        if self.memory is not None:
            try:
                self.memory.cleanup_directory(space_id)
            except Exception:
                warnings.append("memory_cleanup")
                self._warn_audit(space_id, warnings)
                return False  # 目录清理失败：空间行保留供重试，会话删除不回滚
        with tx_db(self._db_path) as conn:
            conn.execute(
                "DELETE FROM business_space_folder WHERE space_id=?", (space_id,)
            )
            conn.execute("DELETE FROM business_space WHERE id=?", (space_id,))
            if self._audit is not None:
                self._audit.append(
                    conn,
                    "space.deleted",
                    {
                        "account_id": self._account,
                        "space_id": space_id,
                        "result": "deleted",
                        "trigger": "session_cascade",
                    },
                )
        return True

    def _warn_audit(self, space_id: str, warnings: list[str]) -> None:
        """warning 元数据审计（独立事务；不回滚已完成的删除）。"""
        if self._audit is None:
            return
        with tx_db(self._db_path) as conn:
            self._audit.append(
                conn,
                "space.deleted",
                {
                    "account_id": self._account,
                    "space_id": space_id,
                    "result": "warning",
                    "warnings": list(warnings),
                },
            )

    # —— 本地读取设施 ——

    def _binding_space(self, session_id: str) -> str | None:
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT space_id FROM business_space_session WHERE session_id=?",
                (session_id,),
            ).fetchone()
        return None if row is None else str(row[0])

    def _space_row(self, space_id: str) -> dict[str, Any] | None:
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT owner_type, kind, default_session_id FROM business_space"
                " WHERE id=?",
                (space_id,),
            ).fetchone()
        if row is None:
            return None
        return {
            "owner_type": str(row[0]),
            "kind": str(row[1]),
            "default_session_id": None if row[2] is None else str(row[2]),
        }

    def _is_exclusive_default(
        self, space: dict[str, Any] | None, space_id: str, session_id: str
    ) -> bool:
        """专属默认空间＝kind=default、归属本会话、未转普通且无其他会话（D-09）。"""
        if space is None or space["kind"] != "default":
            return False
        if space["default_session_id"] != session_id:
            return False
        with connect_db(self._db_path) as conn:
            (others,) = conn.execute(
                "SELECT COUNT(*) FROM business_space_session WHERE space_id=?"
                " AND session_id<>?",
                (space_id, session_id),
            ).fetchone() or (0,)
        return int(others) == 0
