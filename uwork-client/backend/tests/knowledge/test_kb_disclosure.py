"""外发告知门判定判据（US-CLI-75/208；§8.19.2 保留件 3）。

判定＝本次链路是否涉及平台模型：平台向量模型或平台记忆模型任一即须确认；
均为自定义模型不触发；记忆模型解析失败/云端默认不可达按平台模型 fail-closed。
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

from uwork_kernel.knowledge.disclosure import (
    build_disclosure,
    memory_model_uses_platform,
)


class _Defaults:
    def __init__(self, memory_model_id: str | None) -> None:
        self.memory_model_id = memory_model_id


class _Models:
    def __init__(self, memory_model_id: str | None = None, error: Exception | None = None) -> None:
        self._id = memory_model_id
        self._error = error

    async def read_defaults(self) -> Any:
        if self._error is not None:
            raise self._error
        return _Defaults(self._id)


def _record(embedding_type: str) -> Any:
    return SimpleNamespace(
        data=SimpleNamespace(
            embedding_model_config=SimpleNamespace(type=embedding_type)
        )
    )


def test_platform_embedding_requires_confirmation() -> None:
    import asyncio

    result = asyncio.run(
        build_disclosure(
            _record("uwork_gateway_credential"),
            _Models("byok:row-1"),
            file_count=2,
        )
    )
    assert result == {
        "outbound": "文档中的文字片段和文档名，以及你在对话中提出的问题",
        "target_service": "平台的文档处理服务",
        "cost": "按用量计费，从积分中扣除",
        "file_count": 2,
        "requires_confirmation": True,
    }


def test_both_custom_models_skip_disclosure() -> None:
    import asyncio

    result = asyncio.run(
        build_disclosure(_record("byok_custom"), _Models("byok:row-1"), 1)
    )
    assert result["requires_confirmation"] is False
    assert result["cost"] == "不收费"
    assert "不会发送到平台" in result["outbound"]


def test_platform_memory_model_triggers_with_custom_embedding() -> None:
    import asyncio

    result = asyncio.run(
        build_disclosure(_record("byok_custom"), _Models("qwen3.8-flash"), 1)
    )
    assert result["requires_confirmation"] is True


def test_memory_model_unreachable_fails_closed_to_confirmation() -> None:
    import asyncio

    result = asyncio.run(
        build_disclosure(
            _record("byok_custom"),
            _Models(error=RuntimeError("云端默认不可达")),
            1,
        )
    )
    assert result["requires_confirmation"] is True


def test_memory_model_unconfigured_fails_closed_to_confirmation() -> None:
    import asyncio

    assert asyncio.run(memory_model_uses_platform(_Models(""))) is True
    assert asyncio.run(memory_model_uses_platform(_Models(None))) is True
    assert asyncio.run(memory_model_uses_platform(None)) is True
