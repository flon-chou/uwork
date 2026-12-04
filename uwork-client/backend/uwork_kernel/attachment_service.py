"""附件服务：登记、单次 grant、预览/系统打开解析、清理与审计（Task 7）。

编排层（设计 §13；§8.14 端点登记）：登记经 ``path_policy.canonical_file`` 归一、
file_identity 单源；活跃上限 50（含 selected/validating）由存储层执行。策略单源
＝``path_policy.PathPolicy``：上传即同意——hard deny 不可覆盖，其余一律视为
已同意（登记/重验只有 denied/stale/ready 三态，§13.2）；读取走官方只读快路径。
grant nonce 只存哈希；issue 前置硬拒拒绝与 preview_network URL 签发校验（规范化
＋协议＋私网）；consume 前做磁盘身份重验，URL 以签发 hash 绑定校验（非签发 URL
一律 TARGET_MISMATCH，逐跳在 main 重验）；审计只记元数据（§13.4）。resolve 校验
已消费授权行＋身份＋策略，不重复消费；edit 内容通道（read/write_content）校验
已消费 edit grant＋身份＋hard deny，写回以 base_identity 防外部改动（§13.8）；
cleanup 释放未被消息引用的附件行（带消息引用行的登记行保留）；dispatching/
unknown dispatch 先 reconcile、零改动拒绝。
"""

from __future__ import annotations

import hashlib
import mimetypes
import os
import secrets
from collections.abc import Sequence
from pathlib import Path, PureWindowsPath
from typing import Any, Final, Protocol

from agentscope.permission import PermissionBehavior

from uwork_kernel import path_policy
from uwork_kernel.attachment_store import AttachmentStore
from uwork_kernel.attachment_types import AttachmentRecord, RegisterOutcome
from uwork_kernel.audit import AuditWriter
from uwork_kernel.db import connect_db, tx_db
from uwork_kernel.grant_store import (
    GrantConsumeResult,
    GrantIssueResult,
    GrantStore,
    nonce_hash_of,
)
from uwork_kernel.path_policy import PathPolicy as PathPolicy  # 显式再导出（路由组合根）
from uwork_kernel.path_policy import PolicyDecision

# 消费/签发失败码 → 审计 result 值（只记结果，不记 nonce 明文/正文）。
_FAILURE_RESULTS: Final[dict[str, str]] = {
    "ATTACHMENT_DENIED": "denied",
    "ATTACHMENT_NETWORK_DENIED": "network_denied",
    "ATTACHMENT_STALE": "stale",
    "ATTACHMENT_GRANT_REPLAY": "replay",
    "ATTACHMENT_GRANT_TARGET_MISMATCH": "target_mismatch",
}

_BEHAVIOR_STATUS: Final[dict[str, str]] = {
    "DENY": "denied",
    "ALLOW": "ready",
}


def _resolve_host(host: str) -> list[str]:
    """默认系统 DNS 解析（测试替换本函数注入假解析表，离线确定性）。"""
    return path_policy.system_resolve(host)


class AttachmentPolicy(Protocol):
    """附件域策略最小面（分类＋硬拒判定＋版本＋URL 签发校验）。"""

    def classify(self, path: str, *, operation: str) -> PolicyDecision: ...
    def hard_denied(self, path: str) -> bool: ...
    def version(self) -> int: ...
    def normalize_network_url(self, url: str) -> str: ...


def classify_attachment(
    policy: AttachmentPolicy, record: AttachmentRecord, *, operation: str
) -> PolicyDecision:
    """附件身份门单点：hard deny 优先，其余视为已同意（读取走官方只读快路径）。"""
    if policy.hard_denied(record.real_path):
        return PolicyDecision(PermissionBehavior.DENY, f"hard-deny:{operation}")
    return PolicyDecision(PermissionBehavior.ALLOW, f"consent:{operation}")


class AttachmentServiceError(RuntimeError):
    """附件产品错误（code 取已登记错误码，§8.14）。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


class AttachmentService:
    """附件登记/grant/解析/清理全编排（单账号运行时）。"""

    def __init__(
        self,
        *,
        db_path: Path,
        account_id: str,
        execution_root: Path | None = None,
        folder_paths: Sequence[str] = (),
        policy: AttachmentPolicy | None = None,
        url_resolver: path_policy.UrlResolver | None = None,
    ) -> None:
        self._db_path = db_path
        self._account_id = account_id
        self._attachments = AttachmentStore(db_path)
        self._grants = GrantStore(db_path)
        self._audit = AuditWriter()
        self._policy: AttachmentPolicy = policy or PathPolicy(
            execution_root=execution_root,
            folder_paths=folder_paths,
            url_resolver=url_resolver or _resolve_host,
        )

    # —— 登记与查询 ——

    async def register(
        self, owner: tuple[str, str], raw_path: str, device_id: str
    ) -> RegisterOutcome:
        """登记附件：归一→目录判别→先持久化 validating 再终判（§13.1/§13.2）。"""
        try:
            canonical = path_policy.canonical_file(raw_path)
        except OSError as exc:
            raise AttachmentServiceError(
                "ATTACHMENT_STALE", f"文件不存在或不可访问：{raw_path}"
            ) from exc
        if canonical.is_directory:
            return RegisterOutcome(None, True, canonical.real_path, False)
        record, created = self._attachments.register(
            self._account_id,
            owner[0],
            owner[1],
            real_path=canonical.real_path,
            device_id=device_id,
            file_identity=path_policy.file_identity(
                canonical.real_path, device_id, canonical.stat
            ),
            name=PureWindowsPath(canonical.real_path).name,
            size=canonical.size,
            mime=self._mime_of(canonical.real_path),
            status="validating",
        )
        if created:
            record = self._apply_policy(record, operation="upload")
        return RegisterOutcome(record, False, canonical.real_path, not created)

    def get(self, attachment_id: str) -> AttachmentRecord | None:
        return self._attachments.get(self._account_id, attachment_id)

    def owner_of(self, attachment_id: str) -> tuple[str, str] | None:
        # 附件归属 owner（路由层据此按 owner 解析策略执行根）。
        record = self._attachments.get(self._account_id, attachment_id)
        return (record.owner_type, record.owner_id) if record is not None else None

    def list_owner(self, owner: tuple[str, str]) -> list[AttachmentRecord]:
        """owner 活跃清单（removed 不出清单；denied 仍可见供界面提示）。"""
        rows = self._attachments.list_by_owner(self._account_id, owner[0], owner[1])
        return [record for record in rows if record.status != "removed"]

    def count_active(self, owner: tuple[str, str]) -> int:
        return self._attachments.count_active(self._account_id, owner[0], owner[1])

    async def classify_read(self, attachment_id: str) -> PolicyDecision:
        """read_attachment profile 判定（§13.5：hard deny 优先，其余放行）。"""
        record = self._require(attachment_id)
        return classify_attachment(self._policy, record, operation="read_attachment")

    async def validate(self, attachment_id: str) -> AttachmentRecord:
        """重验存在/身份/策略（发送前/预览/系统打开/重开共用，§13.6）：
        先短暂置 checking，再按结论回 ready/denied/stale（§13.2）。"""
        record = self._require(attachment_id)
        self._attachments.mark_status(self._account_id, attachment_id, "checking")
        if not self._identity_ok(record):
            return self._attachments.validate(
                self._account_id, attachment_id, status="stale", availability="missing"
            )
        return self._apply_policy(record, operation="revalidate")

    async def remove(self, attachment_id: str) -> None:
        """移除单个附件引用并撤销其 issued 授权（行保留供审计与去重）。"""
        self._require(attachment_id)
        self._grants.revoke_for_attachment(attachment_id)
        self._attachments.remove(self._account_id, attachment_id)

    # —— grant（§13.4）——

    async def issue_grant(
        self,
        attachment_id: str,
        operation: str,
        nonce: str,
        *,
        preview_session_id: str | None = None,
        parent_grant_id: str | None = None,
        target_url: str | None = None,
    ) -> GrantIssueResult:
        """签发单次授权：硬拒不授、preview_network 先过 URL 签发校验。"""
        version = self._policy.version()
        record = self._attachments.get(self._account_id, attachment_id)
        if record is None:
            # 早期失败与 store 层失败一致落审计（§13.4：只记元数据与结果值）。
            self._audit_grant("", nonce, operation, "stale", None)
            return self._issue_failure(operation, version, "ATTACHMENT_STALE")
        if record.status == "denied" or self._policy.hard_denied(record.real_path):
            self._audit_grant("", nonce, operation, "denied", None)
            return self._issue_failure(operation, version, "ATTACHMENT_DENIED")
        url_hash: str | None = None
        if operation == "preview_network":
            if not target_url:
                raise AttachmentServiceError(
                    "ATTACHMENT_NETWORK_DENIED", "preview_network 授权必须绑定目标 URL"
                )
            try:
                target_url = self._policy.normalize_network_url(target_url)
            except path_policy.NetworkDenied:
                return self._issue_failure(operation, version, "ATTACHMENT_NETWORK_DENIED")
            url_hash = hashlib.sha256(target_url.encode("utf-8")).hexdigest()
        result = self._grants.issue(
            account_id=self._account_id,
            attachment_id=attachment_id,
            operation=operation,
            nonce=nonce,
            policy_version=version,
            preview_session_id=preview_session_id,
            parent_grant_id=parent_grant_id,
            target_url=target_url,
        )
        issued = "issued" if result.grant_id else _FAILURE_RESULTS.get(
            result.error_code or "", "error"
        )
        self._audit_grant(result.grant_id, nonce, operation, issued, url_hash)
        return result

    async def consume_grant(
        self, grant_id: str, nonce: str, *, target_url: str | None = None
    ) -> GrantConsumeResult:
        """原子消费：issued 行先落 checking 做磁盘身份重验（统一回 ready/stale，
        §13.2）；URL 以签发 hash 绑定校验。"""
        row = self._grant_row(grant_id)
        if row is None:
            return GrantConsumeResult(ok=False, code="ATTACHMENT_STALE")
        attachment_id, operation, url_hash, status = row
        if status == "issued":
            self._attachments.mark_status(self._account_id, attachment_id, "checking")
            record = self._attachments.get(self._account_id, attachment_id)
            if record is None or not self._identity_ok(record):
                self._mark_stale(record)
                self._audit_grant(grant_id, nonce, operation, "stale", url_hash)
                return GrantConsumeResult(ok=False, code="ATTACHMENT_STALE", grant_id=grant_id)
            # 上传即同意：消费前重验通过即回 ready（对所有 operation 统一）。
            self._attachments.mark_status(self._account_id, attachment_id, "ready")
        result = self._grants.consume(
            account_id=self._account_id, grant_id=grant_id, nonce=nonce, target_url=target_url
        )
        outcome = "consumed" if result.ok else _FAILURE_RESULTS.get(result.code or "", "error")
        self._audit_grant(grant_id, nonce, operation, outcome, url_hash)
        return result

    # —— resolve（不重复消费；校验行/身份/策略，§13.4） ——

    async def preview_resolve(self, attachment_id: str, preview_session_id: str) -> dict[str, Any]:
        record = self._require(attachment_id)
        if not self._consumed_grant_exists(attachment_id, "preview", preview_session_id):
            raise AttachmentServiceError("ATTACHMENT_STALE", "预览授权不存在或未消费")
        return self._resolve_view(record, preview_session_id=preview_session_id)

    async def system_open_resolve(self, attachment_id: str) -> dict[str, Any]:
        record = self._require(attachment_id)
        if not self._consumed_grant_exists(attachment_id, "system_open", None):
            raise AttachmentServiceError("ATTACHMENT_STALE", "系统打开授权不存在或未消费")
        return self._resolve_view(record)

    # —— 编辑内容通道（§13.8：已消费 edit grant＋身份＋hard deny）——

    async def read_content(
        self, attachment_id: str, grant_id: str, *, nonce: str
    ) -> dict[str, Any]:
        """编辑读链：返回全文与当前 file_identity（仅 text/*，§13.8）。"""
        record = self._require(attachment_id)
        self._require_consumed_edit_grant(attachment_id, grant_id, nonce)
        self._require_editable(record)
        try:
            content = Path(record.real_path).read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            raise AttachmentServiceError(
                "ATTACHMENT_PREVIEW_UNSUPPORTED", "附件不是可读的 UTF-8 文本"
            ) from exc
        return {
            "content": content,
            "mime": record.mime,
            "size": record.size,
            "file_identity": record.file_identity,
        }

    async def write_content(
        self,
        attachment_id: str,
        grant_id: str,
        content: str,
        *,
        base_identity: str,
        nonce: str,
    ) -> dict[str, Any]:
        """编辑写回（§13.8）：base_identity 与当前文件身份不符＝冲突不覆盖；
        通过后同目录 tmp＋``os.replace`` 原子替换并刷新身份/大小。"""
        record = self._require(attachment_id)
        self._require_consumed_edit_grant(attachment_id, grant_id, nonce)
        if self._policy.hard_denied(record.real_path):
            raise AttachmentServiceError("ATTACHMENT_DENIED", "附件路径策略已拒绝")
        if not record.mime.startswith("text/"):
            raise AttachmentServiceError(
                "ATTACHMENT_PREVIEW_UNSUPPORTED", "仅 text/* 附件支持编辑"
            )
        current_identity = self._current_identity(record)
        if current_identity is None:
            self._mark_stale(record)
            raise AttachmentServiceError("ATTACHMENT_STALE", "文件身份已变化或不可读")
        if base_identity != current_identity:
            raise AttachmentServiceError(
                "ATTACHMENT_EDIT_CONFLICT", "文件已被外部改动，拒绝覆盖"
            )
        payload = content.encode("utf-8")
        target = Path(record.real_path)
        temp = target.with_name(f".{target.name}.edit-{secrets.token_hex(6)}.tmp")
        try:
            temp.write_bytes(payload)
            os.replace(temp, target)
        except OSError as exc:
            temp.unlink(missing_ok=True)
            raise AttachmentServiceError(
                "ATTACHMENT_STALE", f"写回失败：{record.name}"
            ) from exc
        canonical = path_policy.canonical_file(record.real_path)
        identity = path_policy.file_identity(
            canonical.real_path, record.device_id, canonical.stat
        )
        self._attachments.refresh_file(
            self._account_id, attachment_id,
            file_identity=identity, size=canonical.size,
        )
        return {"size": canonical.size, "file_identity": identity}

    # —— 清理（§13.6：释放无引用行，不删源文件） ——

    async def cleanup_owner(self, owner: tuple[str, str]) -> int:
        """owner 清理：释放未被消息引用的附件行（已随消息发送的登记行保留）。

        绑定后收尾清理不得删掉消息已引用的附件行——否则模型侧 read_attachment
        与界面附件块同时失去依据（附件行消失即读不到）。
        """
        if not self._attachments.list_by_owner(self._account_id, owner[0], owner[1]):
            return 0
        self._require_reconciled(owner)
        deleted = self._attachments.cleanup_owner(
            self._account_id, owner[0], owner[1], keep_referenced=True
        )
        for attachment_id in deleted:
            self._grants.revoke_for_attachment(attachment_id)
        return len(deleted)

    # —— 内部 ——

    def _require(self, attachment_id: str) -> AttachmentRecord:
        record = self._attachments.get(self._account_id, attachment_id)
        if record is None:
            raise AttachmentServiceError("ATTACHMENT_STALE", "附件不存在或不属于当前账号")
        return record

    def _apply_policy(self, record: AttachmentRecord, *, operation: str) -> AttachmentRecord:
        decision = classify_attachment(self._policy, record, operation=operation)
        return self._attachments.mark_status(
            self._account_id, record.attachment_id, _BEHAVIOR_STATUS[decision.behavior.name]
        )

    def _require_consumed_edit_grant(
        self, attachment_id: str, grant_id: str, nonce: str
    ) -> None:
        """编辑通道入场券：edit 操作且已消费、nonce 绑定、附件一致（§13.8）。"""
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT attachment_id, operation, status, nonce_hash"
                " FROM business_attachment_grant WHERE grant_id=? AND account_id=?",
                (grant_id, self._account_id),
            ).fetchone()
        if row is None or str(row[0]) != attachment_id or str(row[1]) != "edit":
            raise AttachmentServiceError("ATTACHMENT_STALE", "编辑授权不存在或与附件不符")
        if str(row[2]) != "consumed" or nonce_hash_of(nonce) != str(row[3]):
            raise AttachmentServiceError(
                "ATTACHMENT_GRANT_REPLAY", "编辑授权未消费或 nonce 不符"
            )

    def _require_editable(self, record: AttachmentRecord) -> None:
        """编辑读链硬门：hard deny→DENIED；非 text/*→UNSUPPORTED；身份→stale。"""
        if self._policy.hard_denied(record.real_path):
            raise AttachmentServiceError("ATTACHMENT_DENIED", "附件路径策略已拒绝")
        if not record.mime.startswith("text/"):
            raise AttachmentServiceError(
                "ATTACHMENT_PREVIEW_UNSUPPORTED", "仅 text/* 附件支持编辑读取"
            )
        if not self._identity_ok(record):
            self._mark_stale(record)
            raise AttachmentServiceError("ATTACHMENT_STALE", "文件身份已变化或不可读")

    def _current_identity(self, record: AttachmentRecord) -> str | None:
        """磁盘当前文件身份（不可读/非常规文件返回 None）。"""
        try:
            canonical = path_policy.canonical_file(record.real_path)
        except OSError:
            return None
        if not canonical.is_regular:
            return None
        return path_policy.file_identity(
            canonical.real_path, record.device_id, canonical.stat
        )

    def _identity_ok(self, record: AttachmentRecord) -> bool:
        return self._current_identity(record) == record.file_identity

    def _mark_stale(self, record: AttachmentRecord | None) -> None:
        if record is None:
            return
        self._attachments.validate(
            self._account_id, record.attachment_id, status="stale", availability="missing"
        )

    def _resolve_view(
        self, record: AttachmentRecord, *, preview_session_id: str | None = None
    ) -> dict[str, Any]:
        if not self._identity_ok(record):
            self._mark_stale(record)
            raise AttachmentServiceError("ATTACHMENT_STALE", "文件身份已变化或不可读")
        if self._policy.hard_denied(record.real_path):
            raise AttachmentServiceError("ATTACHMENT_DENIED", "附件路径策略已拒绝")
        view: dict[str, Any] = {
            "attachment_id": record.attachment_id,
            "real_path": record.real_path,
            "mime": record.mime,
            "preview_kind": record.preview_kind,
        }
        if preview_session_id is not None:
            view["preview_session_id"] = preview_session_id
        return view

    def _grant_row(self, grant_id: str) -> tuple[str, str, str | None, str] | None:
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT attachment_id, operation, target_url_hash, status"
                " FROM business_attachment_grant WHERE grant_id=?",
                (grant_id,),
            ).fetchone()
        if row is None:
            return None
        url_hash = row[2] if row[2] is None else str(row[2])
        return (str(row[0]), str(row[1]), url_hash, str(row[3]))

    def _consumed_grant_exists(
        self, attachment_id: str, operation: str, preview_session_id: str | None
    ) -> bool:
        # SQLite ``IS ?``：参数 None 即 IS NULL（system_open 行 preview_session_id 恒空）。
        query = (
            "SELECT 1 FROM business_attachment_grant WHERE attachment_id=?"
            " AND operation=? AND status='consumed' AND preview_session_id IS ? LIMIT 1"
        )
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                query, (attachment_id, operation, preview_session_id)
            ).fetchone()
        return row is not None

    def _require_reconciled(self, owner: tuple[str, str]) -> None:
        """dispatching/unknown dispatch 未收口前零改动拒绝（§13.6 先 reconcile）。"""
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT 1 FROM business_chat_dispatch WHERE account_id=? AND owner_type=?"
                " AND owner_id=? AND status IN ('dispatching','unknown') LIMIT 1",
                (self._account_id, owner[0], owner[1]),
            ).fetchone()
        if row is not None:
            raise AttachmentServiceError(
                "SPACE_DELETE_BLOCKED", "存在 dispatching/unknown dispatch，先 reconcile 再清理",
            )

    def _issue_failure(self, operation: str, version: int, code: str) -> GrantIssueResult:
        return GrantIssueResult("", operation, "", version, code)  # 空 grant_id＝签发失败

    def _audit_grant(
        self,
        grant_id: str,
        nonce: str,
        operation: str,
        result: str,
        target_url_hash: str | None,
    ) -> None:
        # 审计只记元数据（§13.4）：不记 nonce 明文/文件正文。
        payload: dict[str, object] = {
            "grant_id": grant_id, "nonce_hash": nonce_hash_of(nonce), "operation": operation,
            "result": result, "target_url_hash": target_url_hash,
        }
        with tx_db(self._db_path) as conn:
            self._audit.append(conn, "attachment.grant", payload)

    @staticmethod
    def _mime_of(real_path: str) -> str:
        guessed, _ = mimetypes.guess_type(real_path)
        return guessed or "application/octet-stream"
