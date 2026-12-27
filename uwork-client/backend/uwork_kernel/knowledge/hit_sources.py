"""知识检索命中的监控来源登记（US-CLI-76；§8.16.3/§8.19.2 保留件 9，2026-12-27）。

把对账后的检索命中按库内文档去重登记为本轮 ``monitor_json`` 来源资源（仅标识与文件名），
并经官方总线通知；不落运行日志与审计，不落片段正文。
"""

from __future__ import annotations

import hashlib
from collections.abc import Awaitable, Callable
from typing import Any


def hit_resources(reply_id: str, hits: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """检索命中 → 本轮监控来源（按库内文档去重；只带标识与文件名，零片段正文）。"""
    resources: dict[str, dict[str, Any]] = {}
    for hit in hits:
        kb_id = str(hit.get("kb_id") or "")
        document_id = str(hit.get("document_id") or "")
        filename = str(hit.get("filename") or "")
        if not kb_id or not document_id or not filename:
            continue
        resource_id = (
            "source_kb_" + hashlib.sha256(f"{kb_id}:{document_id}".encode()).hexdigest()[:24]
        )
        if resource_id not in resources:
            resources[resource_id] = {
                "resource_id": resource_id,
                "role": "source",
                "origin": "knowledge_base",
                "entry_kind": "file",
                "title": filename,
                "kb_id": kb_id,
                "document_id": document_id,
                "evidence": [
                    {"reply_id": reply_id, "fact": "retrieved", "state": "succeeded"}
                ],
            }
    return list(resources.values())


async def record_hits_monitor(
    pending: Any,
    bus: Any,
    reply_id: str,
    hits: list[dict[str, Any]],
) -> None:
    """把命中文档归并进本轮 monitor_json 并经官方总线通知；轮记录缺失时不写。"""
    from uwork_kernel.turn.monitor import record_monitor
    from uwork_kernel.turn.resources import merge_resources

    resources = hit_resources(reply_id, hits)
    if not resources or pending.get(reply_id) is None:
        return
    await record_monitor(
        pending,
        bus,
        reply_id,
        lambda monitor: merge_resources(monitor, resources),
    )


def build_hits_sink(
    pending: Any, bus: Any
) -> Callable[[str, list[dict[str, Any]]], Awaitable[None]]:
    """单账号运行时的命中来源接收器（供 RAG 观测中间件回调）。"""

    async def sink(reply_id: str, hits: list[dict[str, Any]]) -> None:
        await record_hits_monitor(pending, bus, reply_id, hits)

    return sink
