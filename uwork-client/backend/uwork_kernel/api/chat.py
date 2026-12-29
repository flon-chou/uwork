"""聊天域薄路由（软件设计 §8.14）：只做参数解析与错误映射，编排在各服务。

错误体沿用内核风格：域错误统一带 ``detail={code,message}``，其余保留
``detail={message}``；发送链路错误映射见 ``api/chat_errors.py``；删除端点统一走 §8.15。
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Callable
from dataclasses import asdict
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import ValidationError

from uwork_kernel.api.chat_errors import (
    CHAT_DISPATCH_INVALID,
    chat_http_error,
    mapped,
    not_found,
    official_http,
    parse_request,
    permission_mode_http,
)
from uwork_kernel.api.team import register_team_route
from uwork_kernel.api.title import register_title_route
from uwork_kernel.capability.commands import list_command_catalog
from uwork_kernel.capability.references import (
    ReferenceDirectory,
    ReferenceError,
    usable_plugin_ids,
)
from uwork_kernel.dispatch.branch import (
    BranchCommand,
    BranchRequest,
    ChatBranchService,
)
from uwork_kernel.dispatch.edit import ChatEditService, EditResendCommand
from uwork_kernel.dispatch.send import (
    ChatSendService,
    SendCommand,
    SendPayloadInvalid,
)
from uwork_kernel.hitl.confirm import (
    AnswerCommand,
    ChatHitlService,
    HitlSessionLocks,
    ResumeCommand,
)
from uwork_kernel.hitl.mode import (
    PERMISSION_MODE_INVALID,
    PermissionModeService,
)
from uwork_kernel.model.resolver import ModelConfigResolver
from uwork_kernel.model.switch import (
    _MESSAGES,
    SWITCH_STATUS_INVALID,
    ModelSwitchService,
    SwitchModelRequest,
    SwitchResult,
    _json_result,
)
from uwork_kernel.platform.db import connect_db
from uwork_kernel.session.locks import OfficialSessionLocks, SessionEditLocks
from uwork_kernel.session.sidebar import ChatSidebarService
from uwork_kernel.session.snapshot import (
    DEFAULT_HISTORY_LIMIT,
    ChatSnapshotService,
    HistoryUnavailable,
    SnapshotEditInProgress,
)
from uwork_kernel.session.team import TeamDetailService
from uwork_kernel.session.title import SessionRenameService
from uwork_kernel.transport.client import OfficialClientError
from uwork_kernel.turn.read import RoundReadService
from uwork_kernel.turn.store import PendingReplyStore

logger = logging.getLogger(__name__)


def build_chat_router(
    *,
    account_id: str,
    db_path: Path,
    official: Any,
    spaces: Any,
    models: ModelConfigResolver,
    locks: SessionEditLocks | None = None,
    cloud: Any = None,
    close: Any = None,
    storage: Any = None,
    bus: Any = None,
    references: ReferenceDirectory | None = None,
    preheat: Callable[[str, str], None] | None = None,
    hooks: Any | None = None,
    status_hub: Any = None,
) -> APIRouter:
    """账号运行时聊天域路由；``cloud``/``close`` 与 ``storage``/``bus`` 为云端/官方依赖，
    缺省 None 仅供路由薄层测试装配；``status_hub`` 提供修订号轴与标题变更推送。"""
    edit_locks = locks or SessionEditLocks()
    pending = PendingReplyStore(db_path)
    send = ChatSendService(
        account_id=account_id,
        db_path=db_path,
        official=official,
        spaces=spaces,
        model_config=models,
        references=references,
        preheat=preheat,
        hooks=hooks,
    )
    edits = ChatEditService(
        account_id=account_id,
        db_path=db_path,
        storage=storage,
        official=official,
        locks=edit_locks,
        run_locks=OfficialSessionLocks(bus) if bus is not None else None,
        bus=bus,
        references=references,
    )
    titles = SessionRenameService(
        db_path=db_path, official=official,
        on_renamed=status_hub.notify_title if status_hub is not None else None)
    snapshot = ChatSnapshotService(
        account_id=account_id, db_path=db_path, official=official, locks=edit_locks,
        edits=edits, preheat=preheat,
    )
    branch = ChatBranchService(
        account_id=account_id,
        db_path=db_path,
        storage=storage,
        official=official,
        spaces=spaces,
        locks=edit_locks,
    )
    sidebar = ChatSidebarService(
        account_id=account_id, db_path=db_path, official=official, spaces=spaces,
        revision_of=status_hub.revision_of if status_hub is not None else None)
    switch = ModelSwitchService(official=official, models=models, hooks=hooks)
    permission_mode = PermissionModeService(official=official, spaces=spaces)
    hitl = ChatHitlService(
        official=official, cloud=cloud, close=close,
        store=pending, locks=HitlSessionLocks(),
    )
    round_read = RoundReadService(
        account_id=account_id, db_path=db_path, cloud=cloud, pending=pending
    )
    router = APIRouter()
    register_title_route(router, titles)
    register_team_route(router, TeamDetailService(official=official))

    @router.get("/v1/capabilities/references")
    async def get_references(owner_type: Literal["draft", "session"], owner_id: str,
                             space_id: str | None = None) -> dict[str, Any]:
        if owner_type == "session":
            view = await official.locate_session(owner_id)
            if view is None:
                raise not_found()
            session = view.get("session", view)
            workspace_id = str(session.get("config", {}).get("workspace_id") or "")
            bound = spaces.workspace_space_status(workspace_id) if workspace_id else None
            if space_id and (bound is None or bound[0] != space_id):
                raise not_found()
        else:
            try:
                uuid.UUID(owner_id)
            except ValueError as exc:
                raise HTTPException(422, detail={"message": "草稿身份非法"}) from exc
        if space_id:
            with connect_db(db_path) as conn:
                if conn.execute("SELECT 1 FROM business_space WHERE id=? AND deleted_at IS NULL",
                                (space_id,)).fetchone() is None:
                    raise not_found()
        if references is None:
            raise HTTPException(503, detail={"message": "能力目录尚未就绪"})
        try:
            entries = await references.read(space_id=space_id)
            commands = list_command_catalog(
                references.assembly, allowed_plugins=usable_plugin_ids(entries))
            return {
                "capabilities": [item.view for item in entries.values()],
                "commands": commands,
            }
        except ReferenceError as exc:
            raise chat_http_error(exc) from exc

    @router.post("/v1/chat/send")
    async def post_send(request: Request) -> dict[str, Any]:
        command = await parse_request(request, SendCommand, code=CHAT_DISPATCH_INVALID)
        logger.info("chat.send received client_message_id=%s", command.client_message_id)
        record = await mapped(lambda: send.send(command))
        return asdict(record)

    @router.get("/v1/chat/dispatches/{client_message_id}")
    async def get_dispatch(client_message_id: str) -> dict[str, Any]:
        return asdict(await mapped(lambda: send.read(client_message_id)))

    @router.post("/v1/chat/dispatches/{client_message_id}/reconcile")
    async def post_reconcile(client_message_id: str) -> dict[str, Any]:
        return asdict(await mapped(lambda: send.reconcile(client_message_id)))

    @router.get("/v1/chat/owners/{owner_type}/{owner_id}/dispatches/pending")
    async def get_pending_dispatches(owner_type: str, owner_id: str) -> dict[str, Any]:
        try:
            dispatches = send.pending(owner_type, owner_id)
        except SendPayloadInvalid as exc:
            raise HTTPException(
                422, detail={"code": CHAT_DISPATCH_INVALID, "message": str(exc)}
            ) from exc
        return {"dispatches": [asdict(record) for record in dispatches]}

    @router.get("/v1/chat/sessions")
    async def get_chat_sessions() -> dict[str, Any]:
        return await sidebar.aggregate()

    @router.get("/v1/chat/{session_id}/snapshot")
    async def get_snapshot(session_id: str) -> dict[str, Any]:
        try:
            return await snapshot.snapshot(session_id)
        except LookupError as exc:
            raise not_found() from exc
        except OfficialClientError as exc:
            raise HTTPException(502, detail={"message": str(exc)}) from exc

    @router.get("/v1/chat/{session_id}/history")
    async def get_history(
        session_id: str,
        before: str | None = None,
        limit: int = Query(DEFAULT_HISTORY_LIMIT, ge=1, le=200),
    ) -> dict[str, Any]:
        try:
            return await snapshot.history(session_id, before=before, limit=limit)
        except LookupError as exc:
            raise not_found() from exc
        except SnapshotEditInProgress as exc:
            raise HTTPException(
                409, detail={"code": "CHAT_EDIT_CONFLICT", "message": str(exc)}
            ) from exc
        except HistoryUnavailable as exc:
            raise HTTPException(502, detail={"message": str(exc)}) from exc


    @router.post("/v1/chat/{session_id}/messages/{message_id}/edit-and-resend")
    async def post_edit_and_resend(
        session_id: str, message_id: str, request: Request
    ) -> dict[str, Any]:
        command = await parse_request(request, EditResendCommand, code=CHAT_DISPATCH_INVALID)
        if command.session_id != session_id or command.target_message_id != message_id:
            raise HTTPException(
                422,
                detail={
                    "code": CHAT_DISPATCH_INVALID,
                    "message": "路径 session/message 与命令 target 不一致",
                },
            )
        try:
            uuid.UUID(command.client_message_id)
        except ValueError as exc:
            raise HTTPException(
                422,
                detail={
                    "code": CHAT_DISPATCH_INVALID,
                    "message": "client_message_id 必须为 UUID",
                },
            ) from exc
        record = await mapped(lambda: edits.edit_and_resend(command))
        return asdict(record)

    @router.post("/v1/chat/{session_id}/messages/{message_id}/branch")
    async def post_branch(
        session_id: str, message_id: str, request: Request
    ) -> dict[str, Any]:
        payload = await parse_request(request, BranchRequest, code=CHAT_DISPATCH_INVALID)
        try:
            uuid.UUID(payload.branch_request_id)
        except ValueError as exc:
            raise HTTPException(
                422,
                detail={
                    "code": CHAT_DISPATCH_INVALID,
                    "message": "branch_request_id 必须为 UUID",
                },
            ) from exc
        command = BranchCommand(
            branch_request_id=payload.branch_request_id,
            session_id=session_id,
            message_id=message_id,
        )
        return await mapped(lambda: branch.branch(command))

    @router.patch("/v1/sessions/{session_id}/model")
    async def patch_model(session_id: str, request: Request) -> Response:
        try:
            body = SwitchModelRequest.model_validate(await request.json())
        except ValidationError:
            return _json_result(
                SwitchResult(
                    SWITCH_STATUS_INVALID, 422, _MESSAGES[SWITCH_STATUS_INVALID]
                )
            )
        return _json_result(await switch.switch(session_id, body.model_id))


    @router.patch("/v1/chat/{session_id}/permission-mode")
    async def patch_permission_mode(session_id: str, request: Request) -> dict[str, Any]:
        try:
            body = await request.json()
        except ValueError:
            body = None
        mode = body.get("permission_mode") if isinstance(body, dict) else None
        if not isinstance(mode, str):
            raise HTTPException(
                422,
                detail={
                    "code": PERMISSION_MODE_INVALID,
                    "message": "载荷须为 {permission_mode: str}",
                },
            )
        result = await permission_mode.set(session_id, mode)
        if result.status == "ok":
            return {"permission_mode": result.mode}
        raise permission_mode_http(result)


    @router.post("/v1/chat/{session_id}/resume")
    async def post_resume(session_id: str, request: Request) -> dict[str, Any]:
        command = await parse_request(request, ResumeCommand)
        try:
            result = await hitl.resume(
                session_id, command.agent_id, command.reply_id, command.decisions
            )
        except OfficialClientError as exc:
            raise official_http(exc) from exc
        return result.model_dump()

    @router.post("/v1/chat/{session_id}/answer")
    async def post_answer(session_id: str, request: Request) -> dict[str, Any]:
        # AskUser 问答原子回投（2026-12-01 五轮反馈，§10.6）：体态六态同 resume，
        # HTTP 恒 200；载荷 422 由 parse_request 统一。
        command = await parse_request(request, AnswerCommand)
        try:
            result = await hitl.answer(session_id, command)
        except OfficialClientError as exc:
            raise official_http(exc) from exc
        return result.model_dump()

    @router.get("/v1/chat/{session_id}/rounds/{reply_id}")
    async def get_round_summary(session_id: str, reply_id: str) -> dict[str, Any]:
        try:
            return await round_read.round(session_id, reply_id)
        except LookupError as exc:
            raise not_found() from exc

    return router
