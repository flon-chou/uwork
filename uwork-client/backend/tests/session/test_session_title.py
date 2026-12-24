"""会话标题投影与手动改名（2026-12 会话运行时整改，裁定 13 修订）。

判据（design §8.17.5）：
- 官方 name 是唯一真源；``config.naming.auto=True`` 期间显示首条 send 载荷派生的
  临时标题（清洗/200 字素簇/空值兜底），不新增存储、不写官方 name。
- 官方命名落地（naming.auto=False）后显示官方 name，读路径把 title_source
  temp→auto；manual 不降级。
- 手动改名 1–50 字素簇、允许重名；官方 PATCH name 终局化 auto=False。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.model.custom_store import CustomModelSecretStore, CustomModelStore
from uwork_kernel.model.resolver import ModelConfigResolver
from uwork_kernel.platform.db import init_databases
from uwork_kernel.platform.device import register_locally
from uwork_kernel.session.contract import ChatSendPayload
from uwork_kernel.session.locks import SessionEditLocks
from uwork_kernel.session.sidebar import ChatSidebarService
from uwork_kernel.session.snapshot import ChatSnapshotService
from uwork_kernel.session.store import ChatStore
from uwork_kernel.session.title import (
    CHAT_SESSION_TITLE_INVALID,
    UNNAMED_TITLE,
    SessionRenameService,
    SessionTitleInvalid,
    SessionTitleStore,
    clean_title,
    grapheme_count,
    validate_manual_title,
)
from uwork_kernel.space.manager import SpaceWorkspaceManager
from uwork_kernel.transport.client import OfficialClientError

ACCOUNT = "account-title"
ACCOUNT_KEY = "qz4m2xk7ab3c"
SESSION = "session-title-1"
CMID = "11111111-1111-4111-8111-111111111111"


class TitleOfficial:
    def __init__(
        self, *, name: str = "2026-12-07 10:00:00", naming_auto: bool = True
    ) -> None:
        self.views = [
            {
                "session": {
                    "id": SESSION,
                    "agent_id": "agent-1",
                    "config": {
                        "name": name,
                        "naming": {"auto": naming_auto},
                        "chat_model_config": {"model": "m-1"},
                    },
                    "updated_at": "2026-12-07T10:00:00Z",
                },
                "is_running": False,
                "status": "idle",
            }
        ]
        self.renamed: list[tuple[str, str, str]] = []
        self.fail_rename: Exception | None = None

    async def list_agents(self) -> list[str]:
        return ["agent-1"]

    async def list_sessions(self, agent_id: str) -> list[dict[str, Any]]:
        return [dict(item) for item in self.views]

    async def locate_session(self, session_id: str) -> dict[str, Any] | None:
        for view in self.views:
            if str(view["session"]["id"]) == session_id:
                return {**view, "agent_id": str(view["session"]["agent_id"])}
        return None

    async def rename_session(self, agent_id: str, session_id: str, name: str) -> None:
        if self.fail_rename is not None:
            raise self.fail_rename
        self.renamed.append((agent_id, session_id, name))

    async def history(self, agent_id: str, session_id: str, **kwargs: Any) -> dict[str, Any]:
        return {"messages": [], "event_cursor": "cursor-1"}

    async def status(self, agent_id: str, session_id: str) -> dict[str, Any]:
        return {"status": "idle"}


def _setup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, official: TitleOfficial | None = None
) -> tuple[Path, TitleOfficial, SpaceWorkspaceManager]:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path))
    register_locally(ACCOUNT_KEY, "device-title-1", "cd" * 32)
    account_dir = tmp_path / ACCOUNT_KEY
    init_databases(account_dir)
    spaces = SpaceWorkspaceManager(account_dir)
    space = spaces.create_space("标题空间")
    prepared = spaces.prepare_session_binding(
        space.id, owner_key=f"uwdraft_{SESSION}", workspace_id=f"uwdraft_{SESSION}"
    )
    spaces.bind_prepared(SESSION, prepared)
    return account_dir, official or TitleOfficial(), spaces


def _first_send(account_dir: Path, text: str = "  第一条\n消息  ") -> None:
    ChatStore(account_dir / "platform.db").put_prepared(
        account_id=ACCOUNT,
        client_message_id=CMID,
        owner_type="session",
        owner_id=SESSION,
        payload_json=ChatSendPayload(text=text, model_id="m-1").model_dump_json(),
    )


# —— 临时标题派生 ——


def test_clean_title_collapses_whitespace_and_keeps_grapheme_limit() -> None:
    assert clean_title("  a\n\n b\tc  ") == "a b c"
    assert clean_title("   \n\t ") == UNNAMED_TITLE
    family = "🧑‍👩‍👧‍👦"
    assert grapheme_count(family) == 1
    cleaned = clean_title(family * 201)
    assert grapheme_count(cleaned) == 200
    assert cleaned.endswith("…")


def test_manual_title_validation_uses_graphemes() -> None:
    assert validate_manual_title("  标题  ") == "标题"
    with pytest.raises(SessionTitleInvalid):
        validate_manual_title("   ")
    family = "🧑‍👩‍👧‍👦"
    assert validate_manual_title(family * 50) == family * 50
    with pytest.raises(SessionTitleInvalid):
        validate_manual_title(family * 51)


# —— 读时投影 ——


def test_projection_uses_temp_title_while_official_naming_auto(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    account_dir, _, _ = _setup(tmp_path, monkeypatch)
    _first_send(account_dir)
    store = SessionTitleStore(account_dir / "platform.db")
    title, source = store.projected_title(
        ACCOUNT, SESSION, official_name="2026-12-07 10:00:00", naming_auto=True
    )
    assert title == "第一条 消息"
    assert source == "temp"


def test_projection_switches_to_official_name_and_updates_cache(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    account_dir, _, _ = _setup(tmp_path, monkeypatch)
    _first_send(account_dir)
    store = SessionTitleStore(account_dir / "platform.db")
    title, source = store.projected_title(
        ACCOUNT, SESSION, official_name="官方生成标题", naming_auto=False
    )
    assert title == "官方生成标题"
    assert source == "auto"
    assert store.source_of(SESSION) == "auto"


def test_projection_never_downgrades_manual(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    account_dir, _, _ = _setup(tmp_path, monkeypatch)
    _first_send(account_dir)
    store = SessionTitleStore(account_dir / "platform.db")
    store.set_manual(SESSION)
    title, source = store.projected_title(
        ACCOUNT, SESSION, official_name="手动名", naming_auto=False
    )
    assert (title, source) == ("手动名", "manual")
    assert store.source_of(SESSION) == "manual"


def test_projection_blank_text_and_pure_attachment_show_unnamed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    account_dir, _, _ = _setup(tmp_path, monkeypatch)
    _first_send(account_dir, "   \n ")
    store = SessionTitleStore(account_dir / "platform.db")
    title, source = store.projected_title(
        ACCOUNT, SESSION, official_name="2026-12-07 10:00:00", naming_auto=True
    )
    assert (title, source) == (UNNAMED_TITLE, "temp")


# —— 读路径消费 ——


async def test_sidebar_carries_projected_title(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    account_dir, official, spaces = _setup(tmp_path, monkeypatch)
    _first_send(account_dir)
    view = await ChatSidebarService(
        account_id=ACCOUNT,
        db_path=account_dir / "platform.db",
        official=official,
        spaces=spaces,
    ).aggregate()
    item = view["lists_by_agent"][0]["items"][0]
    assert item["title"] == "第一条 消息"
    assert item["title_source"] == "temp"
    # 官方 name 字段保持公开读面原样（时间戳占位未被改写）。
    assert item["session"]["config"]["name"] == "2026-12-07 10:00:00"


async def test_snapshot_carries_projected_title_and_cache(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    account_dir, official, _ = _setup(tmp_path, monkeypatch)
    _first_send(account_dir)
    snapshot = await ChatSnapshotService(
        account_id=ACCOUNT,
        db_path=account_dir / "platform.db",
        official=official,
        locks=SessionEditLocks(),
    ).snapshot(SESSION)
    assert snapshot["title"] == "第一条 消息"
    assert snapshot["title_source"] == "temp"

    official.views[0]["session"]["config"]["name"] = "官方生成标题"
    official.views[0]["session"]["config"]["naming"]["auto"] = False
    snapshot = await ChatSnapshotService(
        account_id=ACCOUNT,
        db_path=account_dir / "platform.db",
        official=official,
        locks=SessionEditLocks(),
    ).snapshot(SESSION)
    assert snapshot["title"] == "官方生成标题"
    assert snapshot["title_source"] == "auto"


# —— 手动改名 ——


async def test_manual_rename_route_validation_and_official_patch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from uwork_kernel.api.chat import build_chat_router

    account_dir, official, spaces = _setup(tmp_path, monkeypatch)
    app = FastAPI()
    app.include_router(
        build_chat_router(
            account_id=ACCOUNT,
            db_path=account_dir / "platform.db",
            official=official,
            spaces=spaces,
            models=ModelConfigResolver(
                CustomModelStore(account_dir / "platform.db"), CustomModelSecretStore()
            ),
        )
    )
    client = TestClient(app)
    invalid = client.patch(f"/v1/sessions/{SESSION}/title", json={"name": "   "})
    assert invalid.status_code == 422
    assert invalid.json()["detail"]["code"] == CHAT_SESSION_TITLE_INVALID

    too_long = client.patch(f"/v1/sessions/{SESSION}/title", json={"name": "长" * 51})
    assert too_long.status_code == 422

    ok = client.patch(f"/v1/sessions/{SESSION}/title", json={"name": "手动名"})
    assert ok.status_code == 200
    assert ok.json()["title"] == "手动名"
    assert official.renamed == [("agent-1", SESSION, "手动名")]
    assert SessionTitleStore(account_dir / "platform.db").source_of(SESSION) == "manual"

    official.fail_rename = OfficialClientError("运行中", status_code=409)
    conflict = client.patch(f"/v1/sessions/{SESSION}/title", json={"name": "运行中"})
    assert conflict.status_code == 409


async def test_manual_rename_service_does_not_reimplement_overwrite_guard(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """「不再自动覆盖」由官方 PATCH name 终局化承接；内核只置 manual 缓存。"""
    account_dir, official, _ = _setup(tmp_path, monkeypatch)
    service = SessionRenameService(db_path=account_dir / "platform.db", official=official)
    result = await service.rename_manual(SESSION, "用户标题")
    assert result == {"session_id": SESSION, "title": "用户标题", "title_source": "manual"}
    assert official.renamed == [("agent-1", SESSION, "用户标题")]
    # 官方 PATCH name 即 naming.auto=False；内核不另写覆盖保护标志。
    assert not hasattr(service, "_auto_guard")