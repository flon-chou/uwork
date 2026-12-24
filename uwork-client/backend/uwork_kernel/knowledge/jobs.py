"""KB 后台作业读面（§11.18.7）。

本地数据清理面需要知道知识库是否仍有后台作业在跑；读失败按**未知**上报，
不伪造空闲（清空索引会与作业并发）。
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

# 仅 processing 是后台作业占用；idle 与 attention（失败已终态）不阻塞本地数据清理。
_BUSY_STATES = ("processing",)


def build_kb_jobs_provider(
    kb_runtime: Any,
) -> Callable[[], Awaitable[list[dict[str, object]]]]:  # noqa: E501
    """返回只读作业提供器（同步调用方负责在事件循环中 await 内部读取）。"""

    async def provider() -> list[dict[str, object]]:
        try:
            items = await kb_runtime.service.list_kbs()
        except Exception:  # noqa: BLE001 - 读失败按未知处理，不伪造空闲
            return [{"kb_id": "unknown", "status": "unknown"}]
        jobs: list[dict[str, object]] = []
        for item in items or []:
            kb_id = str(item.get("kb_id", ""))
            state = str(item.get("state", "unknown"))
            if state in ("idle", "attention"):
                continue
            status = state if state in _BUSY_STATES else "unknown"
            jobs.append({"kb_id": kb_id, "status": status})
        return jobs

    return provider


__all__ = ["build_kb_jobs_provider"]
