"""知识库元数据修改（US-CLI-205；§8.13）。

只允许修改库名与简介（官方 PATCH），模型与维度锁定于建库记录不可改；
库名允许重复，不做唯一性校验。
"""

from __future__ import annotations

from typing import Any

from uwork_kernel.knowledge.base import (
    KB_EMBEDDING_UNAVAILABLE,
    KB_NOT_FOUND,
    KbError,
)
from uwork_kernel.knowledge.importer import OfficialKbError
from uwork_kernel.knowledge.projection import iso_time


def _api_error(exc: OfficialKbError) -> KbError:
    if exc.status_code == 404:
        return KbError(KB_NOT_FOUND, "知识库不存在或已删除")
    return KbError(
        KB_EMBEDDING_UNAVAILABLE, f"官方知识库调用失败（HTTP {exc.status_code}）"
    )


class KbMetadata:
    """库元数据用例：归属校验、空名校验与官方 PATCH 透传。"""

    def __init__(self, *, account_id: str, kb_api: Any, storage: Any) -> None:
        self._account_id = account_id
        self._kb_api = kb_api
        self._storage = storage

    async def update_kb(
        self,
        kb_id: str,
        *,
        name: str | None = None,
        description: str | None = None,
    ) -> dict[str, Any]:
        record = await self._storage.get_knowledge_base(self._account_id, kb_id)
        if record is None:
            raise KbError(KB_NOT_FOUND, "知识库不存在或已删除")
        payload: dict[str, str] = {}
        if name is not None:
            clean = name.strip()
            if not clean:
                raise ValueError("请输入知识库名称")
            payload["name"] = clean
        if description is not None:
            payload["description"] = description.strip()
        if not payload:
            return {
                "kb_id": kb_id,
                "name": str(record.data.name),
                "description": str(record.data.description or ""),
                "created_at": iso_time(record.created_at),
            }
        try:
            view = await self._kb_api.update_knowledge_base(kb_id, payload)
        except OfficialKbError as exc:
            raise _api_error(exc) from exc
        return {
            "kb_id": str(view.get("id", kb_id)),
            "name": str(view.get("name", record.data.name)),
            "description": str(view.get("description") or record.data.description or ""),
            "created_at": iso_time(view.get("created_at", record.created_at)),
        }


__all__ = ["KbMetadata"]
