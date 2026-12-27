"""工作区文件清单与空间文件登记判据（附件整改 W 泳道；设计 §13.7/§13.9）。

绑定空间根内逐层列目录（name/rel_path/is_dir/size/mime）；越界（``..``/绝对
路径/根外符号链接）与 hard deny 命中一律拒绝或过滤；space-file 登记由内核解根
后复用既有登记编排，响应不回传顶层 real_path。设备身份经真实登记通道写入。
"""

from __future__ import annotations

import os
import sqlite3
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI

from uwork_kernel.api.attachment import build_attachment_router
from uwork_kernel.api.spaces import build_spaces_router
from uwork_kernel.platform.db import init_databases
from uwork_kernel.platform.device import register_locally
from uwork_kernel.space.files import SPACE_FILE_OUT_OF_SCOPE
from uwork_kernel.space.manager import SpaceWorkspaceManager

ACCOUNT = "qz4m2xk7ab3c"
DEVICE_ID = "wfilesdev0001"


def _build_stack(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    data_root = tmp_path / "data-root"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = data_root / "accounts" / ACCOUNT
    init_databases(account_dir)
    register_locally(ACCOUNT, DEVICE_ID, "ab" * 32)
    manager = SpaceWorkspaceManager(account_dir)
    app = FastAPI()
    app.include_router(build_spaces_router(manager))
    class _Official:
        async def workspace_id_of(self, session_id: str) -> str:
            return f"ws-{session_id}"

    app.include_router(
        build_attachment_router(
            account_id=ACCOUNT,
            db_path=account_dir / "platform.db",
            spaces=manager,
            official=_Official(),
        )
    )
    client = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://kernel", trust_env=False
    )
    return SimpleNamespace(manager=manager, account_dir=account_dir, client=client)


def _seed_folder(tmp_path: Path) -> Path:
    """绑定文件夹素材：常规文件/子目录＋hard deny（.pem/.ssh）＋根外符号链接。"""
    folder = tmp_path / "材料库"
    (folder / "材料").mkdir(parents=True)
    (folder / "报告.txt").write_text("正文", encoding="utf-8")
    (folder / "材料" / "子文件.txt").write_text("子正文", encoding="utf-8")
    (folder / "证书.pem").write_text("key", encoding="utf-8")
    (folder / ".ssh").mkdir()
    (folder / ".ssh" / "id_rsa").write_text("secret", encoding="utf-8")
    outside = tmp_path / "根外"
    outside.mkdir()
    (outside / "外部.txt").write_text("外部", encoding="utf-8")
    os.symlink(outside, folder / "外部链接")
    return folder


@pytest.fixture()
async def stack(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    yield_stack = _build_stack(tmp_path, monkeypatch)
    yield yield_stack
    await yield_stack.client.aclose()


async def test_listing_returns_entries_and_filters_hard_deny_and_outside_links(
    stack: SimpleNamespace, tmp_path: Path
) -> None:
    folder = _seed_folder(tmp_path)
    space = stack.manager.create_with_folder("材料空间", str(folder))

    response = await stack.client.get(f"/v1/spaces/{space.id}/files")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["path"] == ""
    names = [entry["name"] for entry in body["entries"]]
    assert names == ["材料", "报告.txt"]  # 目录优先；.pem/.ssh/根外符号链接不呈现
    by_name = {entry["name"]: entry for entry in body["entries"]}
    assert by_name["材料"]["is_dir"] is True
    assert by_name["材料"]["rel_path"] == "材料"
    assert by_name["材料"]["size"] == 0
    report = by_name["报告.txt"]
    assert report["is_dir"] is False
    assert report["rel_path"] == "报告.txt"
    assert report["mime"] == "text/plain"
    assert report["size"] == len("正文".encode())

    nested = await stack.client.get(f"/v1/spaces/{space.id}/files", params={"path": "材料"})
    assert nested.status_code == 200, nested.text
    nested_body = nested.json()
    assert nested_body["path"] == "材料"
    assert [entry["rel_path"] for entry in nested_body["entries"]] == ["材料/子文件.txt"]


async def test_listing_rejects_traversal_absolute_and_hard_deny(
    stack: SimpleNamespace, tmp_path: Path
) -> None:
    folder = _seed_folder(tmp_path)
    space = stack.manager.create_with_folder("材料空间", str(folder))

    for bad in ("../", "材料/../..", "/etc", "C:\\Windows"):
        response = await stack.client.get(f"/v1/spaces/{space.id}/files", params={"path": bad})
        assert response.status_code == 422, (bad, response.text)
        assert response.json()["detail"]["code"] == SPACE_FILE_OUT_OF_SCOPE

    denied = await stack.client.get(f"/v1/spaces/{space.id}/files", params={"path": ".ssh"})
    assert denied.status_code == 422, denied.text
    assert denied.json()["detail"]["code"] == SPACE_FILE_OUT_OF_SCOPE

    missing = await stack.client.get(f"/v1/spaces/{space.id}/files", params={"path": "无此目录"})
    assert missing.status_code == 404

    unknown_space = await stack.client.get("/v1/spaces/zzzzzzzzzzzz/files")
    assert unknown_space.status_code == 404


async def test_unbound_space_lists_account_dir_as_empty_then_existing(
    stack: SimpleNamespace,
) -> None:
    space = stack.manager.create_space("无文件夹空间")
    empty = await stack.client.get(f"/v1/spaces/{space.id}/files")
    assert empty.status_code == 200, empty.text
    assert empty.json() == {"path": "", "entries": []}

    fallback = stack.account_dir / "spaces" / space.id
    fallback.mkdir(parents=True)
    (fallback / "便签.txt").write_text("x", encoding="utf-8")
    listed = await stack.client.get(f"/v1/spaces/{space.id}/files")
    assert listed.status_code == 200, listed.text
    assert [entry["name"] for entry in listed.json()["entries"]] == ["便签.txt"]


async def test_space_file_register_returns_attachment_view(
    stack: SimpleNamespace, tmp_path: Path
) -> None:
    folder = _seed_folder(tmp_path)
    space = stack.manager.create_with_folder("材料空间", str(folder))

    created = await stack.client.post(
        "/v1/chat/attachments/space-file",
        json={
            "owner_type": "draft",
            "owner_id": "draft-1",
            "space_id": space.id,
            "rel_path": "材料/子文件.txt",
        },
    )
    assert created.status_code == 200, created.text
    body = created.json()
    assert "real_path" not in body  # 顶层不回传绝对路径
    attachment = body["attachment"]
    assert attachment["name"] == "子文件.txt"
    assert attachment["status"] == "ready"
    assert attachment["mime"] == "text/plain"
    assert attachment["registration_origin"] == "tool"
    assert body["deduplicated"] is False

    # 工作区文件预览属本地引用，不计入本会话附件清单（仅 upload 来源可见）
    owner_list = await stack.client.get("/v1/chat/owners/draft/draft-1/attachments")
    assert owner_list.status_code == 200
    assert owner_list.json()["attachments"] == []


async def test_space_file_session_preview_allowed_and_hidden_from_owner_list(
    stack: SimpleNamespace, tmp_path: Path
) -> None:
    folder = _seed_folder(tmp_path)
    space = stack.manager.create_with_folder("材料空间", str(folder))
    prepared = stack.manager.prepare_session_binding(
        space.id, owner_key="draft-key", workspace_id="ws-s-1"
    )
    stack.manager.bind_prepared("s-1", prepared)

    created = await stack.client.post(
        "/v1/chat/attachments/space-file",
        json={
            "owner_type": "session",
            "owner_id": "s-1",
            "space_id": space.id,
            "rel_path": "材料/子文件.txt",
        },
    )
    assert created.status_code == 200, created.text
    attachment_id = created.json()["attachment"]["attachment_id"]

    nonce = "space-preview-nonce-1"
    issued = await stack.client.post(
        f"/v1/chat/attachments/{attachment_id}/grants",
        json={"operation": "preview", "nonce": nonce, "preview_session_id": "pv-1"},
    )
    assert issued.status_code == 200, issued.text
    consumed = await stack.client.post(
        f"/v1/chat/attachments/{attachment_id}/grants/consume",
        json={"grant_id": issued.json()["grant_id"], "nonce": nonce},
    )
    assert consumed.status_code == 200, consumed.text
    resolved = await stack.client.post(
        f"/v1/chat/attachments/{attachment_id}/preview/resolve",
        json={"preview_session_id": "pv-1"},
    )
    assert resolved.status_code == 200, resolved.text
    assert resolved.json()["real_path"].endswith("子文件.txt")

    listed = await stack.client.get("/v1/chat/owners/session/s-1/attachments")
    assert listed.status_code == 200
    assert listed.json()["attachments"] == []


async def test_space_file_register_rejects_bad_paths(
    stack: SimpleNamespace, tmp_path: Path
) -> None:
    folder = _seed_folder(tmp_path)
    space = stack.manager.create_with_folder("材料空间", str(folder))

    async def post(rel_path: str, space_id: str = space.id) -> httpx.Response:
        return await stack.client.post(
            "/v1/chat/attachments/space-file",
            json={
                "owner_type": "draft",
                "owner_id": "draft-1",
                "space_id": space_id,
                "rel_path": rel_path,
            },
        )

    traversal = await post("../根外/外部.txt")
    assert traversal.status_code == 422, traversal.text
    assert traversal.json()["detail"]["code"] == SPACE_FILE_OUT_OF_SCOPE

    outside_link = await post("外部链接/外部.txt")
    assert outside_link.status_code == 422, outside_link.text

    denied = await post("证书.pem")
    assert denied.status_code == 422, denied.text

    empty = await post("")
    assert empty.status_code == 422, empty.text

    missing = await post("无此文件.txt")
    assert missing.status_code == 404

    unknown_space = await post("材料/子文件.txt", space_id="zzzzzzzzzzzz")
    assert unknown_space.status_code == 404


async def test_space_file_register_requires_registered_device(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root = tmp_path / "data-root"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = data_root / "accounts" / ACCOUNT
    init_databases(account_dir)
    manager = SpaceWorkspaceManager(account_dir)
    with_sqlite = manager.account_dir / "platform.db"
    # 空间行与账号层空间目录直接落盘（设备未登记时产品面无创建通道，本用例只验登记前置门）
    with sqlite3.connect(with_sqlite) as conn:
        conn.execute(
            "INSERT INTO business_space"
            " (id, owner_type, owner_id, name, kind, default_session_id, status,"
            "  folder_limit, created_at, updated_at)"
            " VALUES ('spnodevice001', 'account', ?, '无设备空间', 'normal', NULL,"
            "  'active', 16, '2026-11-23T00:00:00+00:00', '2026-11-23T00:00:00+00:00')",
            (ACCOUNT,),
        )
        conn.commit()
    space_dir = account_dir / "spaces" / "spnodevice001"
    space_dir.mkdir(parents=True)
    (space_dir / "文件.txt").write_text("x", encoding="utf-8")

    app = FastAPI()
    app.include_router(
        build_attachment_router(
            account_id=ACCOUNT, db_path=with_sqlite, spaces=manager
        )
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://kernel", trust_env=False
    ) as client:
        response = await client.post(
            "/v1/chat/attachments/space-file",
            json={
                "owner_type": "draft",
                "owner_id": "draft-1",
                "space_id": "spnodevice001",
                "rel_path": "文件.txt",
            },
        )
    assert response.status_code == 409, response.text
    assert response.json()["detail"]["code"] == "SPACE_EXECUTION_ROOT_UNAVAILABLE"