"""轮外模型调用的辅助轮（§5.13.1/§8.19.6；ADR-032）。

- 合成轮标识 ``aux_``＋12 位 base32 小写（``^aux_[a-z2-7]{12}$``），
  ``session_id`` 为空串，承载真实 ``space_id`` 与真实 ``model_id``。
- 预检携 ``round_kind="auxiliary"``；被拒不启动任何模型调用、不重试。
- 本地 ``business_pending_reply`` 行 ``round_kind='auxiliary'``；完成后由
  创建方显式收口（统一封账 `RoundCloseCoordinator`＋settle outbox 同构）。
- 预检成功即 running，无 HITL；模型调用经网关逐调用带该辅助轮归属头。
"""

from __future__ import annotations

import re
import secrets
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from uwork_kernel.platform.errors import CodeMessageError
from uwork_kernel.turn.contract import (
    CLOUD_TERMINAL_STATUSES,
    BatchState,
    RunState,
    expires_at_elapsed,
    product_state_of_finished,
    record_expires_at,
)
from uwork_kernel.turn.inflight import acquire_inflight, release_inflight
from uwork_kernel.turn.ledger import (
    BILLING_CONCURRENCY_LIMIT,
    BILLING_INSUFFICIENT_CREDIT,
    BILLING_PRECHECK_REQUIRED,
    BILLING_QUOTA_EXCEEDED,
    BILLING_ROUND_INVALID,
    BILLING_SUBJECT_SUSPENDED,
    parse_precheck,
)
from uwork_kernel.turn.round import RoundCloseCoordinator
from uwork_kernel.turn.store import (
    PendingReplyRecord,
    PendingReplyStateError,
    PendingReplyStore,
)

AUX_REPLY_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567"
AUX_REPLY_SUFFIX_LENGTH = 12
_AUX_REPLY_PATTERN = re.compile(r"^aux_[a-z2-7]{12}$")

_REJECT_DETAIL = {
    BILLING_INSUFFICIENT_CREDIT: "积分余额不足，辅助轮未启动",
    BILLING_QUOTA_EXCEEDED: "额度已耗尽，辅助轮未启动",
    BILLING_SUBJECT_SUSPENDED: "主体状态不可用，辅助轮未启动",
    BILLING_CONCURRENCY_LIMIT: "并发名额已满，辅助轮未启动",
}


def new_auxiliary_reply_id() -> str:
    """生成辅助轮合成轮标识（aux_＋12 位 base32 小写）。"""
    suffix = "".join(
        secrets.choice(AUX_REPLY_ALPHABET) for _ in range(AUX_REPLY_SUFFIX_LENGTH)
    )
    return f"aux_{suffix}"


def is_auxiliary_reply_id(reply_id: str) -> bool:
    """第二判据：合成轮标识形状（须与 round_kind 与空 session_id 一致）。"""
    return bool(_AUX_REPLY_PATTERN.fullmatch(reply_id))


def is_consistent_auxiliary(record: PendingReplyRecord) -> bool:
    """辅助轮两判据一致性（不一致时 fail-closed）。"""
    return (
        record.round_kind == "auxiliary"
        and is_auxiliary_reply_id(record.reply_id)
        and record.session_id == ""
    )


def auxiliary_mode_of(record: PendingReplyRecord) -> str | None:
    """轮类型判定：chat / auxiliary；两判据不一致返回 None（fail-closed）。"""
    kind_auxiliary = record.round_kind == "auxiliary"
    looks_auxiliary = (
        is_auxiliary_reply_id(record.reply_id) and record.session_id == ""
    )
    if kind_auxiliary != looks_auxiliary:
        return None
    return "auxiliary" if kind_auxiliary else "chat"


async def precheck_round(cloud: Any, record: PendingReplyRecord, official: Any = None) -> Any:
    """按轮类型发起预检（辅助轮携 round_kind=auxiliary 与空 session；团队 chat 轮携并发组）。"""
    if record.round_kind == "auxiliary":
        return await cloud.precheck(
            record.reply_id,
            None,
            record.space_id,
            record.model_id,
            round_kind="auxiliary",
        )
    resolver = getattr(official, "team_group_of", None)
    concurrency_group = (
        await resolver(record.session_id) if resolver is not None else None
    )
    extra: dict[str, Any] = (
        {"concurrency_group": concurrency_group} if concurrency_group else {}
    )
    return await cloud.precheck(
        record.reply_id, record.session_id, record.space_id, record.model_id, **extra
    )


async def recover_auxiliary_round(recovery: Any, record: PendingReplyRecord) -> None:
    """辅助轮恢复：不做官方探测/中断，仅云端轮读与租期过期收敛。"""
    if (owned := recovery._owned(record)) is None:
        return
    record = owned
    if (
        record.billable
        and record.admission_status in ("in_progress", "unknown")
        and record.batch_state == BatchState.UNKNOWN
    ):
        refreshed = await recovery._reprecheck(record)
        if refreshed is None:
            return
        record = refreshed
        if record.run_state in ("terminal", "admission_rejected"):
            return
        if record.admission_status == "accepted":
            await recovery._mark_terminal(record, "interrupted", "interrupted", None)
            return
    cloud_round = (
        await recovery._cloud_round(record.reply_id) if record.billable else None
    )
    if cloud_round is not None:
        remote_kind = cloud_round.get("round_kind")
        if isinstance(remote_kind, str) and remote_kind and remote_kind != "auxiliary":
            return  # 云端轮类型与本地辅助轮不一致：fail-closed
        status = str(cloud_round.get("status") or "")
        if status in CLOUD_TERMINAL_STATUSES:
            finished = cloud_round.get("finished_reason")
            stop = cloud_round.get("stop_reason")
            await recovery._mark_terminal(
                record,
                product_state_of_finished(str(finished) if finished else None),
                str(finished) if finished else "error",
                str(stop) if stop else None,
            )
            return
    if (
        record.billable
        and record.expires_at is not None
        and expires_at_elapsed(record.expires_at)
    ):
        await recovery._mark_terminal(record, "expired", "interrupted", "expired")
        return


def seed_auxiliary_reply_hint(models: Any, reply_id: str) -> None:
    """把辅助轮合成轮标识种入记忆模型与向量模型的归属槽位。"""
    for model in (models.chat_model, models.embedding_model):
        if hasattr(model, "reply_hint"):
            model.reply_hint = reply_id


class AuxiliaryRoundError(CodeMessageError):
    """辅助轮建轮/收口显式失败（预检拒绝或未决）。"""

    def __init__(self, code: str, message: str, *, status_code: int = 409) -> None:
        super().__init__(code, message)
        self.status_code = status_code


class AuxiliaryRoundService:
    """辅助轮唯一建轮/收口服务（预检→本地登记→显式收口）。"""

    def __init__(
        self,
        *,
        billing: Any,
        pending: PendingReplyStore,
        coordinator: RoundCloseCoordinator,
        db_path: Path,
    ) -> None:
        self._billing = billing
        self._pending = pending
        self._coordinator = coordinator
        self._db_path = db_path

    @asynccontextmanager
    async def open(self, *, space_id: str, model_id: str) -> AsyncIterator[str]:
        """开辅助轮：预检 accepted 才产出 reply_id；退出时显式收口。"""
        reply_id = new_auxiliary_reply_id()
        record = self._pending.upsert_started(
            reply_id,
            "",
            space_id=space_id,
            model_id=model_id,
            billable=True,
            batch_state=BatchState.UNKNOWN,
            admission_status="in_progress",
            round_kind="auxiliary",
        )
        claim = acquire_inflight(reply_id, "run")
        try:
            await self._admit(record, space_id, model_id)
            try:
                yield reply_id
            except BaseException:
                try:
                    await self._mark(reply_id, "error", "error", "error")
                except Exception:
                    pass
                raise
            else:
                await self._mark(reply_id, "completed", "completed", None)
        finally:
            release_inflight(claim)

    async def _admit(
        self, record: PendingReplyRecord, space_id: str, model_id: str
    ) -> None:
        try:
            response = await self._billing.precheck(
                record.reply_id,
                None,
                space_id,
                model_id,
                round_kind="auxiliary",
            )
        except Exception:
            response = None
        verdict = parse_precheck(response)
        if verdict.kind == "rejected":
            code = verdict.code or BILLING_ROUND_INVALID
            await self._coordinator.mark_terminal(
                record.reply_id,
                product_state="admission_rejected",
                finished_reason=None,
                stop_reason=code,
                expected_local_version=record.local_version,
            )
            raise AuxiliaryRoundError(
                code,
                _REJECT_DETAIL.get(code, f"云端预检拒绝（{code}）：辅助轮未启动"),
            )
        if verdict.kind == "unknown":
            try:
                self._pending.transition(
                    record.reply_id,
                    batch_state=BatchState.UNKNOWN,
                    admission_status="unknown",
                    expected_local_version=record.local_version,
                )
            except PendingReplyStateError:
                pass
            raise AuxiliaryRoundError(
                BILLING_PRECHECK_REQUIRED,
                "云端预检未决（网络/5xx）：辅助轮未启动任何模型调用",
                status_code=503,
            )
        try:
            self._pending.transition(
                record.reply_id,
                run_state=RunState.RUNNING,
                batch_state=BatchState.YES,
                admission_status="accepted",
                expected_local_version=record.local_version,
            )
        except PendingReplyStateError as exc:
            raise AuxiliaryRoundError(
                BILLING_ROUND_INVALID, "辅助轮本地登记状态冲突", status_code=503
            ) from exc
        record_expires_at(self._db_path, record.reply_id, verdict.expires_at)

    async def _mark(
        self,
        reply_id: str,
        product_state: str,
        finished_reason: str,
        stop_reason: str | None,
    ) -> None:
        await self._coordinator.mark_terminal(
            reply_id,
            product_state=product_state,
            finished_reason=finished_reason,
            stop_reason=stop_reason,
        )
