"""附件域薄路由（聊天窗口重设计 Task 7；软件设计 §8.14 附件端点组）。

只做参数解析与错误映射，编排逻辑在 ``AttachmentService``：登记/移除、owner
清单、重验、单次 grant 签发与消费、preview/system_open 解析、编辑内容读写、
owner 清理。

错误体沿用内核既有风格（chat_router 同口径）：已登记错误码带
``detail={code,message}``；状态映射：冲突类 409（LIMIT/REPLAY/TARGET_MISMATCH/
EDIT_CONFLICT/SPACE_DELETE_BLOCKED），校验类 422（STALE/DENIED/NETWORK_DENIED/
PREVIEW_UNSUPPORTED）。

app.py 贴线（GUARDRAIL-16）：装配辅助（roots 解析、服务构造）内聚本 builder，
主装配只保留 import＋include_router 两行。
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import asdict
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ValidationError

from uwork_kernel.attachment import content
from uwork_kernel.attachment.service import (
    AttachmentService,
    AttachmentServiceError,
    PathPolicy,
)
from uwork_kernel.attachment.store import AttachmentStoreError
from uwork_kernel.platform.errors import error_to_http
from uwork_kernel.space import files
from uwork_kernel.space.crud import (
    SPACE_EXECUTION_ROOT_UNAVAILABLE,
    STATUS_BY_CODE,
    SpaceError,
)

# 冲突类错误码 → 409；其余已登记附件错误码 → 422（§8.14 错误语义）。
_CONFLICT_CODES = frozenset(
    {
        "ATTACHMENT_LIMIT",
        "ATTACHMENT_GRANT_REPLAY",
        "ATTACHMENT_GRANT_TARGET_MISMATCH",
        "ATTACHMENT_EDIT_CONFLICT",
        "SPACE_DELETE_BLOCKED",
    }
)


class RegisterRequest(BaseModel):
    owner_type: Literal["draft", "session"]
    owner_id: str
    path: str
    device_id: str


class SpaceFileRequest(BaseModel):
    """空间文件登记请求：rel_path 由内核解回绑定空间根内真实路径（绝对路径不入载荷）。"""

    owner_type: Literal["draft", "session"]
    owner_id: str
    space_id: str
    rel_path: str


class IssueGrantRequest(BaseModel):
    operation: Literal["preview", "system_open", "preview_network", "edit"]
    nonce: str
    preview_session_id: str | None = None
    parent_grant_id: str | None = None
    target_url: str | None = None


class ConsumeGrantRequest(BaseModel):
    grant_id: str
    nonce: str
    target_url: str | None = None


class PreviewResolveRequest(BaseModel):
    preview_session_id: str


class WriteContentRequest(BaseModel):
    grant_id: str
    nonce: str
    content: str
    base_identity: str


def build_attachment_router(
    *,
    account_id: str,
    db_path: Path,
    spaces: Any = None,
    official: Any = None,
    execution_root: Path | None = None,
    folder_paths: Sequence[str] = (),
) -> APIRouter:
    """账号运行时附件路由（服务按请求 owner 构造，策略单源=PathPolicy）。

    session owner 先取官方工作区实例（§8.3），再按实例解析执行根/附加文件夹；
    上传即同意：登记/读取不因无执行根而询问，执行根仅收窄 preview/system_open
    （根外拒绝）。官方会话视图不可用时按无执行根处理，不阻断登记。
    """

    async def _service(owner_type: str, owner_id: str) -> AttachmentService:
        root = execution_root
        folders: list[str] = list(folder_paths)
        if owner_type == "session" and spaces is not None and official is not None:
            try:
                workspace_id = await official.workspace_id_of(owner_id)
            except Exception:
                workspace_id = None
            if workspace_id:
                inputs = spaces.policy_inputs(workspace_id)
                if inputs is not None:
                    root, folders = inputs[0], [str(p) for p in inputs[1]]
        return AttachmentService(
            db_path=db_path,
            account_id=account_id,
            execution_root=root,
            folder_paths=folders,
            policy=PathPolicy(execution_root=root, folder_paths=folders),
        )

    async def _service_for_attachment(attachment_id: str) -> AttachmentService:
        """按附件归属 owner 解析执行根（validate/grant/resolve 需 owner 策略面）。"""
        plain = AttachmentService(db_path=db_path, account_id=account_id)
        owner = plain.owner_of(attachment_id)
        return await _service(owner[0], owner[1]) if owner is not None else plain

    router = APIRouter()

    @router.post("/v1/chat/attachments")
    async def post_attachment(request: Request) -> dict[str, Any]:
        command = await _parse(request, RegisterRequest)
        service = await _service(command.owner_type, command.owner_id)
        try:
            outcome = await service.register(
                (command.owner_type, command.owner_id), command.path, command.device_id
            )
        except (AttachmentServiceError, AttachmentStoreError) as exc:
            raise _http(exc) from exc
        return {
            "attachment": (
                asdict(outcome.attachment) if outcome.attachment is not None else None
            ),
            "directory_detected": outcome.directory_detected,
            "real_path": outcome.real_path,
            "deduplicated": outcome.deduplicated,
        }

    @router.delete("/v1/chat/attachments/{attachment_id}", status_code=204)
    async def delete_attachment(attachment_id: str) -> Response:
        try:
            service = await _service_for_attachment(attachment_id)
            await service.remove(attachment_id)
        except (AttachmentServiceError, AttachmentStoreError) as exc:
            raise _http(exc) from exc
        return Response(status_code=204)

    @router.post("/v1/chat/attachments/space-file")
    async def post_space_file(request: Request) -> dict[str, Any]:
        """空间文件登记：内核解根后复用既有登记编排（上传即同意同口径）。"""
        command = await _parse(request, SpaceFileRequest)
        if spaces is None:
            raise HTTPException(
                409,
                detail={
                    "code": SPACE_EXECUTION_ROOT_UNAVAILABLE,
                    "message": "空间域未装配，无法登记空间文件",
                },
            )
        try:
            real_path = files.resolve_space_file(
                spaces, command.space_id, command.rel_path
            )
        except SpaceError as exc:
            raise error_to_http(
                exc, STATUS_BY_CODE | files.SPACE_FILES_STATUS_BY_CODE
            ) from exc
        except LookupError as exc:
            raise HTTPException(404, detail={"message": str(exc)}) from exc
        device_id = files.current_device_id(account_id)
        if device_id is None:
            raise HTTPException(
                409,
                detail={
                    "code": SPACE_EXECUTION_ROOT_UNAVAILABLE,
                    "message": "设备身份未登记（先完成设备登记再登记空间文件）",
                },
            )
        try:
            service = await _service(command.owner_type, command.owner_id)
            # 工作区文件预览属本地引用而非用户上传：以 tool 来源登记，
            # 避免混入本会话附件清单与活跃上限
            outcome = await service.register(
                (command.owner_type, command.owner_id),
                str(real_path),
                device_id,
                registration_origin="tool",
            )
        except (AttachmentServiceError, AttachmentStoreError) as exc:
            raise _http(exc) from exc
        return {
            "attachment": (
                asdict(outcome.attachment) if outcome.attachment is not None else None
            ),
            "directory_detected": outcome.directory_detected,
            "deduplicated": outcome.deduplicated,
        }

    @router.get("/v1/chat/owners/{owner_type}/{owner_id}/attachments")
    async def get_owner_attachments(owner_type: str, owner_id: str) -> dict[str, Any]:
        service = await _service(owner_type, owner_id)
        owner = (owner_type, owner_id)
        return {
            "attachments": [asdict(record) for record in service.list_owner(owner)],
            "active_count": service.count_active(owner),
        }

    @router.post("/v1/chat/attachments/{attachment_id}/validate")
    async def post_validate(attachment_id: str) -> dict[str, Any]:
        try:
            service = await _service_for_attachment(attachment_id)
            record = await service.validate(attachment_id)
        except (AttachmentServiceError, AttachmentStoreError) as exc:
            raise _http(exc) from exc
        return asdict(record)

    @router.post("/v1/chat/attachments/{attachment_id}/grants")
    async def post_grants(attachment_id: str, request: Request) -> dict[str, Any]:
        command = await _parse(request, IssueGrantRequest)
        try:
            service = await _service_for_attachment(attachment_id)
            result = await service.issue_grant(
                attachment_id,
                command.operation,
                command.nonce,
                preview_session_id=command.preview_session_id,
                parent_grant_id=command.parent_grant_id,
                target_url=command.target_url,
            )
        except (AttachmentServiceError, AttachmentStoreError) as exc:
            raise _http(exc) from exc
        if not result.grant_id:
            raise HTTPException(
                _status_of(result.error_code or ""),
                detail={"code": result.error_code, "message": "授权签发被拒绝"},
            )
        return {
            "grant_id": result.grant_id,
            "operation": result.operation,
            "expires_at": result.expires_at,
            "policy_version": result.policy_version,
        }

    @router.post("/v1/chat/attachments/{attachment_id}/grants/consume")
    async def post_consume_grant(attachment_id: str, request: Request) -> dict[str, Any]:
        command = await _parse(request, ConsumeGrantRequest)
        try:
            service = await _service_for_attachment(attachment_id)
            result = await service.consume_grant(
                command.grant_id, command.nonce, target_url=command.target_url
            )
        except (AttachmentServiceError, AttachmentStoreError) as exc:
            raise _http(exc) from exc
        if not result.ok:
            raise HTTPException(
                _status_of(result.code or ""),
                detail={"code": result.code, "message": "授权消费失败"},
            )
        return asdict(result)

    @router.post("/v1/chat/attachments/{attachment_id}/preview/resolve")
    async def post_preview_resolve(attachment_id: str, request: Request) -> dict[str, Any]:
        command = await _parse(request, PreviewResolveRequest)
        try:
            service = await _service_for_attachment(attachment_id)
            return await service.preview_resolve(
                attachment_id, command.preview_session_id
            )
        except (AttachmentServiceError, AttachmentStoreError) as exc:
            raise _http(exc) from exc

    @router.post("/v1/chat/attachments/{attachment_id}/system-open/resolve")
    async def post_system_open_resolve(attachment_id: str) -> dict[str, Any]:
        try:
            service = await _service_for_attachment(attachment_id)
            return await service.system_open_resolve(attachment_id)
        except (AttachmentServiceError, AttachmentStoreError) as exc:
            raise _http(exc) from exc

    @router.get("/v1/chat/attachments/{attachment_id}/content")
    async def get_attachment_content(
        attachment_id: str, grant_id: str, nonce: str
    ) -> dict[str, Any]:
        try:
            service = await _service_for_attachment(attachment_id)
            return await content.read_content(
                service,
                attachment_id,
                grant_id,
                nonce=nonce,
            )
        except (AttachmentServiceError, AttachmentStoreError) as exc:
            raise _http(exc) from exc

    @router.put("/v1/chat/attachments/{attachment_id}/content")
    async def put_attachment_content(attachment_id: str, request: Request) -> dict[str, Any]:
        command = await _parse(request, WriteContentRequest)
        try:
            service = await _service_for_attachment(attachment_id)
            return await content.write_content(
                service,
                attachment_id,
                command.grant_id,
                command.content,
                base_identity=command.base_identity,
                nonce=command.nonce,
            )
        except (AttachmentServiceError, AttachmentStoreError) as exc:
            raise _http(exc) from exc

    @router.delete("/v1/chat/owners/{owner_type}/{owner_id}/attachments", status_code=204)
    async def delete_owner_attachments(owner_type: str, owner_id: str) -> Response:
        try:
            service = await _service(owner_type, owner_id)
            await service.cleanup_owner((owner_type, owner_id))
        except (AttachmentServiceError, AttachmentStoreError) as exc:
            raise _http(exc) from exc
        return Response(status_code=204)

    return router


async def _parse[ModelT: BaseModel](request: Request, model: type[ModelT]) -> ModelT:
    try:
        payload: Any = await request.json()
    except ValueError:
        payload = None
    try:
        return model.model_validate(payload)
    except ValidationError as exc:
        raise HTTPException(
            422,
            detail={"message": f"{model.__name__} 载荷校验失败（{exc.error_count()} 处）"},
        ) from exc


def _status_of(code: str) -> int:
    return 409 if code in _CONFLICT_CODES else 422


def _http(exc: AttachmentServiceError | AttachmentStoreError) -> HTTPException:
    return HTTPException(
        _status_of(exc.code),
        detail={"code": exc.code, "message": exc.message},
    )
