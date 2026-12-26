"""自定义模型（BYOK）本地端点面：``/v1/custom-models`` 与密钥写入。"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field

from uwork_kernel.model.custom_store import (
    BYOK_MODEL_PREFIX,
    CUSTOM_MODEL_AUTO_NAME_TOO_LONG,
    CUSTOM_MODEL_CREDENTIAL_REUSED,
    CUSTOM_MODEL_NOT_FOUND,
    CUSTOM_MODEL_PURPOSE_INVALID,
    DEFAULT_CUSTOM_MODEL_PURPOSE,
    CustomModelDimensionsInvalid,
    CustomModelLabelTooLong,
    CustomModelRow,
    CustomModelSecretStore,
    CustomModelStore,
    credential_type_of,
    purpose_protocol_valid,
    resolve_label,
    validate_dimensions,
)


class CustomModelCreate(BaseModel):
    label: str = Field(default="", max_length=60)
    provider: str = Field(min_length=1, max_length=64)
    protocol: str = Field(pattern="^(openai|anthropic|systemone)$")
    base_url: str = Field(min_length=8, max_length=512)
    upstream_model: str = Field(min_length=1, max_length=200)
    context_size: int = Field(default=128000, ge=1024, le=10_000_000)
    supports_thinking: bool = False
    credential_id: str = Field(min_length=1, max_length=64)
    purpose: str = DEFAULT_CUSTOM_MODEL_PURPOSE
    dimensions: int | None = None


class CustomModelPatch(BaseModel):
    label: str | None = Field(default=None, max_length=60)
    enabled: bool | None = None
    supports_thinking: bool | None = None
    context_size: int | None = Field(default=None, ge=1024, le=10_000_000)
    purpose: str | None = None
    dimensions: int | None = None


class SecretPayload(BaseModel):
    api_key: str = Field(min_length=1, max_length=512)


def _not_found() -> HTTPException:
    return HTTPException(
        status_code=404,
        detail={"code": CUSTOM_MODEL_NOT_FOUND, "message": "自定义模型不存在或已删除"},
    )


def _view(row: CustomModelRow) -> dict[str, Any]:
    return {
        "model_id": BYOK_MODEL_PREFIX + row.id,
        "id": row.id,
        "label": row.label,
        "provider": row.provider,
        "protocol": row.protocol,
        "base_url": row.base_url,
        "upstream_model": row.upstream_model,
        "context_size": row.context_size,
        "supports_thinking": row.supports_thinking,
        "purpose": row.purpose,
        "dimensions": row.dimensions,
        "enabled": row.enabled,
        "credential_id": row.credential_id,
        "credential_type": credential_type_of(row.protocol),
    }


def _require_valid_purpose(purpose: str, protocol: str) -> None:
    if not purpose_protocol_valid(purpose, protocol):
        raise HTTPException(
            status_code=422,
            detail={
                "code": CUSTOM_MODEL_PURPOSE_INVALID,
                "message": "模型用途非法或与所选协议不匹配",
            },
        )


def _require_valid_dimensions(purpose: str, dimensions: int | None) -> None:
    try:
        validate_dimensions(purpose, dimensions)
    except CustomModelDimensionsInvalid as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": CUSTOM_MODEL_PURPOSE_INVALID, "message": str(exc)},
        ) from exc


def _required_label(label: str, upstream_model: str) -> str:
    try:
        return resolve_label(label, upstream_model)
    except CustomModelLabelTooLong as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": CUSTOM_MODEL_AUTO_NAME_TOO_LONG, "message": str(exc)},
        ) from exc


def _optional_label(label: str | None, upstream_model: str) -> str | None:
    return None if label is None else _required_label(label, upstream_model)


def build_custom_models_router(
    store: CustomModelStore, secrets: CustomModelSecretStore
) -> APIRouter:
    router = APIRouter()

    @router.get("/v1/custom-models")
    async def list_custom_models() -> dict[str, Any]:
        return {"custom_models": [_view(row) for row in store.list()]}

    @router.post("/v1/custom-models", status_code=201)
    async def create_custom_model(payload: CustomModelCreate) -> dict[str, Any]:
        _require_valid_purpose(payload.purpose, payload.protocol)
        _require_valid_dimensions(payload.purpose, payload.dimensions)
        if store.by_credential_id(payload.credential_id) is not None:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": CUSTOM_MODEL_CREDENTIAL_REUSED,
                    "message": "凭证实例已被其他自定义模型占用",
                },
            )
        label = _required_label(payload.label, payload.upstream_model)
        return _view(
            store.create(
                label=label,
                provider=payload.provider,
                protocol=payload.protocol,
                base_url=payload.base_url,
                upstream_model=payload.upstream_model,
                context_size=payload.context_size,
                supports_thinking=payload.supports_thinking,
                credential_id=payload.credential_id,
                purpose=payload.purpose,
                dimensions=payload.dimensions,
            )
        )

    @router.patch("/v1/custom-models/{model_id}")
    async def update_custom_model(model_id: str, payload: CustomModelPatch) -> dict[str, Any]:
        row = store.get(model_id)
        if row is None:
            raise _not_found()
        if payload.purpose is not None:
            _require_valid_purpose(payload.purpose, row.protocol)
        effective_purpose = payload.purpose if payload.purpose is not None else row.purpose
        effective_dimensions = (
            payload.dimensions if "dimensions" in payload.model_fields_set else row.dimensions
        )
        _require_valid_dimensions(effective_purpose, effective_dimensions)
        return _view(
            store.update(
                model_id,
                label=_optional_label(payload.label, row.upstream_model),
                enabled=payload.enabled,
                supports_thinking=payload.supports_thinking,
                context_size=payload.context_size,
                purpose=payload.purpose,
                dimensions=effective_dimensions,
            )
        )

    @router.delete("/v1/custom-models/{model_id}", status_code=204)
    async def delete_custom_model(model_id: str) -> Response:
        if store.get(model_id) is None:
            raise _not_found()
        store.delete(model_id)
        secrets.remove(model_id)
        return Response(status_code=204)

    @router.put("/v1/custom-models/{model_id}/secret", status_code=204)
    async def put_secret(model_id: str, payload: SecretPayload) -> Response:
        if store.get(model_id) is None:
            raise _not_found()
        secrets.put(model_id, payload.api_key)
        return Response(status_code=204)

    return router
