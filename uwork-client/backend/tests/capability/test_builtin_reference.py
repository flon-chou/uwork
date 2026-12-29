"""G1 内置技能引用面单源判据（§3.12.4/§3.19.1/§3.20.2）。

内置技能不写安装记录、不占固定目录；引用目录与 `/v1/capabilities` 读面
同源纳入 `builtin_skill_sources()`，组织空间套既有组织批准门并记策略排除。
"""

from __future__ import annotations

import asyncio
import sqlite3
import uuid
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.api.chat import build_chat_router
from uwork_kernel.api.installer import build_installer_router
from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.builtin_skills import (
    builtin_content_digest,
    builtin_skill_id,
    builtin_skill_sources,
)
from uwork_kernel.capability.references import (
    CapabilityPart,
    ReferenceDirectory,
    ReferenceError,
)
from uwork_kernel.capability.state import CapabilityStateStore
from uwork_kernel.platform.db import init_databases

ACCOUNT = "qz4m2xk7ab3c"
ORG_SPACE = "orgspace0001"
CREATOR = "plugin-creator"


@pytest.fixture
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    account_dir = root / "accounts" / ACCOUNT
    init_databases(account_dir)
    return SimpleNamespace(
        root=root,
        account_dir=account_dir,
        state=CapabilityStateStore(account_dir / "platform.db"),
        tmp=tmp_path,
    )


def _directory(
    env: SimpleNamespace,
    *,
    org: dict[str, object] | None = None,
    space_id: str | None = None,
) -> ReferenceDirectory:
    return ReferenceDirectory(
        AssemblyInput(env.root, env.account_dir, state=env.state, space_id=space_id),
        org_fetch=lambda token: org if org is not None else {},
        token=lambda: "t",
        secrets=lambda ref: "",
        stdio_injectable=False,
    )


def _seed_space(
    db: Path,
    space_id: str,
    *,
    owner_type: str = "organization",
    owner_id: str = "o",
) -> None:
    with sqlite3.connect(db) as conn:
        conn.execute(
            "INSERT INTO business_space (id, owner_type, owner_id, name, kind,"
            " default_session_id, status, folder_limit, cloud_version, synced_at,"
            " created_at, updated_at) VALUES (?, ?, ?, ?, 'normal', NULL, 'active',"
            " 16, 1, '2026-12-28T00:00:00+00:00', '2026-12-28T00:00:00+00:00',"
            " '2026-12-28T00:00:00+00:00')",
            (space_id, owner_type, owner_id, f"space-{space_id}"),
        )
        conn.commit()


def _creator_source() -> Any:
    return next(source for source in builtin_skill_sources() if source.name == CREATOR)


def test_builtin_skill_in_reference_directory(env: SimpleNamespace) -> None:
    """个人空间引用目录含 plugin-creator（origin=builtin，selectable），不伪造安装记录。"""
    directory = _directory(env)
    entries = directory.resolve({})
    cid = builtin_skill_id(CREATOR)
    ref = entries[cid]
    source = _creator_source()

    assert ref.capability_id == cid
    assert ref.kind == "skill"
    assert ref.directory == source.directory
    assert ref.view["kind"] == "skill"
    assert ref.view["origin"] == "builtin"
    assert ref.view["selectable"] is True
    assert ref.view["display_name"] == CREATOR
    assert ref.view["summary"] != ""
    assert ref.archive_sha256 == builtin_content_digest(source.directory)
    assert ref.components == []

    snapshots = asyncio.run(directory.validate([
        CapabilityPart(type="capability", capability_id=cid, kind="skill"),
    ]))
    assert snapshots[0]["origin"] == "builtin"
    assert snapshots[0]["selectable"] is True

    with sqlite3.connect(env.account_dir / "platform.db") as conn:
        rows = conn.execute(
            "SELECT 1 FROM business_capability_install WHERE capability_id=?", (cid,)
        ).fetchall()
    assert rows == []
    assert not (env.root / "capabilities" / "skills" / cid).exists()


def test_disabled_builtin_hidden_from_reference_directory(env: SimpleNamespace) -> None:
    """本机启停套用到内置技能引用：停用行隐藏候选。"""
    directory = _directory(env)
    cid = builtin_skill_id(CREATOR)
    env.state.set_enabled(cid, False)
    assert cid not in directory.resolve({})


def test_builtin_skill_org_space_excluded(env: SimpleNamespace) -> None:
    """组织空间禁用自定义能力：内置技能不进引用目录且显式引用拒 POLICY_DENIED。"""
    _seed_space(env.account_dir / "platform.db", ORG_SPACE)
    policy: dict[str, object] = {
        "organization": {"id": "o", "status": "active"},
        "custom_capability_disabled": 1,
    }
    directory = _directory(env, org=policy, space_id=ORG_SPACE)
    cid = builtin_skill_id(CREATOR)

    entries = directory.resolve(policy, space_id=ORG_SPACE)
    assert cid not in entries
    assert cid in directory.policy_excluded

    with pytest.raises(ReferenceError) as exc:
        asyncio.run(directory.validate(
            [CapabilityPart(type="capability", capability_id=cid, kind="skill")],
            space_id=ORG_SPACE,
        ))
    assert exc.value.code == "CAPABILITY_POLICY_DENIED"

    personal_directory = _directory(env, org=policy)
    personal = personal_directory.resolve(policy)
    assert cid in personal
    assert personal_directory.policy_excluded == set()


def test_capabilities_endpoint_includes_builtin(env: SimpleNamespace) -> None:
    """GET /v1/capabilities 读面同源纳入内置技能只读行（不写安装记录）。"""
    app = FastAPI()
    app.include_router(build_installer_router(
        env.root, account_dir=env.account_dir, state=env.state,
    ))
    response = TestClient(app).get("/v1/capabilities")
    assert response.status_code == 200, response.text
    rows = {row["capability_id"]: row for row in response.json()["capabilities"]}
    cid = builtin_skill_id(CREATOR)
    row = rows[cid]

    assert row["kind"] == "skill"
    assert row["origin"] == "builtin"
    assert row["enabled"] is True
    assert row["status"] == "installed"
    assert row["display_name"] == CREATOR
    assert row["summary"] != ""
    assert row["directory"] == ""
    assert row["references"] == []
    with sqlite3.connect(env.account_dir / "platform.db") as conn:
        rows_in_db = conn.execute(
            "SELECT 1 FROM business_capability_install WHERE capability_id=?", (cid,)
        ).fetchall()
    assert rows_in_db == []


def test_slash_skill_candidate_includes_creator(env: SimpleNamespace) -> None:
    """引用目录下发技能类候选含 plugin-creator（slash 技能选择可见）。"""
    directory = _directory(env)
    app = FastAPI()
    app.include_router(build_chat_router(
        account_id=ACCOUNT,
        db_path=env.account_dir / "platform.db",
        official=object(),
        spaces=SimpleNamespace(),
        models=object(),
        references=directory,
    ))
    owner_id = str(uuid.uuid4())
    response = TestClient(app).get(
        f"/v1/capabilities/references?owner_type=draft&owner_id={owner_id}"
    )
    assert response.status_code == 200, response.text
    capabilities = response.json()["capabilities"]
    creator = next(c for c in capabilities if c["capability_id"] == builtin_skill_id(CREATOR))
    assert creator["kind"] == "skill"
    assert creator["origin"] == "builtin"
    assert creator["display_name"] == CREATOR
    assert creator["selectable"] is True
