"""自定义模型（BYOK）本地登记：表 business_custom_model 不含密钥；密钥只在内存。"""

from __future__ import annotations

import secrets
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field

from uwork_kernel.db import connect_db, tx_db
from uwork_kernel.model_display import display_name_of

BYOK_MODEL_PREFIX = "custom:"
CUSTOM_MODEL_NOT_FOUND = "CUSTOM_MODEL_NOT_FOUND"
CUSTOM_MODEL_SECRET_MISSING = "CUSTOM_MODEL_SECRET_MISSING"
CUSTOM_MODEL_CREDENTIAL_REUSED = "CUSTOM_MODEL_CREDENTIAL_REUSED"
CUSTOM_MODEL_AUTO_NAME_TOO_LONG = "CUSTOM_MODEL_AUTO_NAME_TOO_LONG"
_COLUMNS = (
    "id",
    "label",
    "provider",
    "protocol",
    "base_url",
    "upstream_model",
    "context_size",
    "supports_thinking",
    "enabled",
    "credential_id",
)
BYOK_OPENAI_CREDENTIAL_TYPE = "uwork_byok_credential"
BYOK_ANTHROPIC_CREDENTIAL_TYPE = "uwork_byok_anthropic_credential"


def credential_type_of(protocol: str) -> str:
    if protocol == "anthropic":
        return BYOK_ANTHROPIC_CREDENTIAL_TYPE
    return BYOK_OPENAI_CREDENTIAL_TYPE


@dataclass(frozen=True)
class CustomModelRow:
    id: str
    label: str
    provider: str
    protocol: str
    base_url: str
    upstream_model: str
    context_size: int
    supports_thinking: bool
    enabled: bool
    credential_id: str


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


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
        "enabled": row.enabled,
        "credential_id": row.credential_id,
        "credential_type": credential_type_of(row.protocol),
    }


class CustomModelStore:
    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path

    @staticmethod
    def _row(record: tuple[Any, ...]) -> CustomModelRow:
        return CustomModelRow(
            id=record[0],
            label=record[1],
            provider=record[2],
            protocol=record[3],
            base_url=record[4],
            upstream_model=record[5],
            context_size=int(record[6]),
            supports_thinking=bool(record[7]),
            enabled=bool(record[8]),
            credential_id=record[9],
        )

    def list(self, *, enabled_only: bool = False) -> list[CustomModelRow]:
        clause = " WHERE enabled = 1" if enabled_only else ""
        with connect_db(self._db_path) as conn:
            rows = conn.execute(
                f"SELECT {', '.join(_COLUMNS)} FROM business_custom_model{clause}"
                " ORDER BY created_at, id",
            ).fetchall()
        return [self._row(row) for row in rows]

    def get(self, model_id: str) -> CustomModelRow | None:
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                f"SELECT {', '.join(_COLUMNS)} FROM business_custom_model WHERE id = ?",
                (model_id,),
            ).fetchone()
        return None if row is None else self._row(row)

    def by_credential_id(self, credential_id: str) -> CustomModelRow | None:
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                f"SELECT {', '.join(_COLUMNS)} FROM business_custom_model WHERE credential_id = ?",
                (credential_id,),
            ).fetchone()
        return None if row is None else self._row(row)

    def create(
        self,
        *,
        label: str,
        provider: str,
        protocol: str,
        base_url: str,
        upstream_model: str,
        context_size: int,
        supports_thinking: bool,
        credential_id: str,
    ) -> CustomModelRow:
        model_id = secrets.token_hex(6)
        now = _now()
        with tx_db(self._db_path) as conn:
            conn.execute(
                "INSERT INTO business_custom_model (id, label, provider, protocol, base_url,"
                " upstream_model, context_size, supports_thinking, enabled, credential_id,"
                " created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)",
                (
                    model_id,
                    label,
                    provider,
                    protocol,
                    base_url,
                    upstream_model,
                    context_size,
                    int(supports_thinking),
                    credential_id,
                    now,
                    now,
                ),
            )
        found = self.get(model_id)
        assert found is not None
        return found

    def update(
        self,
        model_id: str,
        *,
        label: str | None = None,
        enabled: bool | None = None,
        supports_thinking: bool | None = None,
        context_size: int | None = None,
    ) -> CustomModelRow:
        assignments: list[str] = []
        values: list[Any] = []
        if label is not None:
            assignments.append("label = ?")
            values.append(label)
        if enabled is not None:
            assignments.append("enabled = ?")
            values.append(int(enabled))
        if supports_thinking is not None:
            assignments.append("supports_thinking = ?")
            values.append(int(supports_thinking))
        if context_size is not None:
            assignments.append("context_size = ?")
            values.append(context_size)
        if assignments:
            assignments.append("updated_at = ?")
            values.append(_now())
            values.append(model_id)
            with tx_db(self._db_path) as conn:
                conn.execute(
                    f"UPDATE business_custom_model SET {', '.join(assignments)} WHERE id = ?",
                    values,
                )
        found = self.get(model_id)
        assert found is not None
        return found

    def delete(self, model_id: str) -> None:
        with tx_db(self._db_path) as conn:
            conn.execute("DELETE FROM business_custom_model WHERE id = ?", (model_id,))


class CustomModelSecretStore:
    def __init__(self) -> None:
        self._secrets: dict[str, str] = {}

    def put(self, model_id: str, api_key: str) -> None:
        self._secrets[model_id] = api_key

    def get(self, model_id: str) -> str | None:
        return self._secrets.get(model_id)

    def remove(self, model_id: str) -> None:
        self._secrets.pop(model_id, None)

    def ids(self) -> list[str]:
        return sorted(self._secrets)


class CustomModelCreate(BaseModel):
    label: str = Field(default="", max_length=60)
    provider: str = Field(min_length=1, max_length=64)
    protocol: str = Field(pattern="^(openai|anthropic)$")
    base_url: str = Field(min_length=8, max_length=512)
    upstream_model: str = Field(min_length=1, max_length=200)
    context_size: int = Field(default=128000, ge=1024, le=10_000_000)
    supports_thinking: bool = False
    credential_id: str = Field(min_length=1, max_length=64)


class CustomModelPatch(BaseModel):
    label: str | None = Field(default=None, max_length=60)
    enabled: bool | None = None
    supports_thinking: bool | None = None
    context_size: int | None = Field(default=None, ge=1024, le=10_000_000)


class SecretPayload(BaseModel):
    api_key: str = Field(min_length=1, max_length=512)


def _resolve_label(label: str, upstream_model: str) -> str:
    resolved = label.strip() or display_name_of(upstream_model)
    if len(resolved) > 60:
        raise HTTPException(
            status_code=422,
            detail={
                "code": CUSTOM_MODEL_AUTO_NAME_TOO_LONG,
                "message": "自动生成的显示名称超过 60 个字符，请手动填写显示名称",
            },
        )
    return resolved


def build_custom_models_router(
    store: CustomModelStore, secrets: CustomModelSecretStore
) -> APIRouter:
    router = APIRouter()

    @router.get("/v1/custom-models")
    async def list_custom_models() -> dict[str, Any]:
        return {"custom_models": [_view(row) for row in store.list()]}

    @router.post("/v1/custom-models", status_code=201)
    async def create_custom_model(payload: CustomModelCreate) -> dict[str, Any]:
        if store.by_credential_id(payload.credential_id) is not None:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": CUSTOM_MODEL_CREDENTIAL_REUSED,
                    "message": "凭证实例已被其他自定义模型占用",
                },
            )
        label = _resolve_label(payload.label, payload.upstream_model)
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
            )
        )

    @router.patch("/v1/custom-models/{model_id}")
    async def update_custom_model(model_id: str, payload: CustomModelPatch) -> dict[str, Any]:
        row = store.get(model_id)
        if row is None:
            raise _not_found()
        label = None
        if payload.label is not None:
            label = _resolve_label(payload.label, row.upstream_model)
        return _view(
            store.update(
                model_id,
                label=label,
                enabled=payload.enabled,
                supports_thinking=payload.supports_thinking,
                context_size=payload.context_size,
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
