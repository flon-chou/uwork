"""会话归档、侧栏过滤与恢复判据。"""

from __future__ import annotations

from pathlib import Path

import httpx
import pytest

import uwork_kernel.model.custom as custom_models
from uwork_kernel.assembly.app import build_app
from uwork_kernel.platform.identity import sign_ticket
from uwork_kernel.space.manager import SpaceWorkspaceManager

SECRET = b"session-archive-secret-0123456789ab"
ACCOUNT = "qz4m2xk7ab3c"
DEVICE_ID = "spacesdev0001"
WORKSPACE_ID = "uwdraft_archive-task"


async def test_session_archive_and_restore(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    monkeypatch.setattr(custom_models, "_STORE", None)
    monkeypatch.setattr(custom_models, "_SECRETS", None)
    app = build_app(
        tmp_path / "data-root",
        secret=SECRET,
        server_url="http://127.0.0.1:1",
        account_id=ACCOUNT,
    )
    headers = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://kernel",
            headers=headers,
            trust_env=False,
        ) as client:
            device = await client.post(
                "/v1/device/identity",
                json={
                    "account_id": ACCOUNT,
                    "device_id": DEVICE_ID,
                    "public_key_fingerprint": "ab" * 32,
                },
            )
            assert device.status_code == 200, device.text
            space = await client.post("/v1/spaces", json={"name": "归档空间"})
            assert space.status_code == 200, space.text
            space_id = space.json()["id"]
            agent = await client.post("/agent/", json={"name": "archive-agent"})
            assert agent.status_code == 201, agent.text
            session = await client.post(
                "/sessions/",
                json={
                    "agent_id": agent.json()["agent_id"],
                    "name": "任务",
                    "workspace_id": WORKSPACE_ID,
                },
            )
            assert session.status_code == 201, session.text
            session_id = session.json()["session_id"]
            spaces = SpaceWorkspaceManager(
                tmp_path / "data-root" / "accounts" / ACCOUNT
            )
            prepared = spaces.prepare_session_binding(
                space_id, owner_key=WORKSPACE_ID, workspace_id=WORKSPACE_ID
            )
            spaces.bind_prepared(session_id, prepared)

            archived = await client.post(f"/v1/sessions/{session_id}/archive")
            assert archived.status_code == 204, archived.text
            bindings = await client.get("/v1/sessions/bindings")
            assert bindings.status_code == 200, bindings.text
            assert session_id not in {
                row["session_id"] for row in bindings.json()["bindings"]
            }
            listed = await client.get("/v1/sessions/archived")
            assert listed.status_code == 200, listed.text
            rows = listed.json()["archived"]
            assert len(rows) == 1
            assert rows[0]["session_id"] == session_id
            assert rows[0]["space_id"] == space_id
            assert rows[0]["archived_at"]

            restored = await client.post(f"/v1/sessions/{session_id}/unarchive")
            assert restored.status_code == 204, restored.text
            bindings = await client.get("/v1/sessions/bindings")
            assert bindings.status_code == 200, bindings.text
            assert session_id in {
                row["session_id"] for row in bindings.json()["bindings"]
            }
            listed = await client.get("/v1/sessions/archived")
            assert listed.status_code == 200, listed.text
            assert listed.json()["archived"] == []


async def test_session_archive_emits_session_end_hook(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """归档触发 SessionEnd(reason=archive)，恢复归档不触发（§3.20.8）。"""
    import json

    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    monkeypatch.setattr(custom_models, "_STORE", None)
    monkeypatch.setattr(custom_models, "_SECRETS", None)
    account_dir = tmp_path / "data-root" / "accounts" / ACCOUNT
    hooks_file = account_dir / "hooks" / "hooks.json"
    hooks_file.parent.mkdir(parents=True, exist_ok=True)
    hooks_file.write_text(json.dumps({"hooks": {"SessionEnd": [{"hooks": [{
        "type": "command",
        "command": (
            'input=$(cat)\n'
            'printf \'%s\\n\' "$input" >> "$HOOK_DATA/events.log"\n'
        ),
    }]}]}}, ensure_ascii=False), encoding="utf-8")
    app = build_app(
        tmp_path / "data-root",
        secret=SECRET,
        server_url="http://127.0.0.1:1",
        account_id=ACCOUNT,
    )
    headers = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://kernel",
            headers=headers,
            trust_env=False,
        ) as client:
            await client.post("/v1/device/identity", json={
                "account_id": ACCOUNT,
                "device_id": DEVICE_ID,
                "public_key_fingerprint": "ab" * 32,
            })
            space = await client.post("/v1/spaces", json={"name": "归档空间"})
            space_id = space.json()["id"]
            agent = await client.post("/agent/", json={"name": "archive-agent"})
            session = await client.post("/sessions/", json={
                "agent_id": agent.json()["agent_id"],
                "name": "任务",
                "workspace_id": WORKSPACE_ID,
            })
            session_id = session.json()["session_id"]
            spaces = SpaceWorkspaceManager(account_dir)
            prepared = spaces.prepare_session_binding(
                space_id, owner_key=WORKSPACE_ID, workspace_id=WORKSPACE_ID
            )
            spaces.bind_prepared(session_id, prepared)
            archived = await client.post(f"/v1/sessions/{session_id}/archive")
            assert archived.status_code == 204, archived.text
            log = account_dir / "hook-data" / "events.log"
            events = [
                json.loads(line)
                for line in log.read_text(encoding="utf-8").splitlines()
            ]
            assert [
                (item["hook_event_name"], item["session_id"], item["reason"])
                for item in events
            ] == [("SessionEnd", session_id, "archive")]
            restored = await client.post(f"/v1/sessions/{session_id}/unarchive")
            assert restored.status_code == 204, restored.text
            assert len(log.read_text(encoding="utf-8").splitlines()) == 1
