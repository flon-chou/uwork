"""会话→官方工作区实例解析（官方会话记录唯一来源，§8.3）。"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

from uwork_kernel.assembly.workspace_instance import build_workspace_id_of


class _Storage:
    """官方存储替身：按 (user_id, agent_id, session_id) 回放会话记录。"""

    def __init__(self, records: dict[tuple[str, str, str], Any]) -> None:
        self.records = records
        self.calls: list[tuple[str, str, str]] = []

    async def get_session(self, user_id: str, agent_id: str, session_id: str) -> Any:
        self.calls.append((user_id, agent_id, session_id))
        return self.records.get((user_id, agent_id, session_id))


async def test_workspace_id_of_reads_official_session_record() -> None:
    storage = _Storage({
        ("u-1", "a-1", "s-1"): SimpleNamespace(
            config=SimpleNamespace(workspace_id="uwdraft_x")
        ),
    })
    resolve = build_workspace_id_of(storage)
    assert await resolve("u-1", "a-1", "s-1") == "uwdraft_x"
    assert storage.calls == [("u-1", "a-1", "s-1")]


async def test_workspace_id_of_missing_or_blank_returns_none() -> None:
    storage = _Storage({
        ("u-1", "a-1", "s-2"): SimpleNamespace(config=SimpleNamespace(workspace_id="")),
    })
    resolve = build_workspace_id_of(storage)
    assert await resolve("u-1", "a-1", "s-1") is None
    assert await resolve("u-1", "a-1", "s-2") is None
