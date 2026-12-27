"""空间绑定与会话挂接知识库判据（US-CLI-206；§8.19.2 保留件 8；ADR-038）。

- 多对多、重复绑定幂等、默认空间拒绝、库不存在显式失败；
- 会话挂接写官方会话配置字段且跨重启保持；删库级联清理绑定与会话挂接。
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from tests.support.knowledge_fake_cloud import FakeCloud
from tests.support.knowledge_stack import ACCOUNT, official_kb_stack
from uwork_kernel.api.kb_bindings import build_kb_bindings_router
from uwork_kernel.knowledge.base import KB_NOT_FOUND, KbError
from uwork_kernel.knowledge.bindings import (
    SESSION_KB_NOT_FOUND,
    SPACE_KB_DEFAULT_SPACE_FORBIDDEN,
    SPACE_KB_NOT_FOUND,
    KbBindings,
)


@pytest.fixture()
def cloud() -> FakeCloud:
    server = FakeCloud().start()
    try:
        yield server
    finally:
        server.stop()


async def _make_session(app: object, name: str) -> tuple[str, str]:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),  # type: ignore[arg-type]
        base_url="http://kernel",
        headers={"x-user-id": ACCOUNT},
        trust_env=False,
    ) as client:
        agent = await client.post("/agent/", json={"name": f"{name}-agent"})
        assert agent.status_code == 201, agent.text
        agent_id = agent.json()["agent_id"]
        session = await client.post(
            "/sessions/", json={"agent_id": agent_id, "name": f"{name}-session"}
        )
        assert session.status_code == 201, session.text
        return agent_id, session.json()["session_id"]


def _insert_default_space(db_path: Path) -> str:
    space_id = "default00001"
    with sqlite3.connect(db_path) as conn:
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute(
            "INSERT INTO business_space (id, owner_type, owner_id, name, kind,"
            " default_session_id, status, folder_limit, created_at, updated_at)"
            " VALUES (?, 'account', ?, '默认', 'default', 'sess-default',"
            " 'active', 16, 't', 't')",
            (space_id, ACCOUNT),
        )
    return space_id


async def test_bind_unbind_many_to_many_idempotent_and_list(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        bindings: KbBindings = stack.service.bindings
        kb_a = await stack.service.create_kb("甲库")
        kb_b = await stack.service.create_kb("乙库")
        space_a = stack.spaces.create_space("空间甲")
        space_b = stack.spaces.create_space("空间乙")

        await bindings.bind_space_kb(space_a.id, kb_a.kb_id)
        await bindings.bind_space_kb(space_a.id, kb_b.kb_id)
        await bindings.bind_space_kb(space_b.id, kb_a.kb_id)
        await bindings.bind_space_kb(space_a.id, kb_a.kb_id)  # 幂等

        views = await bindings.list_space_kbs(space_a.id)
        assert [view["kb_id"] for view in views] == [kb_a.kb_id, kb_b.kb_id]
        assert {view["name"] for view in views} == {"甲库", "乙库"}
        assert all(view["doc_count"] == 0 for view in views)
        spaces = await bindings.list_kb_spaces(kb_a.kb_id)
        assert {item["space_id"] for item in spaces} == {space_a.id, space_b.id}
        assert {item["name"] for item in spaces} == {"空间甲", "空间乙"}

        await bindings.unbind_space_kb(space_a.id, kb_b.kb_id)
        await bindings.unbind_space_kb(space_a.id, kb_b.kb_id)  # 幂等
        assert [view["kb_id"] for view in await bindings.list_space_kbs(space_a.id)] == [
            kb_a.kb_id
        ]


async def test_bind_rejects_default_space_and_missing_kb(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        bindings = stack.service.bindings
        kb = await stack.service.create_kb("库")
        default_space_id = _insert_default_space(stack.platform_db)

        with pytest.raises(KbError) as default_exc:
            await bindings.bind_space_kb(default_space_id, kb.kb_id)
        assert default_exc.value.code == SPACE_KB_DEFAULT_SPACE_FORBIDDEN

        space = stack.spaces.create_space("普通空间")
        with pytest.raises(KbError) as missing_kb:
            await bindings.bind_space_kb(space.id, "no-such-kb")
        assert missing_kb.value.code == SPACE_KB_NOT_FOUND

        with pytest.raises(KbError) as missing_kb_spaces:
            await bindings.list_kb_spaces("no-such-kb")
        assert missing_kb_spaces.value.code == KB_NOT_FOUND

        with pytest.raises(LookupError):
            await bindings.bind_space_kb("no-such-space", kb.kb_id)


async def test_session_attachment_set_get_and_cascade_on_kb_delete(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        bindings = stack.service.bindings
        kb_a = await stack.service.create_kb("甲库")
        kb_b = await stack.service.create_kb("乙库")
        agent_id, session_id = await _make_session(stack.app, "attach")

        assert await bindings.get_session_kb_ids(session_id) == []
        assert await bindings.set_session_kb_ids(
            session_id, [kb_a.kb_id, kb_b.kb_id, kb_a.kb_id]
        ) == [kb_a.kb_id, kb_b.kb_id]
        assert await bindings.get_session_kb_ids(session_id) == [
            kb_a.kb_id,
            kb_b.kb_id,
        ]
        record = await stack.storage.get_session(ACCOUNT, agent_id, session_id)
        assert record is not None
        assert record.config.knowledge_config is not None
        assert record.config.knowledge_config.knowledge_base_ids == [
            kb_a.kb_id,
            kb_b.kb_id,
        ]

        with pytest.raises(KbError) as missing:
            await bindings.set_session_kb_ids(session_id, [kb_a.kb_id, "missing"])
        assert missing.value.code == SESSION_KB_NOT_FOUND
        # 失败不改变既有挂接
        assert await bindings.get_session_kb_ids(session_id) == [
            kb_a.kb_id,
            kb_b.kb_id,
        ]

        # 删库级联清理空间绑定与会话挂接，不影响其它库与绑定
        space = stack.spaces.create_space("空间")
        await bindings.bind_space_kb(space.id, kb_a.kb_id)
        await bindings.bind_space_kb(space.id, kb_b.kb_id)
        await stack.service.delete_kb(kb_a.kb_id, confirm=True)
        assert await bindings.get_session_kb_ids(session_id) == [kb_b.kb_id]
        assert [view["kb_id"] for view in await bindings.list_space_kbs(space.id)] == [
            kb_b.kb_id
        ]
        assert stack.service.store.list_kb_space_ids(kb_a.kb_id) == []

        with pytest.raises(LookupError):
            await bindings.get_session_kb_ids("no-such-session")


async def test_binding_endpoints_contract_and_error_codes(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        kb = await stack.service.create_kb("端点库")
        space = stack.spaces.create_space("端点空间")
        default_id = _insert_default_space(stack.platform_db)
        app = FastAPI()
        app.include_router(build_kb_bindings_router(stack.service))
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://kernel",
            trust_env=False,
        ) as client:
            empty = await client.get(f"/v1/spaces/{space.id}/kbs")
            assert empty.status_code == 200
            assert empty.json() == {"kbs": []}

            bound = await client.post(
                f"/v1/spaces/{space.id}/kbs", json={"kb_id": kb.kb_id}
            )
            assert bound.status_code == 200, bound.text
            assert bound.json() == {"space_id": space.id, "kb_id": kb.kb_id}
            again = await client.post(
                f"/v1/spaces/{space.id}/kbs", json={"kb_id": kb.kb_id}
            )
            assert again.status_code == 200, "重复绑定幂等"

            listed = await client.get(f"/v1/spaces/{space.id}/kbs")
            assert listed.json()["kbs"] == [
                {"kb_id": kb.kb_id, "name": "端点库", "doc_count": 0}
            ]
            spaces = await client.get(f"/v1/kb/{kb.kb_id}/spaces")
            assert spaces.status_code == 200
            assert spaces.json() == {
                "spaces": [{"space_id": space.id, "name": "端点空间"}]
            }

            default_reject = await client.post(
                f"/v1/spaces/{default_id}/kbs", json={"kb_id": kb.kb_id}
            )
            assert default_reject.status_code == 409
            assert (
                default_reject.json()["detail"]["code"]
                == SPACE_KB_DEFAULT_SPACE_FORBIDDEN
            )
            missing_kb = await client.post(
                f"/v1/spaces/{space.id}/kbs", json={"kb_id": "missing"}
            )
            assert missing_kb.status_code == 404
            assert missing_kb.json()["detail"]["code"] == SPACE_KB_NOT_FOUND
            missing_space = await client.get("/v1/spaces/no-such/kbs")
            assert missing_space.status_code == 404
            missing_kb_spaces = await client.get("/v1/kb/missing/spaces")
            assert missing_kb_spaces.status_code == 404
            assert missing_kb_spaces.json()["detail"]["code"] == KB_NOT_FOUND

            removed = await client.request(
                "DELETE",
                f"/v1/spaces/{space.id}/kbs",
                json={"kb_id": kb.kb_id},
            )
            assert removed.status_code == 200
            assert (await client.get(f"/v1/spaces/{space.id}/kbs")).json() == {
                "kbs": []
            }

            agent_id, session_id = await _make_session(stack.app, "endpoint-session")
            initial = await client.get(
                f"/v1/sessions/{session_id}/knowledge-bases"
            )
            assert initial.status_code == 200
            assert initial.json() == {"kb_ids": []}
            rejected = await client.put(
                f"/v1/sessions/{session_id}/knowledge-bases",
                json={"kb_ids": [kb.kb_id, "missing"]},
            )
            assert rejected.status_code == 404
            assert rejected.json()["detail"]["code"] == SESSION_KB_NOT_FOUND
            saved = await client.put(
                f"/v1/sessions/{session_id}/knowledge-bases",
                json={"kb_ids": [kb.kb_id, kb.kb_id]},
            )
            assert saved.status_code == 200, saved.text
            assert saved.json() == {"kb_ids": [kb.kb_id]}
            record = await stack.storage.get_session(ACCOUNT, agent_id, session_id)
            assert record is not None
            assert record.config.knowledge_config is not None
            assert record.config.knowledge_config.knowledge_base_ids == [kb.kb_id]
            read_back = await client.get(
                f"/v1/sessions/{session_id}/knowledge-bases"
            )
            assert read_back.json() == {"kb_ids": [kb.kb_id]}


async def test_session_attach_lookup_uses_direct_get_session_without_full_scan(
    tmp_path: Path, cloud: FakeCloud, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        kb = await stack.service.create_kb("直查库")
        _agent_id, session_id = await _make_session(stack.app, "direct")

        async def _no_scan(_user_id: str) -> list[object]:
            raise AssertionError("会话挂接读写不应全量扫描 agent/session")

        monkeypatch.setattr(stack.storage, "list_agents", _no_scan)
        assert await stack.service.bindings.set_session_kb_ids(
            session_id, [kb.kb_id]
        ) == [kb.kb_id]
        assert await stack.service.bindings.get_session_kb_ids(session_id) == [
            kb.kb_id
        ]


async def test_org_space_binding_allowed_and_listed(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        bindings = stack.service.bindings
        kb = await stack.service.create_kb("组织库")
        org_space_id = "orgspace00001"
        with sqlite3.connect(stack.platform_db) as conn:
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute(
                "INSERT INTO business_space"
                " (id, owner_type, owner_id, name, kind, default_session_id, status,"
                "  folder_limit, cloud_version, synced_at, created_at, updated_at)"
                " VALUES (?, 'organization', 'org-1', '组织空间', 'normal', NULL,"
                " 'active', 16, 3, '2026-12-27T00:00:00+00:00', 't', 't')",
                (org_space_id,),
            )
        await bindings.bind_space_kb(org_space_id, kb.kb_id)
        views = await bindings.list_space_kbs(org_space_id)
        assert [view["kb_id"] for view in views] == [kb.kb_id]
        spaces = await bindings.list_kb_spaces(kb.kb_id)
        assert {"space_id": org_space_id, "name": "组织空间"} in spaces
