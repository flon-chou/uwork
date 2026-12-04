"""附件编辑内容通道判据（2026-12-04 附件整改；设计 §13.8）。

覆盖：已消费 edit grant 读全文；外部改动后打开编辑仍可用（edit 消费免身份
stale 门，读返回磁盘当前内容与当前身份）；编辑期间外部改动→保存 409 冲突；
写回原子替换＋file_identity 重算且附件行保持同一 ID；未消费/错 nonce→
``ATTACHMENT_GRANT_REPLAY``；非 text/*→``ATTACHMENT_PREVIEW_UNSUPPORTED``；
hard deny 消费后重验；路由 GET/PUT 形状与错误映射（冲突 409、校验 422）。
"""

from __future__ import annotations

import secrets
from pathlib import Path
from typing import Any

import httpx
import pytest
from agentscope.permission import PermissionBehavior
from fastapi import FastAPI

from uwork_kernel import attachment_content
from uwork_kernel.attachment_router import build_attachment_router
from uwork_kernel.attachment_service import (
    AttachmentService,
    AttachmentServiceError,
    PolicyDecision,
)
from uwork_kernel.db import ensure_chat_schema

ACCOUNT = "acc"


class FlipPolicy:
    """可切换 hard deny 的策略桩（验证消费后重验）。"""

    def __init__(self) -> None:
        self.deny = False

    def classify(self, path: str, *, operation: str) -> PolicyDecision:
        behavior = PermissionBehavior.DENY if self.deny else PermissionBehavior.ALLOW
        return PolicyDecision(behavior, "flip")

    def hard_denied(self, path: str) -> bool:
        return self.deny

    def version(self) -> int:
        return 1

    def normalize_network_url(self, url: str) -> str:
        return url


def _service(tmp_path: Path, **kwargs: Any) -> AttachmentService:
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    return AttachmentService(db_path=db, account_id=ACCOUNT, **kwargs)


async def _consumed_edit(service: AttachmentService, attachment_id: str) -> tuple[str, str]:
    """签发并消费 edit grant，返回 (grant_id, nonce)。"""
    nonce = secrets.token_urlsafe(32)
    issued = await service.issue_grant(attachment_id, "edit", nonce)
    assert issued.grant_id
    consumed = await service.consume_grant(issued.grant_id, nonce)
    assert consumed.ok is True
    return issued.grant_id, nonce


async def test_read_content_returns_full_text_and_identity(tmp_path: Path) -> None:
    service = _service(tmp_path)
    target = tmp_path / "doc.md"
    body = "# 标题\n正文段落。\n" * 200
    target.write_text(body, encoding="utf-8")
    outcome = await service.register(("session", "s1"), str(target), "dev")
    assert outcome.attachment is not None
    record = outcome.attachment
    grant_id, nonce = await _consumed_edit(service, record.attachment_id)

    view = await attachment_content.read_content(
        service, record.attachment_id, grant_id, nonce=nonce
    )

    assert view["content"] == body
    assert view["mime"] == "text/markdown"
    assert view["size"] == len(body.encode("utf-8"))
    assert view["file_identity"] == record.file_identity


async def test_edit_open_after_external_change_returns_current_content(
    tmp_path: Path,
) -> None:
    """打开编辑前文件被外部改动：edit 消费免身份 stale 门，读返回当前内容与身份。"""
    service = _service(tmp_path)
    target = tmp_path / "doc.md"
    target.write_text("old", encoding="utf-8")
    outcome = await service.register(("session", "s1"), str(target), "dev")
    assert outcome.attachment is not None
    record = outcome.attachment

    target.write_text("外部改动后的内容", encoding="utf-8")
    grant_id, nonce = await _consumed_edit(service, record.attachment_id)
    view = await attachment_content.read_content(
        service, record.attachment_id, grant_id, nonce=nonce
    )

    assert view["content"] == "外部改动后的内容"
    assert view["file_identity"] != record.file_identity
    assert view["size"] == len("外部改动后的内容".encode())


async def test_save_conflict_when_file_changes_during_edit(tmp_path: Path) -> None:
    """编辑期间外部改动：保存以 base_identity（打开时的当前身份）比对＝冲突不覆盖。"""
    service = _service(tmp_path)
    target = tmp_path / "doc.md"
    target.write_text("old", encoding="utf-8")
    outcome = await service.register(("session", "s1"), str(target), "dev")
    assert outcome.attachment is not None
    record = outcome.attachment
    grant_id, nonce = await _consumed_edit(service, record.attachment_id)
    opened = await attachment_content.read_content(
        service, record.attachment_id, grant_id, nonce=nonce
    )

    target.write_text("编辑期间被外部改动", encoding="utf-8")
    with pytest.raises(AttachmentServiceError) as exc:
        await attachment_content.write_content(
            service,
            record.attachment_id,
            grant_id,
            "用户编辑内容",
            base_identity=opened["file_identity"],
            nonce=nonce,
        )
    assert exc.value.code == "ATTACHMENT_EDIT_CONFLICT"
    assert target.read_text(encoding="utf-8") == "编辑期间被外部改动"  # 不静默覆盖


async def test_write_content_conflict_on_external_change(tmp_path: Path) -> None:
    service = _service(tmp_path)
    target = tmp_path / "doc.md"
    target.write_text("old", encoding="utf-8")
    outcome = await service.register(("session", "s1"), str(target), "dev")
    assert outcome.attachment is not None
    record = outcome.attachment
    grant_id, nonce = await _consumed_edit(service, record.attachment_id)

    target.write_text("external", encoding="utf-8")
    with pytest.raises(AttachmentServiceError) as exc:
        await attachment_content.write_content(
            service,
            record.attachment_id,
            grant_id,
            "new",
            base_identity=record.file_identity,
            nonce=nonce,
        )
    assert exc.value.code == "ATTACHMENT_EDIT_CONFLICT"
    assert target.read_text(encoding="utf-8") == "external"  # 不静默覆盖


async def test_write_content_replaces_file_and_refreshes_identity(tmp_path: Path) -> None:
    service = _service(tmp_path)
    target = tmp_path / "doc.txt"
    target.write_text("old", encoding="utf-8")
    outcome = await service.register(("session", "s1"), str(target), "dev")
    assert outcome.attachment is not None
    record = outcome.attachment
    grant_id, nonce = await _consumed_edit(service, record.attachment_id)

    saved = await attachment_content.write_content(
        service,
        record.attachment_id,
        grant_id,
        "新内容",
        base_identity=record.file_identity,
        nonce=nonce,
    )

    assert target.read_text(encoding="utf-8") == "新内容"
    assert saved["size"] == len("新内容".encode())
    assert saved["file_identity"] != record.file_identity
    stored = service.get(record.attachment_id)  # 同一附件行，身份/大小已刷新
    assert stored is not None
    assert stored.file_identity == saved["file_identity"]
    assert stored.size == saved["size"]
    reread = await attachment_content.read_content(
        service, record.attachment_id, grant_id, nonce=nonce
    )
    assert reread["content"] == "新内容"
    assert reread["file_identity"] == saved["file_identity"]

    with pytest.raises(AttachmentServiceError) as stale_base:  # 旧身份再写＝冲突
        await attachment_content.write_content(
            service,
            record.attachment_id,
            grant_id,
            "again",
            base_identity=record.file_identity,
            nonce=nonce,
        )
    assert stale_base.value.code == "ATTACHMENT_EDIT_CONFLICT"


async def test_content_requires_consumed_edit_grant(tmp_path: Path) -> None:
    service = _service(tmp_path)
    target = tmp_path / "doc.txt"
    target.write_text("x", encoding="utf-8")
    outcome = await service.register(("session", "s1"), str(target), "dev")
    assert outcome.attachment is not None
    record = outcome.attachment
    nonce = secrets.token_urlsafe(32)
    issued = await service.issue_grant(record.attachment_id, "edit", nonce)
    assert issued.grant_id

    with pytest.raises(AttachmentServiceError) as unconsumed:
        await attachment_content.read_content(
            service, record.attachment_id, issued.grant_id, nonce=nonce
        )
    assert unconsumed.value.code == "ATTACHMENT_GRANT_REPLAY"

    assert (await service.consume_grant(issued.grant_id, nonce)).ok is True
    with pytest.raises(AttachmentServiceError) as wrong_nonce:
        await attachment_content.read_content(
            service, record.attachment_id, issued.grant_id, nonce="other"
        )
    assert wrong_nonce.value.code == "ATTACHMENT_GRANT_REPLAY"

    preview_nonce = secrets.token_urlsafe(32)
    preview = await service.issue_grant(record.attachment_id, "preview", preview_nonce)
    assert (await service.consume_grant(preview.grant_id, preview_nonce)).ok is True
    with pytest.raises(AttachmentServiceError) as wrong_kind:
        await attachment_content.read_content(
            service, record.attachment_id, preview.grant_id, nonce=preview_nonce
        )
    assert wrong_kind.value.code == "ATTACHMENT_STALE"


async def test_content_rejects_non_text_mime(tmp_path: Path) -> None:
    service = _service(tmp_path)
    blob = tmp_path / "pic.png"
    blob.write_bytes(b"\x89PNG\r\n\x1a\n")
    outcome = await service.register(("session", "s1"), str(blob), "dev")
    assert outcome.attachment is not None
    record = outcome.attachment
    grant_id, nonce = await _consumed_edit(service, record.attachment_id)

    with pytest.raises(AttachmentServiceError) as read_exc:
        await attachment_content.read_content(
            service, record.attachment_id, grant_id, nonce=nonce
        )
    assert read_exc.value.code == "ATTACHMENT_PREVIEW_UNSUPPORTED"
    with pytest.raises(AttachmentServiceError) as write_exc:
        await attachment_content.write_content(
            service,
            record.attachment_id,
            grant_id,
            "text",
            base_identity=record.file_identity,
            nonce=nonce,
        )
    assert write_exc.value.code == "ATTACHMENT_PREVIEW_UNSUPPORTED"


async def test_edit_consume_still_rejects_hard_deny(tmp_path: Path) -> None:
    """edit 免身份门但 hard deny 仍在消费时重验。"""
    policy = FlipPolicy()
    service = _service(tmp_path, policy=policy)
    target = tmp_path / "doc.txt"
    target.write_text("x", encoding="utf-8")
    outcome = await service.register(("session", "s1"), str(target), "dev")
    assert outcome.attachment is not None
    nonce = secrets.token_urlsafe(32)
    issued = await service.issue_grant(outcome.attachment.attachment_id, "edit", nonce)
    assert issued.grant_id

    policy.deny = True
    consumed = await service.consume_grant(issued.grant_id, nonce)
    assert consumed.ok is False
    assert consumed.code == "ATTACHMENT_DENIED"


async def test_hard_deny_revalidated_after_grant_consumed(tmp_path: Path) -> None:
    policy = FlipPolicy()
    service = _service(tmp_path, policy=policy)
    target = tmp_path / "doc.txt"
    target.write_text("x", encoding="utf-8")
    outcome = await service.register(("session", "s1"), str(target), "dev")
    assert outcome.attachment is not None
    record = outcome.attachment
    grant_id, nonce = await _consumed_edit(service, record.attachment_id)

    policy.deny = True
    with pytest.raises(AttachmentServiceError) as exc:
        await attachment_content.read_content(
            service, record.attachment_id, grant_id, nonce=nonce
        )
    assert exc.value.code == "ATTACHMENT_DENIED"


@pytest.fixture()
def api_client(tmp_path: Path) -> Any:
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    app = FastAPI()
    app.include_router(
        build_attachment_router(
            account_id=ACCOUNT, db_path=db, execution_root=tmp_path
        )
    )
    transport = httpx.ASGITransport(app=app)
    client = httpx.AsyncClient(transport=transport, base_url="http://kernel", trust_env=False)
    return tmp_path, client


async def test_router_content_get_put_and_conflict_mapping(api_client: Any) -> None:
    tmp_path, client = api_client
    target = tmp_path / "doc.md"
    target.write_text("old", encoding="utf-8")
    created = await client.post(
        "/v1/chat/attachments",
        json={"owner_type": "draft", "owner_id": "d-1",
              "path": str(target), "device_id": "device-1"},
    )
    assert created.status_code == 200, created.text
    attachment = created.json()["attachment"]
    attachment_id = attachment["attachment_id"]

    nonce = secrets.token_urlsafe(32)
    issued = await client.post(
        f"/v1/chat/attachments/{attachment_id}/grants",
        json={"operation": "edit", "nonce": nonce},
    )
    assert issued.status_code == 200, issued.text
    grant_id = issued.json()["grant_id"]
    consumed = await client.post(
        f"/v1/chat/attachments/{attachment_id}/grants/consume",
        json={"grant_id": grant_id, "nonce": nonce},
    )
    assert consumed.status_code == 200

    read = await client.get(
        f"/v1/chat/attachments/{attachment_id}/content",
        params={"grant_id": grant_id, "nonce": nonce},
    )
    assert read.status_code == 200, read.text
    assert read.json()["content"] == "old"
    assert read.json()["file_identity"] == attachment["file_identity"]

    saved = await client.put(
        f"/v1/chat/attachments/{attachment_id}/content",
        json={"grant_id": grant_id, "nonce": nonce, "content": "新",
              "base_identity": attachment["file_identity"]},
    )
    assert saved.status_code == 200, saved.text
    assert target.read_text(encoding="utf-8") == "新"
    new_identity = saved.json()["file_identity"]

    conflict = await client.put(
        f"/v1/chat/attachments/{attachment_id}/content",
        json={"grant_id": grant_id, "nonce": nonce, "content": "again",
              "base_identity": attachment["file_identity"]},
    )
    assert conflict.status_code == 409
    assert conflict.json()["detail"]["code"] == "ATTACHMENT_EDIT_CONFLICT"

    stale = await client.get(
        f"/v1/chat/attachments/{attachment_id}/content",
        params={"grant_id": "missing-grant", "nonce": nonce},
    )
    assert stale.status_code == 422
    assert stale.json()["detail"]["code"] == "ATTACHMENT_STALE"
    assert new_identity != attachment["file_identity"]


async def test_router_put_content_validation_maps_422(api_client: Any) -> None:
    tmp_path, client = api_client
    target = tmp_path / "doc.txt"
    target.write_text("x", encoding="utf-8")
    created = await client.post(
        "/v1/chat/attachments",
        json={"owner_type": "draft", "owner_id": "d-1",
              "path": str(target), "device_id": "device-1"},
    )
    attachment_id = created.json()["attachment"]["attachment_id"]

    invalid = await client.put(
        f"/v1/chat/attachments/{attachment_id}/content",
        json={"grant_id": "g", "nonce": "n"},  # 缺 content/base_identity
    )
    assert invalid.status_code == 422
    assert "WriteContentRequest" in invalid.json()["detail"]["message"]