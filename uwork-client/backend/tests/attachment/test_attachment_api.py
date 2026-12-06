"""附件登记、单次 grant、清理与审计判据（聊天窗口重设计 Task 7；设计 §13）。

上传即同意（2026-12-04 附件整改）：登记/重验只有 hard deny→denied、
身份/存在失败→stale、否则 ready 三态，无 ask_required。计划 Step 1 形状改述为
「根外登记即 ready」；preview_network URL 绑定与私网拒绝形保留。另覆盖：
50 项计数含 selected/validating、同 device+real_path 去重、hard deny .pem 不可
被 grant 覆盖、nonce 重放/文件替换/URL 替换三错误码、SSRF loopback/private/
link-local/逐跳、preview/system_open resolve 行与身份校验、cleanup_owner 不删
源文件、grant 审计入 business_audit_outbox（只含 grant_id/nonce_hash/operation/
result/target_url_hash）、附件路由端点错误映射与 v4 迁移。

DNS 判定用注入式假解析器（attachment_service._resolve_host），离线确定性；
不依赖真实网络。
"""

from __future__ import annotations

import secrets
import sqlite3
from pathlib import Path
from typing import Any

import httpx
import pytest
from agentscope.permission import PermissionBehavior
from fastapi import FastAPI

from uwork_kernel.api.attachment import build_attachment_router
from uwork_kernel.attachment import service as attachment_service
from uwork_kernel.attachment.service import (
    AttachmentService,
    PolicyDecision,
)
from uwork_kernel.attachment.store import AttachmentStore
from uwork_kernel.platform.db import ensure_chat_schema, tx_db
from uwork_kernel.session.store import ChatStore

ACCOUNT = "qz4m2xk7ab3c"

# 假 DNS 表：主机名 → 解析地址；未登记主机按解析失败拒绝（离线确定性）。
_FAKE_DNS: dict[str, list[str]] = {
    "example.com": ["93.184.216.34"],
    "localhost": ["127.0.0.1"],
    "private.example": ["10.0.0.5"],
    "linklocal.example": ["169.254.169.254"],
}


def _fake_resolve(host: str) -> list[str]:
    addresses = _FAKE_DNS.get(host)
    if addresses is None:
        raise OSError(f"解析失败：{host}")
    return addresses


@pytest.fixture(autouse=True)
def _deterministic_dns(monkeypatch: pytest.MonkeyPatch) -> None:

    monkeypatch.setattr(attachment_service, "_resolve_host", _fake_resolve)


class SwitchablePolicy:
    """用例内可切换判定/故障注入的策略桩（观察 checking 短暂态与终态迁移）。"""

    def __init__(self) -> None:
        self.behavior = PermissionBehavior.ALLOW
        self.explode = False

    def classify(self, path: str, *, operation: str) -> PolicyDecision:
        if self.explode:
            raise RuntimeError("策略判定失败")
        return PolicyDecision(self.behavior, "switchable")

    def hard_denied(self, path: str) -> bool:
        if self.explode:
            raise RuntimeError("策略判定失败")
        return self.behavior == PermissionBehavior.DENY

    def version(self) -> int:
        return 1

    def normalize_network_url(self, url: str) -> str:
        return url


def _service(tmp_path: Path, **kwargs: Any) -> AttachmentService:
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    return AttachmentService(db_path=db, account_id=ACCOUNT, **kwargs)


def _inside_file(tmp_path: Path, name: str = "page.html") -> Path:
    root = tmp_path / "space"
    root.mkdir(exist_ok=True)
    path = root / name
    path.write_text("<html></html>", encoding="utf-8")
    return path


# ---------------------------------------------------------------------------
# 计划 Step 1 红测形状（上传即同意：根外登记即 ready）
# ---------------------------------------------------------------------------


async def test_upload_outside_root_registers_ready(tmp_path: Path) -> None:
    outside = tmp_path / "outside.md"
    outside.write_text("hi", encoding="utf-8")
    service = _service(tmp_path, execution_root=None)  # 无执行根＝全部根外
    outcome = await service.register(("session", "s1"), str(outside), "dev")
    assert outcome.attachment is not None and outcome.attachment.status == "ready"
    assert (await service.classify_read(outcome.attachment.attachment_id)).behavior == (
        PermissionBehavior.ALLOW
    )


async def test_preview_network_grant_is_bound_to_url_and_rejects_private_target(
    tmp_path: Path,
) -> None:
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    path = tmp_path / "page.html"
    path.write_text("<html></html>", encoding="utf-8")
    service = AttachmentService(db_path=db, account_id=ACCOUNT)
    attachment = await service.register(("session", "s-1"), str(path), "device")

    nonce = secrets.token_urlsafe(32)
    grant = await service.issue_grant(
        attachment.attachment_id, "preview_network", nonce,
        preview_session_id="preview-1",
        target_url="https://example.com/resource.js",
    )
    changed = await service.consume_grant(
        grant.grant_id, nonce, target_url="http://127.0.0.1/secret",
    )
    assert changed.code == "ATTACHMENT_GRANT_TARGET_MISMATCH"

    nonce2 = secrets.token_urlsafe(32)
    grant2 = await service.issue_grant(
        attachment.attachment_id, "preview_network", nonce2,
        preview_session_id="preview-1",
        target_url="http://127.0.0.1/secret",
    )
    assert grant2.error_code == "ATTACHMENT_NETWORK_DENIED"


# ---------------------------------------------------------------------------
# 登记：50 项计数含 selected/validating、去重、hard deny
# ---------------------------------------------------------------------------


async def test_owner_limit_counts_selected_and_validating_rows(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    store = AttachmentStore(db)
    for index in range(49):  # 预置 49 行 validating（活跃计数含 selected/validating）
        store.register(
            ACCOUNT, "draft", "draft-1",
            real_path=str(tmp_path / f"seed-{index}.txt"),
            device_id="device-1",
            file_identity=f"seed-identity-{index}",
            name=f"seed-{index}.txt", size=1, mime="text/plain",
            status="validating",
        )
    inside = _inside_file(tmp_path, "first.txt")
    service = AttachmentService(
        db_path=db, account_id=ACCOUNT, execution_root=tmp_path / "space"
    )
    fiftieth = await service.register(("draft", "draft-1"), str(inside), "device-1")
    assert fiftieth.status == "ready"  # 第 50 项仍可登记
    second = tmp_path / "space" / "second.txt"
    second.write_text("2", encoding="utf-8")
    with pytest.raises(Exception) as caught:
        await service.register(("draft", "draft-1"), str(second), "device-1")
    assert getattr(caught.value, "code", None) == "ATTACHMENT_LIMIT"


async def test_register_dedupes_same_device_and_real_path(tmp_path: Path) -> None:
    service = _service(tmp_path, execution_root=tmp_path)
    path = tmp_path / "doc.txt"
    path.write_text("same", encoding="utf-8")
    first = await service.register(("draft", "d-1"), str(path), "device-1")
    second = await service.register(("draft", "d-1"), str(path), "device-1")
    assert second.attachment_id == first.attachment_id
    assert second.deduplicated is True
    assert service.count_active(("draft", "d-1")) == 1


async def test_register_persists_validating_before_final_verdict(tmp_path: Path) -> None:
    """register 入口先持久化 validating，终判失败时状态落库可查（§13.2）。"""
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    policy = SwitchablePolicy()
    policy.explode = True  # 终判中断，验证 validating 已先行落库
    service = AttachmentService(db_path=db, account_id=ACCOUNT, policy=policy)
    path = tmp_path / "doc.txt"
    path.write_text("x", encoding="utf-8")
    with pytest.raises(RuntimeError):
        await service.register(("draft", "d-1"), str(path), "device-1")
    rows = AttachmentStore(db).list_by_owner(ACCOUNT, "draft", "d-1")
    assert [row.status for row in rows] == ["validating"]


async def test_register_extracts_filename_across_platform_separators(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """文件名提取跨平台：POSIX 正斜杠与 Windows 反斜杠都取末段 name。"""
    from uwork_kernel.platform import path_policy

    service = _service(tmp_path, execution_root=tmp_path)
    real = tmp_path / "doc.txt"
    real.write_text("x", encoding="utf-8")
    posix_added = await service.register(("draft", "d-1"), str(real), "device-1")
    assert posix_added.attachment is not None
    assert posix_added.attachment.name == "doc.txt"

    windows_real = "C:\\Users\\demo\\报告.docx"
    original = path_policy.canonical_file

    def fake_canonical(raw_path: str) -> path_policy.CanonicalFile:
        if raw_path == windows_real:
            info = real.lstat()
            return path_policy.CanonicalFile(
                raw_path=raw_path,
                real_path=windows_real,
                stat=info,
                size=info.st_size,
                is_regular=True,
                is_directory=False,
            )
        return original(raw_path)

    monkeypatch.setattr(path_policy, "canonical_file", fake_canonical)
    added = await service.register(("draft", "d-2"), windows_real, "device-1")
    assert added.attachment is not None
    assert added.attachment.name == "报告.docx"


async def test_hard_deny_pem_cannot_be_overridden_by_grant(tmp_path: Path) -> None:
    service = _service(tmp_path, execution_root=tmp_path)  # 默认真策略：.pem 硬拒
    key = tmp_path / "server.pem"
    key.write_text("KEY", encoding="utf-8")
    added = await service.register(("draft", "d-1"), str(key), "device-1")
    assert added.status == "denied"
    nonce = secrets.token_urlsafe(32)
    grant = await service.issue_grant(added.attachment_id, "preview", nonce)
    assert grant.error_code == "ATTACHMENT_DENIED"
    consumed = await service.consume_grant("any-grant", nonce)
    assert consumed.ok is False


# ---------------------------------------------------------------------------
# grant 三错误码：nonce 重放 / 文件替换 / URL 替换
# ---------------------------------------------------------------------------


async def test_nonce_replay_returns_grant_replay(tmp_path: Path) -> None:
    service = _service(tmp_path, execution_root=tmp_path)
    path = tmp_path / "doc.txt"
    path.write_text("v1", encoding="utf-8")
    added = await service.register(("draft", "d-1"), str(path), "device-1")
    nonce = secrets.token_urlsafe(32)
    grant = await service.issue_grant(added.attachment_id, "preview", nonce)
    first = await service.consume_grant(grant.grant_id, nonce)
    assert first.ok is True
    replay = await service.consume_grant(grant.grant_id, nonce)
    assert replay.ok is False and replay.code == "ATTACHMENT_GRANT_REPLAY"


async def test_file_replacement_returns_stale_before_consume(tmp_path: Path) -> None:
    service = _service(tmp_path, execution_root=tmp_path)
    path = tmp_path / "doc.txt"
    path.write_text("v1", encoding="utf-8")
    added = await service.register(("draft", "d-1"), str(path), "device-1")
    nonce = secrets.token_urlsafe(32)
    grant = await service.issue_grant(added.attachment_id, "preview", nonce)
    path.write_text("v2-longer-content", encoding="utf-8")  # 文件被替换
    consumed = await service.consume_grant(grant.grant_id, nonce)
    assert consumed.ok is False and consumed.code == "ATTACHMENT_STALE"
    assert service.get(added.attachment_id).status == "stale"


async def test_consume_recheck_marks_checking_then_ready(tmp_path: Path) -> None:
    """消费前重验（§13.2）：短暂 checking 后统一回 ready（上传即同意）。"""
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    path = tmp_path / "doc.txt"
    path.write_text("v1", encoding="utf-8")
    service = AttachmentService(db_path=db, account_id=ACCOUNT)
    added = await service.register(("draft", "d-1"), str(path), "device-1")
    AttachmentStore(db).mark_status(ACCOUNT, added.attachment_id, "attached")
    nonce = secrets.token_urlsafe(32)
    grant = await service.issue_grant(added.attachment_id, "preview", nonce)
    assert grant.grant_id
    consumed = await service.consume_grant(grant.grant_id, nonce)
    assert consumed.ok is True
    assert service.get(added.attachment_id).status == "ready"


async def test_validate_writes_checking_then_final_status(tmp_path: Path) -> None:
    """重验点先短暂置 checking，完成按结论回 ready/denied/stale（§13.2）。"""
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    path = tmp_path / "doc.txt"
    path.write_text("v1", encoding="utf-8")
    policy = SwitchablePolicy()
    service = AttachmentService(db_path=db, account_id=ACCOUNT, policy=policy)
    added = await service.register(("draft", "d-1"), str(path), "device-1")
    assert added.status == "ready"

    policy.behavior = PermissionBehavior.DENY  # 权限变化硬拒
    assert (await service.validate(added.attachment_id)).status == "denied"
    policy.behavior = PermissionBehavior.ASK  # 询问语义已删除：非硬拒一律 ready
    assert (await service.validate(added.attachment_id)).status == "ready"
    policy.explode = True  # 终判中断：短暂 checking 态落库可查
    with pytest.raises(RuntimeError):
        await service.validate(added.attachment_id)
    assert service.get(added.attachment_id).status == "checking"
    policy.behavior = PermissionBehavior.ALLOW
    policy.explode = False
    assert (await service.validate(added.attachment_id)).status == "ready"  # 仍有效

    path.write_text("v2-longer-content", encoding="utf-8")  # 身份变化
    assert (await service.validate(added.attachment_id)).status == "stale"


# ---------------------------------------------------------------------------
# preview_network：协议/私网/link-local/逐跳
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("url", "host"),
    [
        ("http://127.0.0.1/secret", None),  # loopback 字面量
        ("http://[::1]/secret", None),  # IPv6 loopback
        ("http://private.example/x", None),  # DNS→私网 10/8
        ("http://linklocal.example/x", None),  # DNS→link-local
        ("file:///etc/passwd", None),  # 非 http/https
        ("https://unknown-host.invalid/x", None),  # 解析失败
    ],
)
async def test_preview_network_issue_rejects_ssrf_targets(
    tmp_path: Path, url: str, host: str | None
) -> None:
    service = _service(tmp_path, execution_root=tmp_path)
    path = _inside_file(tmp_path)
    added = await service.register(("session", "s-1"), str(path), "device")
    nonce = secrets.token_urlsafe(32)
    grant = await service.issue_grant(
        added.attachment_id, "preview_network", nonce,
        preview_session_id="preview-1", target_url=url,
    )
    assert grant.error_code == "ATTACHMENT_NETWORK_DENIED"


async def test_redirect_hop_url_swap_stays_bound_to_issued_target(
    tmp_path: Path,
) -> None:
    """重定向逐跳重验的内核半边：逐跳消费换 URL=TARGET_MISMATCH 且不消费。"""
    service = _service(tmp_path, execution_root=tmp_path)
    path = _inside_file(tmp_path)
    added = await service.register(("session", "s-1"), str(path), "device")
    nonce = secrets.token_urlsafe(32)
    grant = await service.issue_grant(
        added.attachment_id, "preview_network", nonce,
        preview_session_id="preview-1",
        target_url="https://example.com/resource.js",
    )
    hop = await service.consume_grant(
        grant.grant_id, nonce, target_url="https://example.com/redirected.js",
    )
    assert hop.ok is False and hop.code == "ATTACHMENT_GRANT_TARGET_MISMATCH"
    again = await service.consume_grant(
        grant.grant_id, nonce, target_url="https://example.com/resource.js",
    )
    assert again.ok is True  # 授权未被逐跳失败消费，原目标仍可完成消费


# ---------------------------------------------------------------------------
# preview / system_open resolve
# ---------------------------------------------------------------------------


async def test_preview_resolve_checks_row_identity_and_policy(tmp_path: Path) -> None:
    service = _service(tmp_path, execution_root=tmp_path)
    path = _inside_file(tmp_path)
    added = await service.register(("session", "s-1"), str(path), "device")
    nonce = secrets.token_urlsafe(32)
    grant = await service.issue_grant(
        added.attachment_id, "preview", nonce, preview_session_id="pv-1"
    )
    assert (await service.consume_grant(grant.grant_id, nonce)).ok is True
    resolved = await service.preview_resolve(added.attachment_id, "pv-1")
    assert resolved["real_path"] == str(path.resolve())
    assert resolved["mime"] == "text/html"
    with pytest.raises(Exception) as wrong:
        await service.preview_resolve(added.attachment_id, "pv-other")
    assert getattr(wrong.value, "code", None) == "ATTACHMENT_STALE"
    path.write_text("replaced-content", encoding="utf-8")
    with pytest.raises(Exception) as stale:
        await service.preview_resolve(added.attachment_id, "pv-1")
    assert getattr(stale.value, "code", None) == "ATTACHMENT_STALE"


async def test_system_open_resolve_returns_exact_path(tmp_path: Path) -> None:
    service = _service(tmp_path, execution_root=tmp_path)
    path = _inside_file(tmp_path, "report.pdf")
    added = await service.register(("session", "s-1"), str(path), "device")
    nonce = secrets.token_urlsafe(32)
    grant = await service.issue_grant(added.attachment_id, "system_open", nonce)
    assert (await service.consume_grant(grant.grant_id, nonce)).ok is True
    resolved = await service.system_open_resolve(added.attachment_id)
    assert resolved["real_path"] == str(path.resolve())


# ---------------------------------------------------------------------------
# 清理与审计
# ---------------------------------------------------------------------------


async def test_cleanup_owner_keeps_source_file_and_revokes_grants(
    tmp_path: Path,
) -> None:
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    service = AttachmentService(
        db_path=db, account_id=ACCOUNT, execution_root=tmp_path / "space"
    )
    path = tmp_path / "space" / "keep.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("data", encoding="utf-8")
    added = await service.register(("draft", "d-1"), str(path), "device-1")
    nonce = secrets.token_urlsafe(32)
    grant = await service.issue_grant(added.attachment_id, "preview", nonce)
    removed = await service.cleanup_owner(("draft", "d-1"))
    assert removed == 1
    assert path.exists()  # 不删源文件
    assert service.get(added.attachment_id) is None
    with tx_db(db) as conn:
        row = conn.execute(
            "SELECT status FROM business_attachment_grant WHERE grant_id=?",
            (grant.grant_id,),
        ).fetchone()
    assert row is None  # 授权随 FK 级联清理


async def test_cleanup_owner_keeps_message_referenced_attachment(tmp_path: Path) -> None:
    """绑定后收尾清理：带消息引用行的登记行保留（模型仍能读到已发送附件）。"""
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    store = AttachmentStore(db)
    service = AttachmentService(
        db_path=db, account_id=ACCOUNT, execution_root=tmp_path / "space"
    )
    space = tmp_path / "space"
    space.mkdir(parents=True, exist_ok=True)
    sent_path = space / "sent.txt"
    sent_path.write_text("data", encoding="utf-8")
    pending_path = space / "pending.txt"
    pending_path.write_text("draft", encoding="utf-8")
    sent = await service.register(("session", "s-1"), str(sent_path), "device-1")
    pending = await service.register(("session", "s-1"), str(pending_path), "device-1")
    store.add_ref(
        ACCOUNT,
        sent.attachment_id,
        source_message_id="msg-1",
        source_block_id="attref_x",
        client_message_id="cm-1",
    )

    removed = await service.cleanup_owner(("session", "s-1"))

    assert removed == 1  # 只释放无引用行
    assert service.get(sent.attachment_id) is not None
    assert service.get(pending.attachment_id) is None


async def test_cleanup_blocked_while_dispatch_in_flight(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    service = AttachmentService(
        db_path=db, account_id=ACCOUNT, execution_root=tmp_path / "space"
    )
    path = _inside_file(tmp_path)
    await service.register(("draft", "d-1"), str(path), "device-1")
    ChatStore(db).put_prepared(
        account_id=ACCOUNT, client_message_id="33333333-3333-4333-8333-333333333333",
        owner_type="draft", owner_id="d-1", payload_json="{}",
    )
    with tx_db(db) as conn:
        conn.execute(
            "UPDATE business_chat_dispatch SET status='dispatching'"
            " WHERE owner_id='d-1'"
        )
    with pytest.raises(Exception) as caught:
        await service.cleanup_owner(("draft", "d-1"))
    assert getattr(caught.value, "code", None) == "SPACE_DELETE_BLOCKED"
    assert service.count_active(("draft", "d-1")) == 1  # 零改动


async def test_grant_audit_written_to_outbox(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    service = AttachmentService(
        db_path=db, account_id=ACCOUNT, execution_root=tmp_path / "space"
    )
    path = _inside_file(tmp_path)
    added = await service.register(("draft", "d-1"), str(path), "device-1")
    nonce = secrets.token_urlsafe(32)
    grant = await service.issue_grant(added.attachment_id, "preview", nonce)
    consumed = await service.consume_grant(grant.grant_id, nonce)
    assert consumed.ok is True
    with tx_db(db) as conn:
        rows = conn.execute(
            "SELECT event_type, payload_json FROM business_audit_outbox"
            " WHERE event_type='attachment.grant' ORDER BY chain_index"
        ).fetchall()
    assert len(rows) == 2  # issued + consumed 各一条
    payloads = [str(row[1]) for row in rows]
    for payload in payloads:
        assert "grant_id" in payload and "nonce_hash" in payload
        assert "operation" in payload and "result" in payload
        assert nonce not in payload  # 明文 nonce 不落审计
    assert '"result":"issued"' in payloads[0]
    assert '"result":"consumed"' in payloads[1]
    assert grant.grant_id in payloads[1]


async def test_issue_grant_early_failures_write_audit(tmp_path: Path) -> None:
    """issue 早期失败（STALE/DENIED）与 store 层失败一致写审计：结果值＋payload 五键。"""
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    service = AttachmentService(
        db_path=db, account_id=ACCOUNT, execution_root=tmp_path / "space"
    )
    key = tmp_path / "server.pem"
    key.write_text("KEY", encoding="utf-8")
    denied = await service.register(("draft", "d-1"), str(key), "device-1")
    nonce_denied = secrets.token_urlsafe(32)
    denied_grant = await service.issue_grant(denied.attachment_id, "preview", nonce_denied)
    assert denied_grant.error_code == "ATTACHMENT_DENIED"
    nonce_stale = secrets.token_urlsafe(32)
    stale_grant = await service.issue_grant("missing-attachment", "preview", nonce_stale)
    assert stale_grant.error_code == "ATTACHMENT_STALE"
    with tx_db(db) as conn:
        rows = conn.execute(
            "SELECT payload_json FROM business_audit_outbox"
            " WHERE event_type='attachment.grant' ORDER BY chain_index"
        ).fetchall()
    payloads = [str(row[0]) for row in rows]
    assert len(payloads) == 2  # 早期失败各落一条审计
    assert '"result":"denied"' in payloads[0]
    assert '"result":"stale"' in payloads[1]
    for payload in payloads:
        for field in ("grant_id", "nonce_hash", "operation", "result", "target_url_hash"):
            assert f'"{field}"' in payload
        assert nonce_denied not in payload and nonce_stale not in payload  # 明文 nonce 不落审计


# ---------------------------------------------------------------------------
# 路由端点与错误映射
# ---------------------------------------------------------------------------


class _StubSpaces:
    def policy_inputs(self, session_id: str) -> None:
        return None


@pytest.fixture()
def api_client(tmp_path: Path) -> Any:
    db = tmp_path / "platform.db"
    ensure_chat_schema(db)
    app = FastAPI()
    app.include_router(
        build_attachment_router(
            account_id=ACCOUNT,
            db_path=db,
            spaces=_StubSpaces(),
            execution_root=tmp_path,
        )
    )
    transport = httpx.ASGITransport(app=app)
    client = httpx.AsyncClient(transport=transport, base_url="http://kernel", trust_env=False)
    return tmp_path, client


async def test_router_register_list_validate_remove_flow(api_client: Any) -> None:
    tmp_path, client = api_client
    inside = _inside_file(tmp_path)
    created = await client.post(
        "/v1/chat/attachments",
        json={"owner_type": "draft", "owner_id": "d-1",
              "path": str(inside), "device_id": "device-1"},
    )
    assert created.status_code == 200, created.text
    body = created.json()
    attachment_id = body["attachment"]["attachment_id"]
    assert body["directory_detected"] is False

    listed = await client.get("/v1/chat/owners/draft/d-1/attachments")
    assert listed.status_code == 200
    assert [a["attachment_id"] for a in listed.json()["attachments"]] == [attachment_id]

    validated = await client.post(f"/v1/chat/attachments/{attachment_id}/validate")
    assert validated.status_code == 200
    assert validated.json()["status"] == "ready"

    removed = await client.delete(f"/v1/chat/attachments/{attachment_id}")
    assert removed.status_code == 204
    final = await client.get("/v1/chat/owners/draft/d-1/attachments")
    assert final.json()["attachments"] == []


async def test_router_frontend_shaped_attachment_flow(api_client: Any) -> None:
    """前端 main/attachments.ts 同形载荷全链防漂移（T20 移交修复）。

    与 main 逐端点相同的字段名/键集直发：登记＝{owner_type,owner_id,path,
    device_id}（无 real_path）；grant 链＝签发{operation,nonce,…}→
    消费{grant_id,nonce}→resolve（system-open 无 body）。任一字段名漂移即红。
    """
    tmp_path, client = api_client
    inside = _inside_file(tmp_path, "front.txt")
    register_payload = {
        "owner_type": "draft",
        "owner_id": "draft-1",
        "path": str(inside),
        "device_id": "macbook-io-platform-uuid",
    }
    created = await client.post("/v1/chat/attachments", json=register_payload)
    assert created.status_code == 200, created.text
    assert set(register_payload) == {"owner_type", "owner_id", "path", "device_id"}
    assert "real_path" not in register_payload
    body = created.json()
    attachment_id = body["attachment"]["attachment_id"]
    assert body["directory_detected"] is False

    validated = await client.post(
        f"/v1/chat/attachments/{attachment_id}/validate", json={}
    )
    assert validated.status_code == 200
    assert validated.json()["status"] == "ready"

    nonce = secrets.token_urlsafe(32)
    issued = await client.post(
        f"/v1/chat/attachments/{attachment_id}/grants",
        json={"operation": "system_open", "nonce": nonce},
    )
    assert issued.status_code == 200, issued.text
    grant_id = issued.json()["grant_id"]
    consumed = await client.post(
        f"/v1/chat/attachments/{attachment_id}/grants/consume",
        json={"grant_id": grant_id, "nonce": nonce},
    )
    assert consumed.status_code == 200
    assert consumed.json()["ok"] is True
    # main 的 system-open/resolve 不携带 body（内核端点不解析载荷）
    opened = await client.post(f"/v1/chat/attachments/{attachment_id}/system-open/resolve")
    assert opened.status_code == 200
    assert opened.json()["real_path"] == str(inside.resolve())

    # preview 链同形：preview_session_id 从签发贯通到 resolve
    pv_nonce = secrets.token_urlsafe(32)
    pv_issued = await client.post(
        f"/v1/chat/attachments/{attachment_id}/grants",
        json={"operation": "preview", "nonce": pv_nonce, "preview_session_id": "pv-front"},
    )
    pv_grant = pv_issued.json()["grant_id"]
    pv_consumed = await client.post(
        f"/v1/chat/attachments/{attachment_id}/grants/consume",
        json={"grant_id": pv_grant, "nonce": pv_nonce},
    )
    assert pv_consumed.status_code == 200
    resolved = await client.post(
        f"/v1/chat/attachments/{attachment_id}/preview/resolve",
        json={"preview_session_id": "pv-front"},
    )
    assert resolved.status_code == 200
    assert resolved.json()["mime"]


async def test_router_register_directory_and_hard_deny(api_client: Any) -> None:
    tmp_path, client = api_client
    (tmp_path / "space").mkdir(parents=True, exist_ok=True)
    detected = await client.post(
        "/v1/chat/attachments",
        json={"owner_type": "draft", "owner_id": "d-1",
              "path": str(tmp_path / "space"), "device_id": "device-1"},
    )
    assert detected.status_code == 200
    assert detected.json()["directory_detected"] is True

    key = tmp_path / "server.pem"
    key.write_text("KEY", encoding="utf-8")
    denied = await client.post(
        "/v1/chat/attachments",
        json={"owner_type": "draft", "owner_id": "d-1",
              "path": str(key), "device_id": "device-1"},
    )
    assert denied.status_code == 200  # 状态机 validating→denied：登记成功、状态拒绝
    assert denied.json()["attachment"]["status"] == "denied"
    nonce_denied = secrets.token_urlsafe(32)
    grant_denied = await client.post(
        f"/v1/chat/attachments/{denied.json()['attachment']['attachment_id']}/grants",
        json={"operation": "preview", "nonce": nonce_denied},
    )
    assert grant_denied.status_code == 422  # 硬拒不授 grant（任何确认不可覆盖）
    assert grant_denied.json()["detail"]["code"] == "ATTACHMENT_DENIED"

    missing = await client.post(
        "/v1/chat/attachments",
        json={"owner_type": "draft", "owner_id": "d-1",
              "path": "", "device_id": "device-1"},
    )
    assert missing.status_code == 422
    assert missing.json()["detail"]["code"] == "ATTACHMENT_STALE"


async def test_router_grant_issue_consume_and_replay_mapping(api_client: Any) -> None:
    tmp_path, client = api_client
    inside = _inside_file(tmp_path)
    created = await client.post(
        "/v1/chat/attachments",
        json={"owner_type": "draft", "owner_id": "d-1",
              "path": str(inside), "device_id": "device-1"},
    )
    attachment_id = created.json()["attachment"]["attachment_id"]
    nonce = secrets.token_urlsafe(32)
    issued = await client.post(
        f"/v1/chat/attachments/{attachment_id}/grants",
        json={"operation": "preview", "nonce": nonce},
    )
    assert issued.status_code == 200, issued.text
    grant_id = issued.json()["grant_id"]
    consumed = await client.post(
        f"/v1/chat/attachments/{attachment_id}/grants/consume",
        json={"grant_id": grant_id, "nonce": nonce},
    )
    assert consumed.status_code == 200
    assert consumed.json()["ok"] is True
    replay = await client.post(
        f"/v1/chat/attachments/{attachment_id}/grants/consume",
        json={"grant_id": grant_id, "nonce": nonce},
    )
    assert replay.status_code == 409
    assert replay.json()["detail"]["code"] == "ATTACHMENT_GRANT_REPLAY"


async def test_router_preview_and_system_open_resolve(api_client: Any) -> None:
    tmp_path, client = api_client
    inside = _inside_file(tmp_path)
    created = await client.post(
        "/v1/chat/attachments",
        json={"owner_type": "draft", "owner_id": "d-1",
              "path": str(inside), "device_id": "device-1"},
    )
    attachment_id = created.json()["attachment"]["attachment_id"]
    nonce = secrets.token_urlsafe(32)
    issued = await client.post(
        f"/v1/chat/attachments/{attachment_id}/grants",
        json={"operation": "preview", "nonce": nonce, "preview_session_id": "pv-9"},
    )
    grant_id = issued.json()["grant_id"]
    consumed = await client.post(
        f"/v1/chat/attachments/{attachment_id}/grants/consume",
        json={"grant_id": grant_id, "nonce": nonce},
    )
    assert consumed.status_code == 200
    resolved = await client.post(
        f"/v1/chat/attachments/{attachment_id}/preview/resolve",
        json={"preview_session_id": "pv-9"},
    )
    assert resolved.status_code == 200
    assert resolved.json()["real_path"] == str(inside.resolve())

    nonce2 = secrets.token_urlsafe(32)
    open_issued = await client.post(
        f"/v1/chat/attachments/{attachment_id}/grants",
        json={"operation": "system_open", "nonce": nonce2},
    )
    open_grant = open_issued.json()["grant_id"]
    await client.post(
        f"/v1/chat/attachments/{attachment_id}/grants/consume",
        json={"grant_id": open_grant, "nonce": nonce2},
    )
    opened = await client.post(f"/v1/chat/attachments/{attachment_id}/system-open/resolve", json={})
    assert opened.status_code == 200
    assert opened.json()["real_path"] == str(inside.resolve())


async def test_router_owner_cleanup_blocked_and_success(api_client: Any) -> None:
    tmp_path, client = api_client
    db = tmp_path / "platform.db"
    inside = _inside_file(tmp_path)
    await client.post(
        "/v1/chat/attachments",
        json={"owner_type": "draft", "owner_id": "d-1",
              "path": str(inside), "device_id": "device-1"},
    )
    ChatStore(db).put_prepared(
        account_id=ACCOUNT, client_message_id="44444444-4444-4444-8444-444444444444",
        owner_type="draft", owner_id="d-1", payload_json="{}",
    )
    with tx_db(db) as conn:
        conn.execute("UPDATE business_chat_dispatch SET status='dispatching'")
    blocked = await client.delete("/v1/chat/owners/draft/d-1/attachments")
    assert blocked.status_code == 409
    assert blocked.json()["detail"]["code"] == "SPACE_DELETE_BLOCKED"
    assert inside.exists()

    with tx_db(db) as conn:
        conn.execute("UPDATE business_chat_dispatch SET status='accepted'")
    done = await client.delete("/v1/chat/owners/draft/d-1/attachments")
    assert done.status_code == 204
    assert inside.exists()  # 清理不删源文件
    final = await client.get("/v1/chat/owners/draft/d-1/attachments")
    assert final.json()["attachments"] == []


# ---------------------------------------------------------------------------
# 五轮反馈安全项：账号 DB 登记即 denied（hard deny，grant 不可覆盖）
# ---------------------------------------------------------------------------


async def test_account_db_registration_is_hard_denied(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """账号 platform.db/engine.db（含 -wal/-shm）登记即 denied（默认真策略）。"""
    data_root = tmp_path / "data-root"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = data_root / "accounts" / ACCOUNT
    account_dir.mkdir(parents=True)
    service = _service(tmp_path, execution_root=tmp_path)  # 默认真策略
    for name in ("platform.db", "platform.db-wal", "engine.db", "engine.db-shm"):
        target = account_dir / name
        target.write_bytes(b"sqlite")
        added = await service.register(("draft", "d-1"), str(target), "device-1")
        assert added.status == "denied", name


# ---------------------------------------------------------------------------
# v4 迁移：ask_required 归一 与 CHECK 值域重建
# ---------------------------------------------------------------------------


def _downgrade_attachment_tables_v3(db: Path) -> None:
    """把当前库降回 v3 形状：旧 CHECK 值域＋存量 ask_required/attachment_add 行。"""
    ensure_chat_schema(db)
    with sqlite3.connect(db) as conn:
        conn.executescript(
            "DROP TABLE business_chat_attachment_ref;"
            "DROP TABLE business_attachment_grant;"
            "DROP TABLE business_chat_attachment;"
            "CREATE TABLE business_chat_attachment ("
            " account_id TEXT NOT NULL, owner_type TEXT NOT NULL, owner_id TEXT NOT NULL,"
            " attachment_id TEXT PRIMARY KEY, real_path TEXT NOT NULL,"
            " device_id TEXT NOT NULL, file_identity TEXT NOT NULL, name TEXT NOT NULL,"
            " size INTEGER NOT NULL, mime TEXT NOT NULL, added_at TEXT NOT NULL,"
            " availability TEXT, preview_kind TEXT,"
            " status TEXT NOT NULL CHECK (status IN ('selected','validating',"
            "'ask_required','ready','attached','checking','stale','denied','removed')),"
            " removed_at TEXT);"
            "CREATE INDEX ix_chat_attachment_owner ON business_chat_attachment"
            " (account_id, owner_type, owner_id, status);"
            "CREATE TABLE business_chat_attachment_ref ("
            " attachment_id TEXT NOT NULL REFERENCES business_chat_attachment(attachment_id)"
            " ON DELETE CASCADE,"
            " source_message_id TEXT NOT NULL, source_block_id TEXT NOT NULL,"
            " client_message_id TEXT,"
            " PRIMARY KEY (attachment_id, source_message_id, source_block_id));"
            "CREATE INDEX ix_attachment_ref_message"
            " ON business_chat_attachment_ref (source_message_id, source_block_id);"
            "CREATE TABLE business_attachment_grant ("
            " grant_id TEXT PRIMARY KEY, account_id TEXT NOT NULL,"
            " attachment_id TEXT NOT NULL REFERENCES business_chat_attachment(attachment_id)"
            " ON DELETE CASCADE,"
            " operation TEXT NOT NULL CHECK (operation IN"
            " ('attachment_add','preview','system_open','preview_network')),"
            " target_hash TEXT NOT NULL, target_url_hash TEXT,"
            " policy_version INTEGER NOT NULL, nonce_hash TEXT NOT NULL,"
            " status TEXT NOT NULL CHECK (status IN ('issued','consumed','expired','revoked')),"
            " expires_at TEXT NOT NULL, consumed_at TEXT, audit_id TEXT,"
            " preview_session_id TEXT, parent_grant_id TEXT);"
            "CREATE UNIQUE INDEX uq_grant_nonce ON business_attachment_grant"
            " (account_id, nonce_hash);"
            "CREATE INDEX ix_grant_attachment ON business_attachment_grant"
            " (attachment_id, status, expires_at);"
            "INSERT INTO business_chat_attachment VALUES ('acc-1','session','s-1','att-ask',"
            "'/tmp/x.md','dev','ident-1','x.md',2,'text/markdown',"
            "'2026-12-01T00:00:00+00:00','available',NULL,'ask_required',NULL);"
            "INSERT INTO business_chat_attachment_ref VALUES ('att-ask','msg-1','blk-1',NULL);"
            "INSERT INTO business_attachment_grant VALUES ('g-add','acc-1','att-ask',"
            "'attachment_add','hash',NULL,1,'nonce-hash','issued',"
            "'2026-12-01T00:01:00+00:00',NULL,NULL,NULL,NULL);"
            "INSERT INTO business_attachment_grant VALUES ('g-prev','acc-1','att-ask',"
            "'preview','hash',NULL,1,'nonce-hash-2','consumed',"
            "'2026-12-01T00:06:00+00:00','2026-12-01T00:02:00+00:00',NULL,'pv-1',NULL);"
        )
        conn.execute("PRAGMA user_version=3")


def test_chat_schema_v4_normalizes_ask_required_and_rebuilds_checks(
    tmp_path: Path,
) -> None:
    """v4 迁移：ask_required→ready、attachment_add 授权行清除、引用行保留、CHECK 重建。"""
    db = tmp_path / "platform.db"
    _downgrade_attachment_tables_v3(db)

    ensure_chat_schema(db)

    with sqlite3.connect(db) as conn:
        (version,) = conn.execute("PRAGMA user_version").fetchone()
        (status,) = conn.execute(
            "SELECT status FROM business_chat_attachment WHERE attachment_id='att-ask'"
        ).fetchone()
        operations = [
            row[0]
            for row in conn.execute(
                "SELECT operation FROM business_attachment_grant ORDER BY grant_id"
            )
        ]
        refs = conn.execute(
            "SELECT COUNT(*) FROM business_chat_attachment_ref WHERE attachment_id='att-ask'"
        ).fetchone()[0]
        table_checks = conn.execute(
            "SELECT sql FROM sqlite_master WHERE name IN"
            " ('business_chat_attachment','business_attachment_grant')"
        ).fetchall()
    assert version == 5
    assert status == "ready"
    assert operations == ["preview"]  # 一次性 attachment_add 授权行随值域删除
    assert refs == 1  # 重建删父表不得级联清掉消息引用行
    assert all("__v4" not in str(row[0]) for row in table_checks)  # 临时表已改名落位

    with sqlite3.connect(db) as conn:  # 重建后的 CHECK 值域生效
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO business_chat_attachment (account_id, owner_type, owner_id,"
                " attachment_id, real_path, device_id, file_identity, name, size, mime,"
                " added_at, availability, preview_kind, status, removed_at) VALUES"
                " ('acc-1','session','s-1','att-bad','/tmp/y.md','dev','ident-2','y.md',"
                " 2,'text/markdown','2026-12-01T00:00:00+00:00','available',NULL,"
                " 'ask_required',NULL)"
            )
        conn.rollback()
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO business_attachment_grant VALUES ('g-bad','acc-1','att-ask',"
                "'attachment_add','hash',NULL,1,'nonce-hash-3','issued',"
                "'2026-12-01T00:01:00+00:00',NULL,NULL,NULL,NULL)"
            )
        conn.rollback()
        conn.execute(
            "INSERT INTO business_attachment_grant VALUES ('g-edit','acc-1','att-ask',"
            "'edit','hash',NULL,1,'nonce-hash-4','issued',"
            "'2026-12-01T00:01:00+00:00',NULL,NULL,NULL,NULL)"
        )
