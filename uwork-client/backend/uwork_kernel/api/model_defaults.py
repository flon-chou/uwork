"""``GET /v1/model-defaults``：账号级记忆模型与向量模型只读状态（不提供设置入口）。

只读解析：读取云端账号级默认配置，按本机自定义模型登记与云端目录
``embedding_dimensions`` 判定可用性；不构造模型实例、不改平台与本地档模型
的构造语义。云端不可达、未配置或模型不可用时如实返回 ``null``／
``available=false``＋``reason``，不编造默认值、不回落假模型名。
"""

from __future__ import annotations

import importlib.util
from typing import Any

import httpx
from fastapi import APIRouter

from uwork_kernel.model.catalog import ModelCatalogUnavailable
from uwork_kernel.model.config import AccountMemoryModels, enabled_custom_model_id
from uwork_kernel.model.custom import configured_custom_models
from uwork_kernel.model.custom_store import BYOK_MODEL_PREFIX
from uwork_kernel.model.descriptor import platform_catalog_entry
from uwork_kernel.model.display import display_name_of
from uwork_kernel.platform.runtime_auth import RuntimeAuthState

DEFAULTS_UNREACHABLE_REASON = "账号级模型默认配置不可达"


def _unavailable(
    reason: str,
    *,
    model_id: str | None = None,
    label: str | None = None,
    source: str | None = None,
) -> dict[str, Any]:
    return {
        "model_id": model_id,
        "label": label,
        "source": source,
        "available": False,
        "reason": reason,
    }


def _describe_memory_model(model_id: str | None) -> dict[str, Any]:
    cleaned = (model_id or "").strip()
    if not cleaned:
        return _unavailable("账号级记忆模型未配置")
    if not cleaned.startswith(BYOK_MODEL_PREFIX):
        return {
            "model_id": cleaned,
            "label": display_name_of(cleaned),
            "source": "platform",
            "available": True,
            "reason": None,
        }
    accessor = configured_custom_models()
    if accessor is None:
        return _unavailable("自定义模型登记未就绪", model_id=cleaned, source="custom")
    store, secrets = accessor
    row = store.get(cleaned.removeprefix(BYOK_MODEL_PREFIX))
    label = None if row is None else row.label
    if row is None or not row.enabled or row.purpose != "chat":
        return _unavailable(
            f"自定义记忆模型不可用：{cleaned}",
            model_id=cleaned,
            label=label,
            source="custom",
        )
    if not secrets.get(row.id):
        return _unavailable(
            f"自定义记忆模型密钥尚未就绪：{cleaned}",
            model_id=cleaned,
            label=label,
            source="custom",
        )
    return {
        "model_id": cleaned,
        "label": label,
        "source": "custom",
        "available": True,
        "reason": None,
    }


def _ollama_available() -> bool:
    """本地档嵌入依赖官方 OllamaEmbeddingModel 运行期所需的 ``ollama`` 包。"""
    return importlib.util.find_spec("ollama") is not None


def _describe_custom_embedding(model_id: str) -> dict[str, Any]:
    accessor = configured_custom_models()
    if accessor is None:
        return {
            **_unavailable("自定义模型登记未就绪", model_id=model_id, source="custom"),
            "dimensions": None,
        }
    store, _ = accessor
    row = store.get(model_id.removeprefix(BYOK_MODEL_PREFIX))
    label = None if row is None else row.label
    dimensions = (
        row.dimensions
        if row is not None and row.dimensions is not None and row.dimensions > 0
        else None
    )
    if row is None or not row.enabled or row.purpose != "embedding":
        return {
            **_unavailable(
                f"自定义向量模型不可用：{model_id}",
                model_id=model_id,
                label=label,
                source="custom",
            ),
            "dimensions": dimensions,
        }
    if dimensions is None:
        return {
            **_unavailable(
                f"向量模型缺少维度信息：{model_id}",
                model_id=model_id,
                label=label,
                source="custom",
            ),
            "dimensions": None,
        }
    if not _ollama_available():
        return {
            **_unavailable(
                "本地档向量模型运行依赖缺失：ollama",
                model_id=model_id,
                label=label,
                source="custom",
            ),
            "dimensions": dimensions,
        }
    return {
        "model_id": model_id,
        "label": label,
        "source": "custom",
        "available": True,
        "reason": None,
        "dimensions": dimensions,
    }


async def _read_catalog_cached(
    resolver: AccountMemoryModels, cache: dict[str, Any]
) -> tuple[list[dict[str, Any]] | None, ModelCatalogUnavailable | None]:
    if "loaded" not in cache:
        cache["loaded"] = True
        try:
            cache["rows"] = await resolver.read_models_catalog()
            cache["error"] = None
        except ModelCatalogUnavailable as exc:
            cache["rows"] = None
            cache["error"] = exc
    return cache["rows"], cache["error"]


async def _describe_embedding_model(
    resolver: AccountMemoryModels, model_id: str | None, cache: dict[str, Any]
) -> dict[str, Any]:
    cleaned = (model_id or "").strip()
    if not cleaned:
        return {**_unavailable("账号级向量模型未配置"), "dimensions": None}
    if cleaned.startswith(BYOK_MODEL_PREFIX):
        return _describe_custom_embedding(cleaned)
    label = display_name_of(cleaned)
    rows, catalog_error = await _read_catalog_cached(resolver, cache)
    if catalog_error is not None or rows is None:
        return {
            **_unavailable(
                f"云端模型目录不可达（{catalog_error}）",
                model_id=cleaned,
                label=label,
                source="platform",
            ),
            "dimensions": None,
        }
    entry = platform_catalog_entry(rows, cleaned)
    if entry is None:
        return {
            **_unavailable(
                f"向量模型不在平台目录：{cleaned}",
                model_id=cleaned,
                label=label,
                source="platform",
            ),
            "dimensions": None,
        }
    dimensions = entry.embedding_dimensions
    if entry.model_purpose != "embedding" or entry.billing_profile != "embedding_input":
        reason: str | None = f"模型用途或计价形态不是向量模型：{cleaned}"
    elif dimensions is None:
        reason = f"向量模型缺少维度信息：{cleaned}"
    elif not entry.is_available:
        reason = f"向量模型不可用：{cleaned}"
    else:
        reason = None
    if reason is not None:
        return {
            **_unavailable(
                reason, model_id=cleaned, label=label, source="platform"
            ),
            "dimensions": dimensions,
        }
    return {
        "model_id": cleaned,
        "label": label,
        "source": "platform",
        "available": True,
        "reason": None,
        "dimensions": dimensions,
    }


async def _describe_rerank_model(
    resolver: AccountMemoryModels, model_id: str | None, cache: dict[str, Any]
) -> dict[str, Any]:
    cleaned = (model_id or "").strip()
    if not cleaned:
        return _unavailable("账号级默认重排模型未配置")
    if cleaned.startswith(BYOK_MODEL_PREFIX):
        return _unavailable(
            f"默认重排模型仅支持平台模型：{cleaned}",
            model_id=cleaned,
            source="custom",
        )
    label = display_name_of(cleaned)
    rows, catalog_error = await _read_catalog_cached(resolver, cache)
    if catalog_error is not None or rows is None:
        return _unavailable(
            f"云端模型目录不可达（{catalog_error}）",
            model_id=cleaned,
            label=label,
            source="platform",
        )
    entry = platform_catalog_entry(rows, cleaned)
    if entry is None:
        return _unavailable(
            f"重排模型不在平台目录：{cleaned}",
            model_id=cleaned,
            label=label,
            source="platform",
        )
    if entry.model_purpose != "rerank" or entry.billing_profile != "rerank_input":
        return _unavailable(
            f"模型用途或计价形态不是重排模型：{cleaned}",
            model_id=cleaned,
            label=label,
            source="platform",
        )
    if not entry.is_available:
        return _unavailable(
            f"重排模型不可用：{cleaned}",
            model_id=cleaned,
            label=label,
            source="platform",
        )
    return {
        "model_id": cleaned,
        "label": label,
        "source": "platform",
        "available": True,
        "reason": None,
    }


def _describe_custom_decision(model_id: str) -> dict[str, Any]:
    accessor = configured_custom_models()
    if accessor is None:
        return _unavailable("自定义模型登记未就绪", model_id=model_id, source="custom")
    store, secrets = accessor
    row = store.get(model_id.removeprefix(BYOK_MODEL_PREFIX))
    label = None if row is None else row.label
    if (
        row is None
        or not row.enabled
        or row.purpose != "decision"
        or row.protocol != "systemone"
    ):
        return _unavailable(
            f"自定义决策模型不可用：{model_id}",
            model_id=model_id,
            label=label,
            source="custom",
        )
    if not secrets.get(row.id):
        return _unavailable(
            f"自定义决策模型密钥尚未就绪：{model_id}",
            model_id=model_id,
            label=label,
            source="custom",
        )
    return {
        "model_id": model_id,
        "label": label,
        "source": "custom",
        "available": True,
        "reason": None,
    }


async def _describe_decision_model(
    resolver: AccountMemoryModels, model_id: str | None, cache: dict[str, Any]
) -> dict[str, Any]:
    custom_model_id = enabled_custom_model_id("decision")
    if custom_model_id is not None:
        return _describe_custom_decision(custom_model_id)
    cleaned = (model_id or "").strip()
    if not cleaned:
        return _unavailable("账号级默认决策模型未配置")
    if cleaned.startswith(BYOK_MODEL_PREFIX):
        return _describe_custom_decision(cleaned)
    label = display_name_of(cleaned)
    rows, catalog_error = await _read_catalog_cached(resolver, cache)
    if catalog_error is not None or rows is None:
        return _unavailable(
            f"云端模型目录不可达（{catalog_error}）",
            model_id=cleaned,
            label=label,
            source="platform",
        )
    entry = platform_catalog_entry(rows, cleaned)
    if entry is None:
        return _unavailable(
            f"决策模型不在平台目录：{cleaned}",
            model_id=cleaned,
            label=label,
            source="platform",
        )
    if entry.model_purpose != "decision" or entry.billing_profile != "decision_input":
        return _unavailable(
            f"模型用途或计价形态不是决策模型：{cleaned}",
            model_id=cleaned,
            label=label,
            source="platform",
        )
    if not entry.is_available:
        return _unavailable(
            f"决策模型不可用：{cleaned}",
            model_id=cleaned,
            label=label,
            source="platform",
        )
    return {
        "model_id": cleaned,
        "label": label,
        "source": "platform",
        "available": True,
        "reason": None,
    }


def build_model_defaults_router(
    server_url: str,
    *,
    auth_state: RuntimeAuthState | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> APIRouter:
    router = APIRouter()
    resolver = AccountMemoryModels(server_url, transport=transport, auth_state=auth_state)

    @router.get("/v1/model-defaults")
    async def read_model_defaults() -> dict[str, Any]:
        try:
            defaults = await resolver.read_defaults()
        except Exception:
            # 云端不可达、未登录或形状非法（read_defaults 私有异常）：整体如实降级为未就绪
            reason = DEFAULTS_UNREACHABLE_REASON
            return {
                "version": 0,
                "memory_model": _unavailable(reason),
                "embedding_model": {**_unavailable(reason), "dimensions": None},
                "rerank_model": _unavailable(reason),
                "decision_model": _unavailable(reason),
                "updated_at": None,
            }
        catalog_cache: dict[str, Any] = {}
        return {
            "version": defaults.version,
            "memory_model": _describe_memory_model(defaults.memory_model_id),
            "embedding_model": await _describe_embedding_model(
                resolver, defaults.embedding_model_id, catalog_cache
            ),
            "rerank_model": await _describe_rerank_model(
                resolver, defaults.rerank_model_id, catalog_cache
            ),
            "decision_model": await _describe_decision_model(
                resolver, defaults.decision_model_id, catalog_cache
            ),
            "updated_at": defaults.updated_at,
        }

    return router
