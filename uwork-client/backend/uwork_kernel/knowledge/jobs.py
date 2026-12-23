"""KB 后台作业读面（§11.18.7）。

本地数据清理面需要知道知识库是否仍有后台作业在跑；读失败按**未知**上报，
不伪造空闲（清空索引会与作业并发）。
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

# 就绪/停用之外的状态均视为后台作业占用。
_IDLE_STATUSES = ("ready", "disabled")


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
            status = str(item.get("status", "unknown"))
            if status in _IDLE_STATUSES:
                continue
            jobs.append({"kb_id": str(item.get("kb_id", "")), "status": status})
        return jobs

    return provider


__all__ = ["build_kb_jobs_provider"]
