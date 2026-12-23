"""本机会话标题批量查询（§5.14.4；POST /v1/chat/sessions/lookup）。"""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

import pytest

from uwork_kernel.api.session_lookup import build_session_lookup_router
from uwork_kernel.platform.db import init_databases
from uwork_kernel.session.sidebar import SessionLookupService

ACCOUNT = "qz4m2xk7ab3c"
OTHER = "t35mr2rnnqxc"


def _db(account_dir: Path) -> sqlite3.Connection:
    account_dir.mkdir(parents=True, exist_ok=True)
    init_databases(account_dir)
    return sqlite3.connect(account_dir / "platform.db")


def _seed(conn: sqlite3.Connection, account: str, session_id: str, agent_id: str) -> None:
    conn.execute(
        "INSERT INTO business_space (id, owner_type, owner_id, name, kind, status,"
        " created_at, updated_at) VALUES (?, 'account', ?, ?, 'normal', 'active',"
        " '2026-12-01T00:00:00', '2026-12-01T00:00:00')"
        " ON CONFLICT(id) DO NOTHING",
        (f"sp-{account}", account, f"空间-{account}"),
    )
    conn.execute(
        "INSERT INTO business_space_session (session_id, workspace_id, space_id,"
        " execution_root, device_id, created_at) VALUES (?, ?, ?, '/tmp/root', 'dev-1',"
        " '2026-12-01T00:00:00')",
        (session_id, f"ws-{session_id}", f"sp-{account}"),
    )
    conn.execute(
        "INSERT INTO business_chat_dispatch (client_message_id, account_id, owner_type,"
        " owner_id, payload_json, payload_digest, status, session_id, agent_id,"
        " created_at, updated_at) VALUES (?, ?, 'session', ?, '{}', 'd', 'accepted', ?, ?,"
        " '2026-12-01T00:00:00', '2026-12-01T00:00:00')",
        (f"cm-{session_id}", account, session_id, session_id, agent_id),
    )
    conn.commit()


class _FakeOfficial:
    def __init__(self, by_agent: dict[str, list[dict[str, Any]]]) -> None:
        self._by_agent = by_agent
        self.calls: list[str] = []

    async def list_sessions(self, agent_id: str) -> list[dict[str, Any]]:
        self.calls.append(agent_id)
        return self._by_agent.get(agent_id, [])


def _view(session_id: str, name: str, *, naming_auto: bool = False) -> dict[str, Any]:
    return {
        "session": {
            "id": session_id,
            "name": name,
            "config": {
                "name": name,
                "naming": {"auto": naming_auto},
            },
        }
    }


@pytest.mark.asyncio
async def test_lookup_returns_only_existing_owned_and_agent_batched(tmp_path: Path) -> None:
    account_dir = tmp_path / "accounts" / ACCOUNT
    conn = _db(account_dir)
    _seed(conn, ACCOUNT, "sess-a", "agent-1")
    _seed(conn, ACCOUNT, "sess-b", "agent-2")
    _seed(conn, OTHER, "sess-other", "agent-1")
    conn.close()
    official = _FakeOfficial({
        "agent-1": [_view("sess-a", "已有标题"), _view("sess-other", "他人")],
        "agent-2": [_view("sess-b", "第二会话")],
    })
    service = SessionLookupService(
        account_id=ACCOUNT,
        db_path=account_dir / "platform.db",
        official=official,
    )
    result = await service.lookup(["sess-a", "missing", "sess-other", "sess-b", "sess-a"])
    assert result == [
        {"session_id": "sess-a", "agent_id": "agent-1", "title": "已有标题"},
        {"session_id": "sess-b", "agent_id": "agent-2", "title": "第二会话"},
    ]
    assert sorted(official.calls) == ["agent-1", "agent-2"]


@pytest.mark.asyncio
async def test_lookup_skips_session_without_agent_binding(tmp_path: Path) -> None:
    account_dir = tmp_path / "accounts" / ACCOUNT
    conn = _db(account_dir)
    conn.execute(
        "INSERT INTO business_space (id, owner_type, owner_id, name, kind, status,"
        " created_at, updated_at) VALUES ('sp1', 'account', ?, '空间', 'normal', 'active',"
        " '2026-12-01T00:00:00', '2026-12-01T00:00:00')",
        (ACCOUNT,),
    )
    conn.execute(
        "INSERT INTO business_space_session (session_id, workspace_id, space_id,"
        " execution_root, device_id, created_at) VALUES ('sess-no-agent', 'ws1', 'sp1',"
        " '/tmp/root', 'dev-1', '2026-12-01T00:00:00')"
    )
    conn.commit()
    conn.close()
    official = _FakeOfficial({})
    service = SessionLookupService(
        account_id=ACCOUNT,
        db_path=account_dir / "platform.db",
        official=official,
    )
    assert await service.lookup(["sess-no-agent"]) == []
    assert official.calls == []


def test_router_registers_lookup_endpoint(tmp_path: Path) -> None:
    account_dir = tmp_path / "accounts" / ACCOUNT
    _db(account_dir).close()
    router = build_session_lookup_router(
        account_id=ACCOUNT,
        db_path=account_dir / "platform.db",
        official=_FakeOfficial({}),
    )
    assert any(route.path == "/v1/chat/sessions/lookup" for route in router.routes)
