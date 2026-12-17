"""聊天域薄路由（软件设计 §8.14）：只做参数解析与错误映射，编排在各服务。

错误体沿用内核风格：已登记码带 ``detail={code,message}``，未登记场景用
``detail={message}``；删除端点统一走 §8.15。
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Callable
from dataclasses import asdict
from pathlib import Path
from typing import Any, Literal, TypeVar

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ValidationError

from uwork_kernel.api.team import register_team_route
from uwork_kernel.api.title import register_title_route
from uwork_kernel.attachment.store import AttachmentStoreError
from uwork_kernel.capability.references import ReferenceDirectory, ReferenceError
from uwork_kernel.dispatch.edit import (
    ChatEditRejected,
    ChatEditService,
    EditResendCommand,
)
from uwork_kernel.dispatch.send import (
    ChatSendService,
    SendCommand,
    SendPayloadConflict,
    SendPayloadInvalid,
)
from uwork_kernel.hitl.confirm import (
    AnswerCommand,
    ChatHitlService,
    HitlSessionLocks,
    ResumeCommand,
)
from uwork_kernel.hitl.mode import (
    PERMISSION_MODE_CONFLICT,
    PERMISSION_MODE_FAILED,
    PERMISSION_MODE_INVALID,
    PermissionModeApplyError,
    PermissionModeResult,
    PermissionModeService,
)
from uwork_kernel.model.config import ModelConfigResolver
from uwork_kernel.model.switch import (
    _MESSAGES,
    SWITCH_STATUS_INVALID,
    ModelSwitchService,
    SwitchModelRequest,
    SwitchResult,
    _json_result,
)
from uwork_kernel.platform.db import connect_db
from uwork_kernel.platform.errors import SPACE_SESSION_UNBOUND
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

ModelT = TypeVar("ModelT")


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
    sidebar = ChatSidebarService(
        account_id=account_id, db_path=db_path, official=official, spaces=spaces,
        revision_of=status_hub.revision_of if status_hub is not None else None)
    switch = ModelSwitchService(official=official, models=models)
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
                raise _not_found()
            session = view.get("session", view)
            workspace_id = str(session.get("config", {}).get("workspace_id") or "")
            bound = spaces.workspace_space_status(workspace_id) if workspace_id else None
            if space_id and (bound is None or bound[0] != space_id):
                raise _not_found()
        else:
            try:
                uuid.UUID(owner_id)
            except ValueError as exc:
                raise HTTPException(422, detail={"message": "草稿身份非法"}) from exc
        if space_id:
            with connect_db(db_path) as conn:
                if conn.execute("SELECT 1 FROM business_space WHERE id=? AND deleted_at IS NULL",
                                (space_id,)).fetchone() is None:
                    raise _not_found()
        if references is None:
            raise HTTPException(503, detail={"message": "能力目录尚未就绪"})
        try:
            return {"capabilities": [item.view for item in (await references.read()).values()]}
        except ReferenceError as exc:
            raise _send_http(exc) from exc

    @router.post("/v1/chat/send")
    async def post_send(request: Request) -> dict[str, Any]:
        command = await _parse(request, SendCommand)
        logging.getLogger("uwork_kernel.chat").info(
            "chat.send received client_message_id=%s", command.client_message_id
        )
        try:
            record = await send.send(command)
        except (
            SendPayloadConflict, SendPayloadInvalid, AttachmentStoreError,
            PermissionModeApplyError, ReferenceError, LookupError,
        ) as exc:
            raise _send_http(exc) from exc
        return asdict(record)

    @router.get("/v1/chat/dispatches/{client_message_id}")
    async def get_dispatch(client_message_id: str) -> dict[str, Any]:
        try:
            return asdict(await send.read(client_message_id))
        except LookupError as exc:
            raise _not_found() from exc

    @router.post("/v1/chat/dispatches/{client_message_id}/reconcile")
    async def post_reconcile(client_message_id: str) -> dict[str, Any]:
        try:
            return asdict(await send.reconcile(client_message_id))
        except (
            SendPayloadConflict, SendPayloadInvalid, AttachmentStoreError,
            ReferenceError, LookupError,
        ) as exc:
            raise _send_http(exc) from exc

    @router.get("/v1/chat/owners/{owner_type}/{owner_id}/dispatches/pending")
    async def get_pending_dispatches(owner_type: str, owner_id: str) -> dict[str, Any]:
        try:
            dispatches = send.pending(owner_type, owner_id)
        except SendPayloadInvalid as exc:
            raise HTTPException(422, detail={"message": str(exc)}) from exc
        return {"dispatches": [asdict(record) for record in dispatches]}

    @router.get("/v1/chat/sessions")
    async def get_chat_sessions() -> dict[str, Any]:
        return await sidebar.aggregate()

    @router.get("/v1/chat/{session_id}/snapshot")
    async def get_snapshot(session_id: str) -> dict[str, Any]:
        try:
            return await snapshot.snapshot(session_id)
        except LookupError as exc:
            raise _not_found() from exc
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
            raise _not_found() from exc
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
        command = await _parse(request, EditResendCommand)
        if command.session_id != session_id or command.target_message_id != message_id:
            raise HTTPException(
                422, detail={"message": "路径 session/message 与命令 target 不一致"}
            )
        try:
            uuid.UUID(command.client_message_id)
        except ValueError as exc:
            raise HTTPException(
                422, detail={"message": "client_message_id 必须为 UUID"}
            ) from exc
        try:
            record = await edits.edit_and_resend(command)
        except ChatEditRejected as exc:
            raise HTTPException(
                409, detail={"code": exc.code, "message": exc.message}
            ) from exc
        except SendPayloadConflict as exc:
            # 同 cmid 异 digest 并发竞态窗口（get 与 put_prepared 之间）：
            # 与 digest 判重同形 409（复审 P2-1）
            raise _send_http(exc) from exc
        except (AttachmentStoreError, ReferenceError, LookupError) as exc:
            raise _send_http(exc) from exc
        except OfficialClientError as exc:
            raise _official_http(exc) from exc
        return asdict(record)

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
        raise _permission_mode_http(result)


    @router.post("/v1/chat/{session_id}/resume")
    async def post_resume(session_id: str, request: Request) -> dict[str, Any]:
        command = await _parse(request, ResumeCommand)
        try:
            result = await hitl.resume(
                session_id, command.agent_id, command.reply_id, command.decisions
            )
        except OfficialClientError as exc:
            raise _official_http(exc) from exc
        return result.model_dump()

    @router.post("/v1/chat/{session_id}/answer")
    async def post_answer(session_id: str, request: Request) -> dict[str, Any]:
        # AskUser 问答原子回投（2026-12-01 五轮反馈，§10.6）：体态六态同 resume，
        # HTTP 恒 200；载荷 422 由 _parse 统一。
        command = await _parse(request, AnswerCommand)
        try:
            result = await hitl.answer(session_id, command)
        except OfficialClientError as exc:
            raise _official_http(exc) from exc
        return result.model_dump()

    @router.get("/v1/chat/{session_id}/rounds/{reply_id}")
    async def get_round_summary(session_id: str, reply_id: str) -> dict[str, Any]:
        try:
            return await round_read.round(session_id, reply_id)
        except LookupError as exc:
            raise _not_found() from exc

    return router


async def _parse[ModelT: BaseModel](request: Request, model: type[ModelT]) -> ModelT:
    try:
        payload: Any = await request.json()
    except ValueError:
        payload = None  # 空body/非法 JSON 统一走载荷校验失败（422）
    try:
        return model.model_validate(payload)
    except ValidationError as exc:
        raise HTTPException(
            422,
            detail={"message": f"{model.__name__} 载荷校验失败（{exc.error_count()} 处）"},
        ) from exc


def _send_http(exc: Exception) -> HTTPException:
    if isinstance(exc, ReferenceError):
        status = 422 if exc.code == "CAPABILITY_REFERENCE_INVALID" else 409
        return HTTPException(status, detail={"code": exc.code, "message": exc.message})
    if isinstance(exc, SendPayloadConflict):
        return HTTPException(
            409, detail={"code": "CHAT_DISPATCH_CONFLICT", "message": str(exc)}
        )
    if isinstance(exc, SendPayloadInvalid):
        return HTTPException(422, detail={"message": str(exc)})
    if isinstance(exc, AttachmentStoreError):
        status = 409 if exc.code == "ATTACHMENT_LIMIT" else 422
        return HTTPException(status, detail={"code": exc.code, "message": exc.message})
    if isinstance(exc, PermissionModeApplyError):
        return HTTPException(exc.status_code, detail={"code": exc.code, "message": str(exc)})
    return _not_found()


def _official_http(exc: OfficialClientError) -> HTTPException:
    """官方调用失败映射：404 同形不泄露；其余按上游不可用 502。"""
    if exc.status_code == 404:
        return _not_found()
    return HTTPException(502, detail={"message": str(exc)})


def _permission_mode_http(result: PermissionModeResult) -> HTTPException:
    """权限档五态 → HTTP（kernel 既有 detail={code,message} 风格）。"""
    mapping: dict[str, Callable[[], HTTPException]] = {
        "invalid": lambda: HTTPException(
            422, detail={"code": PERMISSION_MODE_INVALID, "message": result.message}
        ),
        "not_found": _not_found,
        "unbound": lambda: HTTPException(
            409, detail={"code": SPACE_SESSION_UNBOUND, "message": result.message}
        ),
        "conflict": lambda: HTTPException(
            409, detail={"code": PERMISSION_MODE_CONFLICT, "message": result.message}
        ),
        "failed": lambda: HTTPException(
            502, detail={"code": PERMISSION_MODE_FAILED, "message": result.message}
        ),
    }
    builder = mapping.get(result.status)
    if builder is None:  # 未知状态按 failed 收口，不静默 200
        return HTTPException(
            502, detail={"code": PERMISSION_MODE_FAILED, "message": result.message}
        )
    return builder()


def _not_found() -> HTTPException:
    return HTTPException(404, detail={"message": "会话或 dispatch 不存在或不属于当前账号"})
