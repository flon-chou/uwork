"""自定义模型（BYOK）本地登记：表 business_custom_model 不含密钥；密钥只在内存。"""

from __future__ import annotations

import secrets
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from uwork_kernel.model.display import display_name_of
from uwork_kernel.platform.db import connect_db, tx_db

BYOK_MODEL_PREFIX = "byok:"
CUSTOM_MODEL_NOT_FOUND = "CUSTOM_MODEL_NOT_FOUND"
CUSTOM_MODEL_SECRET_MISSING = "CUSTOM_MODEL_SECRET_MISSING"
CUSTOM_MODEL_CREDENTIAL_REUSED = "CUSTOM_MODEL_CREDENTIAL_REUSED"
CUSTOM_MODEL_AUTO_NAME_TOO_LONG = "CUSTOM_MODEL_AUTO_NAME_TOO_LONG"
CUSTOM_MODEL_PURPOSE_INVALID = "CUSTOM_MODEL_PURPOSE_INVALID"
CUSTOM_MODEL_PURPOSES = ("chat", "embedding", "decision")
DEFAULT_CUSTOM_MODEL_PURPOSE = "chat"
_COLUMNS = (
    "id",
    "label",
    "provider",
    "protocol",
    "base_url",
    "upstream_model",
    "context_size",
    "supports_thinking",
    "purpose",
    "dimensions",
    "enabled",
    "credential_id",
)
BYOK_OPENAI_CREDENTIAL_TYPE = "uwork_byok_credential"
BYOK_ANTHROPIC_CREDENTIAL_TYPE = "uwork_byok_anthropic_credential"
BYOK_SYSTEMONE_CREDENTIAL_TYPE = "uwork_byok_systemone_credential"


def credential_type_of(protocol: str) -> str:
    if protocol == "systemone":
        return BYOK_SYSTEMONE_CREDENTIAL_TYPE
    if protocol == "anthropic":
        return BYOK_ANTHROPIC_CREDENTIAL_TYPE
    return BYOK_OPENAI_CREDENTIAL_TYPE


def purpose_protocol_valid(purpose: str, protocol: str) -> bool:
    """用途值域与协议匹配：对话两协议均可；向量仅 openai；决策仅 systemone。"""
    if purpose not in CUSTOM_MODEL_PURPOSES:
        return False
    if purpose == "embedding":
        return protocol == "openai"
    if purpose == "decision":
        return protocol == "systemone"
    return protocol in ("openai", "anthropic")


class CustomModelDimensionsInvalid(ValueError):
    """向量维度与用途不匹配（向量用途必填正整数，对话用途须为空）。"""


def validate_dimensions(purpose: str, dimensions: int | None) -> None:
    if purpose == "embedding":
        if (
            dimensions is None
            or isinstance(dimensions, bool)
            or not isinstance(dimensions, int)
            or dimensions <= 0
        ):
            raise CustomModelDimensionsInvalid("向量用途模型必须提供正整数维度")
        return
    if dimensions is not None:
        raise CustomModelDimensionsInvalid("非向量用途模型不得填写向量维度")


class _UnsetType:
    """区分更新未提供维度与显式清空（NULL）。"""


_UNSET = _UnsetType()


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
    purpose: str
    dimensions: int | None
    enabled: bool
    credential_id: str


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


class CustomModelLabelTooLong(ValueError):
    """自动生成的显示名称超限（须由调用方手动填写显示名称）。"""


def resolve_label(label: str, upstream_model: str) -> str:
    """显示名称回落上游模型显示名；自动生成超 60 字符即拒。"""
    resolved = label.strip() or display_name_of(upstream_model)
    if len(resolved) > 60:
        raise CustomModelLabelTooLong("自动生成的显示名称超过 60 个字符，请手动填写显示名称")
    return resolved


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
            purpose=record[8],
            dimensions=None if record[9] is None else int(record[9]),
            enabled=bool(record[10]),
            credential_id=record[11],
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
        purpose: str = DEFAULT_CUSTOM_MODEL_PURPOSE,
        dimensions: int | None = None,
    ) -> CustomModelRow:
        validate_dimensions(purpose, dimensions)
        model_id = secrets.token_hex(6)
        now = _now()
        with tx_db(self._db_path) as conn:
            if purpose == "decision":
                conn.execute(
                    "UPDATE business_custom_model SET enabled = 0, updated_at = ?"
                    " WHERE purpose = 'decision' AND enabled = 1",
                    (now,),
                )
            conn.execute(
                "INSERT INTO business_custom_model (id, label, provider, protocol, base_url,"
                " upstream_model, context_size, supports_thinking, purpose, dimensions, enabled,"
                " credential_id, created_at, updated_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)",
                (
                    model_id,
                    label,
                    provider,
                    protocol,
                    base_url,
                    upstream_model,
                    context_size,
                    int(supports_thinking),
                    purpose,
                    dimensions,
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
        purpose: str | None = None,
        dimensions: int | None | _UnsetType = _UNSET,
    ) -> CustomModelRow:
        current = self.get(model_id)
        assert current is not None
        effective_purpose = purpose if purpose is not None else current.purpose
        effective_enabled = current.enabled if enabled is None else enabled
        effective_dimensions = (
            current.dimensions if isinstance(dimensions, _UnsetType) else dimensions
        )
        validate_dimensions(effective_purpose, effective_dimensions)
        assignments: list[str] = []
        values: list[Any] = []
        if label is not None:
            assignments.append("label = ?")
            values.append(label)
        if purpose is not None:
            assignments.append("purpose = ?")
            values.append(purpose)
        if not isinstance(dimensions, _UnsetType):
            assignments.append("dimensions = ?")
            values.append(dimensions)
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
            now = _now()
            assignments.append("updated_at = ?")
            values.append(now)
            values.append(model_id)
            with tx_db(self._db_path) as conn:
                if effective_purpose == "decision" and effective_enabled:
                    conn.execute(
                        "UPDATE business_custom_model SET enabled = 0, updated_at = ?"
                        " WHERE purpose = 'decision' AND enabled = 1 AND id <> ?",
                        (now, model_id),
                    )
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
