"""平台模型描述解析与可用性判据（用途/计价形态/维度规格；unknown 一律 fail-closed）。"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

# 平台模型不可用/维度缺失原因分类（§8.19.1，唯一登记）
REASON_MODEL_UNAVAILABLE = "model_unavailable"
REASON_DIMENSION_MISSING = "dimension_missing"


class PlatformModelError(RuntimeError):
    """平台模型在目录中不可用或维度缺失（reason 为降级原因分类）。"""

    def __init__(self, reason: str, message: str) -> None:
        super().__init__(message)
        self.reason = reason


def parse_purpose(raw: Any) -> str:
    """模型用途：仅接受登记枚举，缺失/非法按 unknown fail-closed。"""
    if isinstance(raw, str) and raw in {"chat", "embedding", "rerank", "decision", "unknown"}:
        return raw
    return "unknown"


def parse_billing_profile(raw: Any) -> str:
    """计价形态：仅接受登记枚举，缺失/非法按 unknown fail-closed。"""
    if isinstance(raw, str) and raw in {
        "chat_token",
        "embedding_input",
        "rerank_input",
        "decision_input",
        "unknown",
    }:
        return raw
    return "unknown"


def parse_positive_ints(raw: Any) -> tuple[int, ...]:
    """维度允许值：仅接受非空正整数去重升序；非法按空规格处理。"""
    if not isinstance(raw, list) or not raw:
        return ()
    values: set[int] = set()
    for item in raw:
        if isinstance(item, bool) or not isinstance(item, int) or item <= 0:
            return ()
        values.add(item)
    return tuple(sorted(values))


@dataclass(frozen=True)
class PlatformCatalogEntry:
    """云端目录单行投影：描述字段（用途/计价形态/维度规格）与可用性。"""

    model_id: str
    is_available: bool
    embedding_dimensions: int | None
    model_purpose: str = "unknown"
    billing_profile: str = "unknown"
    embedding_dimension_options: tuple[int, ...] = ()
    embedding_dimension_default: int | None = None


def parse_embedding_dimensions(raw: Any) -> int | None:
    """目录下发的向量维度（effective dimension）：仅接受正整数，其余按缺失处理。"""
    if isinstance(raw, bool) or not isinstance(raw, int) or raw <= 0:
        return None
    return raw


def platform_context_window(rows: list[dict[str, Any]] | None, model_id: str) -> int | None:
    """目录下发的模型上下文窗口：仅接受正整数，缺失/非法返回 None。"""
    for row in rows or []:
        if isinstance(row, dict) and row.get("model_id") == model_id:
            return parse_embedding_dimensions(row.get("context_window"))
    return None


def platform_catalog_entry(
    rows: list[dict[str, Any]] | None, model_id: str
) -> PlatformCatalogEntry | None:
    for row in rows or []:
        if isinstance(row, dict) and row.get("model_id") == model_id:
            return PlatformCatalogEntry(
                model_id=model_id,
                is_available=bool(row.get("is_available", True)),
                embedding_dimensions=parse_embedding_dimensions(
                    row.get("embedding_dimensions")
                ),
                model_purpose=parse_purpose(row.get("model_purpose")),
                billing_profile=parse_billing_profile(row.get("billing_profile")),
                embedding_dimension_options=parse_positive_ints(
                    row.get("embedding_dimension_options")
                ),
                embedding_dimension_default=parse_embedding_dimensions(
                    row.get("embedding_dimension_default")
                ),
            )
    return None


def require_embedding_dimensions(
    rows: list[dict[str, Any]] | None, model_id: str
) -> int:
    """平台向量模型：purpose=embedding、形态=embedding_input 且有效维度属于允许值。"""
    entry = platform_catalog_entry(rows, model_id)
    if entry is None:
        raise PlatformModelError(
            REASON_MODEL_UNAVAILABLE, f"向量模型不在平台目录：{model_id}"
        )
    if entry.model_purpose != "embedding" or entry.billing_profile != "embedding_input":
        raise PlatformModelError(
            REASON_MODEL_UNAVAILABLE, f"模型用途或计价形态不是向量模型：{model_id}"
        )
    if entry.embedding_dimensions is None:
        raise PlatformModelError(
            REASON_DIMENSION_MISSING, f"向量模型缺少维度信息：{model_id}"
        )
    if (
        not entry.embedding_dimension_options
        or entry.embedding_dimensions not in entry.embedding_dimension_options
    ):
        raise PlatformModelError(
            REASON_DIMENSION_MISSING,
            f"向量模型有效维度不在允许值规格内：{model_id}",
        )
    if not entry.is_available:
        raise PlatformModelError(
            REASON_MODEL_UNAVAILABLE, f"向量模型不可用：{model_id}"
        )
    return entry.embedding_dimensions


def require_rerank_model(
    rows: list[dict[str, Any]] | None, model_id: str
) -> PlatformCatalogEntry:
    """平台默认重排模型：purpose=rerank、形态=rerank_input 且可用。"""
    entry = platform_catalog_entry(rows, model_id)
    if entry is None:
        raise PlatformModelError(
            REASON_MODEL_UNAVAILABLE, f"重排模型不在平台目录：{model_id}"
        )
    if entry.model_purpose != "rerank" or entry.billing_profile != "rerank_input":
        raise PlatformModelError(
            REASON_MODEL_UNAVAILABLE, f"模型用途或计价形态不是重排模型：{model_id}"
        )
    if not entry.is_available:
        raise PlatformModelError(
            REASON_MODEL_UNAVAILABLE, f"重排模型不可用：{model_id}"
        )
    return entry


def require_decision_model(
    rows: list[dict[str, Any]] | None, model_id: str
) -> PlatformCatalogEntry:
    """平台默认决策模型：purpose=decision、形态=decision_input 且可用。"""
    entry = platform_catalog_entry(rows, model_id)
    if entry is None:
        raise PlatformModelError(
            REASON_MODEL_UNAVAILABLE, f"决策模型不在平台目录：{model_id}"
        )
    if entry.model_purpose != "decision" or entry.billing_profile != "decision_input":
        raise PlatformModelError(
            REASON_MODEL_UNAVAILABLE, f"模型用途或计价形态不是决策模型：{model_id}"
        )
    if not entry.is_available:
        raise PlatformModelError(
            REASON_MODEL_UNAVAILABLE, f"决策模型不可用：{model_id}"
        )
    return entry
