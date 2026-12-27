"""空间绑定与会话挂接知识库（US-CLI-206；§8.19.2 保留件 8；ADR-038）。

- 空间↔知识库绑定落本地表 ``business_space_kb``（多对多；仅自定义工作空间可绑定，
  默认空间拒绝 ``SPACE_KB_DEFAULT_SPACE_FORBIDDEN``；库不存在 ``SPACE_KB_NOT_FOUND``）；
- 会话挂接写官方会话配置字段 ``knowledge_config.knowledge_base_ids``（跨重启保持；
  库不存在 ``SESSION_KB_NOT_FOUND``）；
- 删库级联清理全部空间绑定与会话挂接（会话挂接保留其余配置与状态不变）。
零正文：只读写标识与名称，不写日志正文。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from uwork_kernel.knowledge.base import KB_NOT_FOUND, KbError
from uwork_kernel.knowledge.store import KbLocalStore

SPACE_KB_NOT_FOUND = "SPACE_KB_NOT_FOUND"
SPACE_KB_DEFAULT_SPACE_FORBIDDEN = "SPACE_KB_DEFAULT_SPACE_FORBIDDEN"
SESSION_KB_NOT_FOUND = "SESSION_KB_NOT_FOUND"

LOGGER = logging.getLogger("uwork_kernel.knowledge.bindings")


class KbBindings:
    """空间绑定与会话挂接用例（端点与删库级联共用唯一入口）。"""

    def __init__(
        self,
        *,
        account_id: str,
        storage: Any,
        local_store: KbLocalStore,
        spaces_manager: Any = None,
    ) -> None:
        self._account_id = account_id
        self._storage = storage
        self._store = local_store
        self._spaces = spaces_manager
        self._session_lock = asyncio.Lock()

    # —— 空间绑定 ——

    def _space(self, space_id: str) -> Any:
        if self._spaces is None:
            raise LookupError("空间管理未装配")
        return self._spaces.get_space(space_id)

    async def _kb_exists(self, kb_id: str) -> bool:
        return await self._storage.get_knowledge_base(self._account_id, kb_id) is not None

    async def _kb_view(self, kb_id: str) -> dict[str, Any] | None:
        record = await self._storage.get_knowledge_base(self._account_id, kb_id)
        if record is None:
            return None
        docs = await self._storage.list_knowledge_documents(self._account_id, kb_id)
        return {
            "kb_id": kb_id,
            "name": str(record.data.name),
            "doc_count": len(docs),
        }

    async def list_space_kbs(self, space_id: str) -> list[dict[str, Any]]:
        self._space(space_id)
        views: list[dict[str, Any]] = []
        for kb_id in self._store.list_space_kb_ids(space_id):
            view = await self._kb_view(kb_id)
            if view is not None:
                views.append(view)
        return views

    async def bind_space_kb(self, space_id: str, kb_id: str) -> dict[str, Any]:
        space = self._space(space_id)
        if str(space.kind) == "default":
            raise KbError(
                SPACE_KB_DEFAULT_SPACE_FORBIDDEN,
                "按会话默认空间不提供知识库绑定，仅自定义工作空间可绑定",
            )
        if not await self._kb_exists(kb_id):
            raise KbError(SPACE_KB_NOT_FOUND, "知识库不存在或已删除")
        self._store.bind_space_kb(space_id, kb_id)
        return {"space_id": space_id, "kb_id": kb_id}

    async def unbind_space_kb(self, space_id: str, kb_id: str) -> dict[str, Any]:
        self._space(space_id)
        self._store.unbind_space_kb(space_id, kb_id)
        return {"space_id": space_id, "kb_id": kb_id}

    async def list_kb_spaces(self, kb_id: str) -> list[dict[str, str]]:
        if not await self._kb_exists(kb_id):
            raise KbError(KB_NOT_FOUND, "知识库不存在或已删除")
        spaces: list[dict[str, str]] = []
        for space_id in self._store.list_kb_space_ids(kb_id):
            try:
                row = self._space(space_id)
            except LookupError:
                continue
            spaces.append({"space_id": str(row.id), "name": str(row.name)})
        return spaces

    # —— 会话挂接 ——

    async def _list_all_sessions(self) -> list[tuple[str, Any]]:
        found: list[tuple[str, Any]] = []
        agents = await self._storage.list_agents(self._account_id)
        for agent in agents:
            agent_id = str(agent.id)
            sessions = await self._storage.list_sessions(self._account_id, agent_id)
            for session in sessions:
                found.append((agent_id, session))
        return found

    async def _find_session(self, session_id: str) -> tuple[str, Any]:
        # 官方存储 get_session 仅按 (user_id, session_id) 取行（忽略 agent_id），免全量扫描
        record = await self._storage.get_session(self._account_id, "", session_id)
        if record is None:
            raise LookupError("会话不存在")
        return str(record.agent_id), record

    @staticmethod
    def _attached_ids(record: Any) -> list[str]:
        config = getattr(getattr(record, "config", None), "knowledge_config", None)
        if config is None:
            return []
        return [str(kb_id) for kb_id in config.knowledge_base_ids]

    async def get_session_kb_ids(self, session_id: str) -> list[str]:
        _agent_id, record = await self._find_session(session_id)
        return self._attached_ids(record)

    async def _write_session_ids(
        self, agent_id: str, session_id: str, record: Any, kb_ids: list[str]
    ) -> None:
        from agentscope.app.storage import SessionConfig, SessionKnowledgeConfig

        payload = record.config.model_dump(mode="json")
        payload["knowledge_config"] = SessionKnowledgeConfig(
            knowledge_base_ids=kb_ids
        ).model_dump(mode="json")
        updated = SessionConfig.model_validate(payload)
        await self._storage.upsert_session(
            user_id=self._account_id,
            agent_id=agent_id,
            config=updated,
            state=None,
            session_id=session_id,
        )

    async def set_session_kb_ids(
        self, session_id: str, kb_ids: list[str]
    ) -> list[str]:
        clean = list(dict.fromkeys(str(kb_id) for kb_id in kb_ids))
        async with self._session_lock:
            for kb_id in clean:
                if not await self._kb_exists(kb_id):
                    raise KbError(SESSION_KB_NOT_FOUND, "会话挂接的知识库不存在或已删除")
            agent_id, record = await self._find_session(session_id)
            await self._write_session_ids(agent_id, session_id, record, clean)
        return clean

    async def clear_kb_from_sessions(self, kb_id: str) -> int:
        """删库级联：从全部会话挂接中移除该库（失败按单会话跳过，不影响删库）。"""
        cleaned = 0
        async with self._session_lock:
            for agent_id, record in await self._list_all_sessions():
                ids = self._attached_ids(record)
                if kb_id not in ids:
                    continue
                remaining = [item for item in ids if item != kb_id]
                try:
                    await self._write_session_ids(
                        agent_id, str(record.id), record, remaining
                    )
                    cleaned += 1
                except Exception as exc:  # noqa: BLE001 - 删库级联清理尽力而为
                    LOGGER.debug(
                        "kb.session_attach_cleanup_skipped kb_id=%s error_class=%s",
                        kb_id,
                        type(exc).__name__,
                    )
        return cleaned


__all__ = [
    "KbBindings",
    "SESSION_KB_NOT_FOUND",
    "SPACE_KB_DEFAULT_SPACE_FORBIDDEN",
    "SPACE_KB_NOT_FOUND",
]
