"""知识库外发告知判定（§8.19.2 保留件 3；US-CLI-75/208）。

判定口径改为「本次链路是否涉及平台模型」：
- 平台向量模型的嵌入，或平台记忆模型生成文档摘要与库简介 → 涉及平台模型，须确认；
- 向量模型与记忆模型均为自定义模型（含本地档）→ 不触发告知门；
- 记忆模型解析失败或云端默认不可达 → 按涉及平台模型处理（fail-closed 要求确认）。
"""

from __future__ import annotations

from typing import Any

from uwork_kernel.model.custom_store import BYOK_MODEL_PREFIX
from uwork_kernel.model.gateway import GATEWAY_CREDENTIAL_TYPE

_OUTBOUND_PLATFORM = "文档中的文字片段和文档名，以及你在对话中提出的问题"
_TARGET_PLATFORM = "平台的文档处理服务"
_COST_PLATFORM = "按用量计费，从积分中扣除"
_OUTBOUND_LOCAL = "文件只在本机处理，不会发送到平台"
_TARGET_LOCAL = "本机"
_COST_LOCAL = "不收费"


async def memory_model_uses_platform(account_models: Any) -> bool:
    """账号级记忆模型是否为平台模型（不可解析/未配置/不可达按涉及平台模型 fail-closed）。"""
    if account_models is None:
        return True
    try:
        defaults = await account_models.read_defaults()
    except Exception:  # noqa: BLE001 - 云端默认不可达 fail-closed 要求确认
        return True
    model_id = str(getattr(defaults, "memory_model_id", "") or "").strip()
    if not model_id:
        return True
    return not model_id.startswith(BYOK_MODEL_PREFIX)


async def build_disclosure(
    record: Any, account_models: Any, file_count: int
) -> dict[str, Any]:
    platform_embedding = (
        record.data.embedding_model_config.type == GATEWAY_CREDENTIAL_TYPE
    )
    platform_memory = await memory_model_uses_platform(account_models)
    if platform_embedding or platform_memory:
        return {
            "outbound": _OUTBOUND_PLATFORM,
            "target_service": _TARGET_PLATFORM,
            "cost": _COST_PLATFORM,
            "file_count": file_count,
            "requires_confirmation": True,
        }
    return {
        "outbound": _OUTBOUND_LOCAL,
        "target_service": _TARGET_LOCAL,
        "cost": _COST_LOCAL,
        "file_count": file_count,
        "requires_confirmation": False,
    }


__all__ = ["build_disclosure", "memory_model_uses_platform"]
