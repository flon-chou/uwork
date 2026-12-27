"""知识库用户可见投影（US-CLI-205；§8.12／§8.13；ADR-037）。

只输出用户可感知字段：库名、简介、文档名、大小、时间、文档三态与库三态；
模型、维度、集合名、块数、六态阶段不出端点。失败原文只进 ``error_detail``，
同时归类为六类原因供界面给出下一步。
"""

from __future__ import annotations

import time
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any

KB_STATES = ("idle", "processing", "attention")
DOC_STATES = ("processing", "ready", "failed")
ERROR_CODES = ("unreadable", "scanned", "timeout", "quota", "service", "unknown")

_IN_FLIGHT = ("pending", "parsing", "chunking", "indexing")

# 顺序即优先级：额度与超时先于服务类；扫描件先于读取失败类。
# 官方错误形如 "<异常类名>: <首行>"，这里只归类，不改写官方原文。
_ERROR_RULES: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "quota",
        (
            "quota",
            "insufficient",
            "balance",
            "credit",
            "billing",
            "余额",
            "额度",
            "积分",
            "欠费",
        ),
    ),
    ("timeout", ("timeout", "timed out", "deadline", "超时")),
    (
        "scanned",
        ("scanned", "scan", "ocr", "no text", "no extractable", "empty text", "无文字", "扫描"),
    ),
    (
        "service",
        (
            "service unavailable",
            "unavailable",
            "model",
            "embedding",
            "gateway",
            "connection",
            "connect",
            "api error",
            "unauthorized",
            "鉴权",
            "http 5",
            "服务",
            "模型",
            "网关",
        ),
    ),
    (
        "unreadable",
        (
            "parse",
            "decode",
            "corrupt",
            "invalid",
            "malformed",
            "unsupported",
            "encrypted",
            "unreadable",
            "format",
            "解析",
            "损坏",
            "无法读取",
            "读取失败",
            "格式",
        ),
    ),
)


def classify_error(error: str | None) -> str:
    """官方失败原文 → 六类用户可见原因（无法归类落 unknown）。"""
    text = (error or "").lower()
    for code, needles in _ERROR_RULES:
        if any(needle in text for needle in needles):
            return code
    return "unknown"


def doc_state_of(status: Any) -> str:
    """官方六态 → 文档处理三态；非终态与未知值都按处理中（不误报失败）。"""
    value = str(status or "")
    if value == "ready":
        return "ready"
    if value == "error":
        return "failed"
    return "processing"


def kb_state_of(counts: Any) -> str:
    """官方文档状态计数 → 库三态；有失败即 attention，其次在途。"""
    if not isinstance(counts, Mapping):
        return "idle"
    if int(counts.get("error") or 0) > 0:
        return "attention"
    if any(int(counts.get(state) or 0) > 0 for state in _IN_FLIGHT):
        return "processing"
    return "idle"


def timestamp_of(value: Any) -> float:
    """官方时间值归一为秒级时间戳（排序用；无法解析回落 0）。"""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    if isinstance(value, str) and value:
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
        except ValueError:
            return 0.0
    if isinstance(value, datetime):
        stamp = value if value.tzinfo else value.replace(tzinfo=UTC)
        return stamp.timestamp()
    return 0.0


def iso_time(value: Any) -> str:
    """时间输出为 ISO 8601 字符串（官方 JSON 原值保留，浮点补 UTC）。"""
    if isinstance(value, datetime):
        stamp = value if value.tzinfo else value.replace(tzinfo=UTC)
        return stamp.isoformat().replace("+00:00", "Z")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return (
            datetime.fromtimestamp(float(value), tz=UTC)
            .isoformat()
            .replace("+00:00", "Z")
        )
    if isinstance(value, str):
        return value
    return ""


def project_kb(view: Mapping[str, Any]) -> dict[str, Any]:
    """官方库视图 → 用户可见库投影（不含模型、维度、来源、集合名）。"""
    return {
        "kb_id": str(view.get("id", "")),
        "name": str(view.get("name", "")),
        "description": str(view.get("description") or ""),
        "doc_count": int(view.get("document_count") or 0),
        "created_at": iso_time(view.get("created_at")),
        "updated_at": iso_time(view.get("updated_at")),
        "state": kb_state_of(view.get("status_counts")),
    }


def project_created_kb(
    *, kb_id: str, name: str, description: str, created_at: Any
) -> dict[str, Any]:
    """新建库响应投影：与清单同字段集，初始无文档且空闲。"""
    stamp = iso_time(created_at)
    return {
        "kb_id": kb_id,
        "name": name,
        "description": description,
        "doc_count": 0,
        "created_at": stamp,
        "updated_at": stamp,
        "state": "idle",
    }


def project_document(
    row: Mapping[str, Any], *, summary: str = ""
) -> dict[str, Any]:
    """官方文档视图 → 用户可见文档投影（不含块数与六态阶段）。"""
    state = doc_state_of(row.get("status"))
    raw_error = row.get("error")
    detail = raw_error if isinstance(raw_error, str) and raw_error else None
    content_type = row.get("content_type")
    return {
        "doc_id": str(row.get("id", "")),
        "filename": str(row.get("filename", "")),
        "size": int(row.get("size") or 0),
        "content_type": str(content_type) if content_type else None,
        "state": state,
        "error_code": classify_error(detail) if state == "failed" else None,
        "error_detail": detail if state == "failed" else None,
        "summary": summary,
        "created_at": iso_time(row.get("created_at")),
        "updated_at": iso_time(row.get("updated_at")),
    }


def project_uploaded_document(
    *,
    doc_id: str,
    filename: str,
    size: int,
    content_type: str | None,
    status: Any = "pending",
    now: float | None = None,
) -> dict[str, Any]:
    """刚上传文档的投影（官方上传响应只有标识/文件名/状态，其余取已知值）。"""
    stamp = iso_time(time.time() if now is None else now)
    return {
        "doc_id": doc_id,
        "filename": filename,
        "size": int(size),
        "content_type": content_type or None,
        "state": doc_state_of(status),
        "error_code": None,
        "error_detail": None,
        "summary": "",
        "created_at": stamp,
        "updated_at": stamp,
    }
