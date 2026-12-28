"""消息级分支任务编排（US-CLI-215；§8.14.1）。

从来源会话的已完成助手回复处创建独立官方会话：与 snapshot/edit 共用会话锁；
校验来源与目标资格；新建官方会话并复制模型/知识库配置与权限档；拷贝截至目标
的消息并重建空运行态 ``AgentState``；沿用来源空间/执行根快照（默认空间新建同根
默认空间）；复制继承消息引用的附件登记与引用；只读继承原轮终态时刻与耗时；
写入来源回链；任一步失败清理新会话与本地关联，不触碰来源会话。
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from agentscope.message import Msg
from agentscope.state import AgentState
from pydantic import BaseModel, ConfigDict, Field

from uwork_kernel.attachment.branch_clone import clone_attachments_and_rewrite
from uwork_kernel.attachment.store import AttachmentStore
from uwork_kernel.dispatch.recover import read_all_messages, sort_key
from uwork_kernel.dispatch.send import draft_workspace_id
from uwork_kernel.hitl.mode import apply_new_session_mode
from uwork_kernel.platform.safe_log import safe_error_name
from uwork_kernel.session.branch_store import BranchRequestRecord, BranchStore
from uwork_kernel.session.locks import SessionEditLocks
from uwork_kernel.session.store import ChatStore
from uwork_kernel.session.title import (
    MAX_TITLE_GRAPHEMES,
    UNNAMED_TITLE,
    SessionTitleStore,
    grapheme_clusters,
    naming_auto_of,
    official_name_of,
)
from uwork_kernel.space.branch_binding import (
    cleanup_branch_binding,
    prepare_branch_binding,
)
from uwork_kernel.space.manager import PreparedSessionBinding
from uwork_kernel.turn.store import PendingReplyStore

logger = logging.getLogger(__name__)

CHAT_BRANCH_TARGET_INVALID = "CHAT_BRANCH_TARGET_INVALID"
CHAT_BRANCH_CONFLICT = "CHAT_BRANCH_CONFLICT"

_BRANCH_SUFFIX = "（分支）"
_UNNAMED_BRANCH_BASE = "未命名任务"


class ChatBranchRejected(RuntimeError):
    """分支前置校验失败；``code`` 为已登记错误码（§8.14）。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class BranchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    branch_request_id: str = Field(min_length=1)


class BranchCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    branch_request_id: str = Field(min_length=1)
    session_id: str = Field(min_length=1)
    message_id: str = Field(min_length=1)


def branch_title_of(source_title: str) -> str:
    """分支标题：源标题＋「（分支）」，按字素簇上限保留后缀。"""
    raw = source_title.strip()
    if raw in ("", UNNAMED_TITLE, _UNNAMED_BRANCH_BASE):
        raw = _UNNAMED_BRANCH_BASE
    budget = MAX_TITLE_GRAPHEMES - len(grapheme_clusters(_BRANCH_SUFFIX))
    clusters = grapheme_clusters(raw)
    if len(clusters) > budget:
        clusters = clusters[: max(budget - 1, 0)] + ["…"]
        raw = "".join(clusters)
    return raw + _BRANCH_SUFFIX


def _has_body_text(message: Msg) -> bool:
    return any(
        getattr(block, "type", "") == "text"
        and str(getattr(block, "text", "")).strip() != ""
        for block in message.content
    )


def _permission_mode_of(view: dict[str, Any]) -> str | None:
    session = view.get("session", view)
    state = session.get("state") if isinstance(session, dict) else None
    context = state.get("permission_context") if isinstance(state, dict) else None
    if isinstance(context, dict) and context.get("mode"):
        return str(context["mode"])
    return None


class ChatBranchService:
    """单账号消息级分支服务（锁内串行；失败清理；幂等返回）。"""

    def __init__(
        self,
        *,
        account_id: str,
        db_path: Path,
        storage: Any,
        official: Any,
        spaces: Any,
        locks: SessionEditLocks | None = None,
    ) -> None:
        self._account = account_id
        self._db_path = db_path
        self._storage = storage
        self._official = official
        self._spaces = spaces
        self._locks = locks or SessionEditLocks()
        self._store = BranchStore(db_path)
        self._dispatches = ChatStore(db_path)
        self._attachments = AttachmentStore(db_path)
        self._pending = PendingReplyStore(db_path)

    async def branch(self, command: BranchCommand) -> dict[str, Any]:
        async with self._locks.for_session(command.session_id):
            return await self._branch_locked(command)

    async def _branch_locked(self, command: BranchCommand) -> dict[str, Any]:
        existing = self._store.get_request(command.branch_request_id)
        if existing is not None:
            return self._replay(existing, command)
        if self._dispatches.list_by_owner(self._account, "session", command.session_id):
            raise ChatBranchRejected(
                CHAT_BRANCH_CONFLICT, "来源任务存在进行中的发送或编辑，暂不能创建分支任务"
            )
        view = await self._official.locate_session(command.session_id)
        if view is None:
            raise LookupError(command.session_id)
        agent_id = str(view["agent_id"])
        source_record = await self._storage.get_session(
            self._account, agent_id, command.session_id
        )
        if source_record is None:
            raise LookupError(command.session_id)
        origin_type = str(getattr(getattr(source_record, "origin", None), "type", "user"))
        if origin_type in ("team", "sop", "channel"):
            raise ChatBranchRejected(
                CHAT_BRANCH_CONFLICT, f"{origin_type} 托管任务不支持创建分支任务"
            )
        messages = await read_all_messages(
            self._storage, self._account, command.session_id
        )
        target = next((m for m in messages if str(m.id) == command.message_id), None)
        if target is None:
            raise ChatBranchRejected(CHAT_BRANCH_TARGET_INVALID, "分支目标消息不存在")
        if str(target.role) != "assistant":
            raise ChatBranchRejected(
                CHAT_BRANCH_TARGET_INVALID, "只能从助手回复创建分支任务"
            )
        if str(target.finished_reason or "") != "completed":
            raise ChatBranchRejected(
                CHAT_BRANCH_TARGET_INVALID, "仅已完成的助手回复支持创建分支任务"
            )
        if not _has_body_text(target):
            raise ChatBranchRejected(
                CHAT_BRANCH_TARGET_INVALID, "目标回复没有模型正文，不支持创建分支任务"
            )
        cutoff = sort_key(target)
        kept = [m for m in messages if sort_key(m) <= cutoff]
        source_title = self._source_title_of(view, command.session_id)
        branch_title = branch_title_of(source_title)
        session_view = view.get("session", view)
        config = session_view.get("config", {}) if isinstance(session_view, dict) else {}
        config = config if isinstance(config, dict) else {}
        record, created = self._store.put_preparing(
            account_id=self._account,
            branch_request_id=command.branch_request_id,
            source_session_id=command.session_id,
            source_agent_id=agent_id,
            source_message_id=command.message_id,
            source_title=source_title,
        )
        if not created:
            return self._replay(record, command)
        new_session_id: str | None = None
        prepared: PreparedSessionBinding | None = None
        new_workspace_id = draft_workspace_id(
            self._account, f"branch:{command.branch_request_id}"
        )
        try:
            new_session_id = await self._official.create_session(
                agent_id,
                workspace_id=new_workspace_id,
                name=branch_title,
                chat_model_config=config.get("chat_model_config"),
                fallback_chat_model_config=config.get("fallback_chat_model_config"),
                knowledge_config=config.get("knowledge_config"),
            )
            self._store.bind_target(command.branch_request_id, new_session_id, agent_id)
            prepared = prepare_branch_binding(
                self._db_path,
                self._account,
                command.session_id,
                workspace_id=new_workspace_id,
                owner_key=command.branch_request_id,
            )
            self._spaces.bind_prepared(new_session_id, prepared)
            rewritten = clone_attachments_and_rewrite(
                self._db_path,
                self._account,
                command.session_id,
                new_session_id,
                kept,
            )
            for message in rewritten:
                await self._storage.upsert_message(self._account, new_session_id, message)
            await self._storage.update_session_state(
                self._account,
                agent_id,
                new_session_id,
                AgentState(session_id=new_session_id, context=list(rewritten)),
            )
            await apply_new_session_mode(
                self._official, agent_id, new_session_id, _permission_mode_of(view)
            )
            self._store.insert_inherited_rounds(
                new_session_id, self._inherited_rows(command.session_id, kept)
            )
            return {"session_id": new_session_id, "agent_id": agent_id, "title": branch_title}
        except Exception as exc:
            await self._cleanup(
                command, new_session_id, agent_id, prepared, exc
            )
            raise

    def _replay(
        self, record: BranchRequestRecord, command: BranchCommand
    ) -> dict[str, Any]:
        if (
            record.account_id != self._account
            or record.source_session_id != command.session_id
            or record.source_message_id != command.message_id
        ):
            raise ChatBranchRejected(
                CHAT_BRANCH_CONFLICT, "branch_request_id 已绑定其他分支请求，拒绝复用"
            )
        if record.status == "created" and record.target_session_id is not None:
            return {
                "session_id": record.target_session_id,
                "agent_id": record.target_agent_id or record.source_agent_id,
                "title": branch_title_of(record.source_title),
            }
        raise ChatBranchRejected(
            CHAT_BRANCH_CONFLICT, "分支请求正在处理中或状态未知，请稍后重试"
        )

    def _source_title_of(self, view: dict[str, Any], session_id: str) -> str:
        title_store = SessionTitleStore(self._db_path)
        title, _ = title_store.projected_title(
            self._account,
            session_id,
            official_name=official_name_of(view),
            naming_auto=naming_auto_of(view),
        )
        return title

    def _inherited_rows(
        self, source_session_id: str, kept: list[Msg]
    ) -> list[tuple[str, str, int]]:
        assistant_ids = [
            str(message.id) for message in kept if str(message.role) == "assistant"
        ]
        rows = self._pending.list_session(source_session_id, assistant_ids)
        return [
            (record.reply_id, str(record.terminal_at), int(record.worked_ms))
            for record in rows
            if record.terminal_at is not None and record.terminal_at != ""
        ]

    async def _cleanup(
        self,
        command: BranchCommand,
        new_session_id: str | None,
        agent_id: str,
        prepared: PreparedSessionBinding | None,
        cause: Exception,
    ) -> None:
        logger.info(
            "chat.branch failed branch_request_id=%s source_session=%s error=%s",
            command.branch_request_id,
            command.session_id,
            safe_error_name(cause),
        )
        if new_session_id is not None:
            try:
                await self._official.delete_session(agent_id, new_session_id)
            except Exception as exc:
                logger.warning(
                    "chat.branch 回滚官方会话失败 session_id=%s error=%s",
                    new_session_id,
                    safe_error_name(exc),
                )
            try:
                self._attachments.cleanup_owner(self._account, "session", new_session_id)
            except Exception as exc:
                logger.warning(
                    "chat.branch 回滚附件失败 session_id=%s error=%s",
                    new_session_id,
                    safe_error_name(exc),
                )
            try:
                self._store.delete_inherited_rounds(new_session_id)
            except Exception as exc:
                logger.warning(
                    "chat.branch 回滚继承轮失败 session_id=%s error=%s",
                    new_session_id,
                    safe_error_name(exc),
                )
        try:
            cleanup_branch_binding(
                self._db_path,
                new_session_id or "",
                created_default_space_id=(
                    prepared.space_id
                    if prepared is not None and prepared.created_default
                    else None
                ),
            )
        except Exception as exc:
            logger.warning(
                "chat.branch 回滚空间绑定失败 branch_request_id=%s error=%s",
                command.branch_request_id,
                safe_error_name(exc),
            )
        try:
            self._store.delete_request(command.branch_request_id)
        except Exception as exc:
            logger.warning(
                "chat.branch 回滚分支请求失败 branch_request_id=%s error=%s",
                command.branch_request_id,
                safe_error_name(exc),
            )
