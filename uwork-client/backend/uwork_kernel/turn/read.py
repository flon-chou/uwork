"""轮次聚合读（聊天窗口重设计 Task 6；设计 §12）。

``GET /v1/chat/{session_id}/rounds/{reply_id}`` 的服务层：校验 reply→session
归属（pending 行即本账号绑定；不存在/不匹配一律同形 404，不泄露存在性）→

- nonbillable / admission_rejected：本地形状（version_source=local，金额零值、
  precision=unknown、next_poll=null）；
- batch yes：读云端 ``RoundReadResponse`` 并映射（status 收敛到 RoundSummary
  值域、execution_state 透传、next_poll_after_ms 透传）；
- batch unknown、云端不可达或 404（R-15：404 存在性未知）：返回 syncing，不改
  判 nonbillable，不写任何状态。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Final

from uwork_kernel.turn.ledger import CloudRoundUnavailable
from uwork_kernel.turn.monitor import monitor_view
from uwork_kernel.turn.store import PendingReplyRecord, PendingReplyStore

# 云端批次状态 → RoundSummary.status 值域收敛（§2.3：closed/stopped/expired 均 closed）
_CLOUD_STATUS_MAP: Final[dict[str, str]] = {
    "open": "open",
    "closing": "closing",
    "closed": "closed",
    "stopped": "closed",
    "expired": "closed",
}
# execution_state 透传值域（RoundSummary 联合类型）
_EXECUTION_STATES: Final[frozenset[str]] = frozenset(
    {"running", "awaiting_permission", "waiting_admission", "terminal"}
)
# precision_summary 透传值域（§12.2 严格口径值域）
_PRECISIONS: Final[frozenset[str]] = frozenset({"final", "estimated", "mixed", "unknown"})
_ZERO_AMOUNTS: Final[tuple[str, ...]] = (
    "observed_credits",
    "accrued_credits",
    "settled_credits",
    "platform_covered_credits",
)


class RoundReadService:
    """单账号轮读聚合；读操作只映射不写状态。"""

    def __init__(
        self,
        *,
        account_id: str,
        db_path: Path,
        cloud: Any,
        pending: PendingReplyStore,
    ) -> None:
        self._account = account_id
        self._db_path = db_path
        self._cloud = cloud
        self._pending = pending

    async def round(self, session_id: str, reply_id: str) -> dict[str, Any]:
        """聚合读（归属校验失败抛 LookupError，路由层映射同形 404）。"""
        record = self._pending.get(reply_id)
        if record is None or record.session_id != session_id:
            raise LookupError(reply_id)  # 404 同形：不存在/跨会话不可区分
        if record.run_state == "admission_rejected":
            return _local_shape(record, "admission_rejected")
        if not record.billable or record.batch_state == "no":
            return _local_shape(record, "nonbillable")
        if record.batch_state != "yes":
            return _syncing_shape(record)
        try:
            cloud_round: dict[str, Any] | None = await self._cloud.get_round(reply_id)
        except CloudRoundUnavailable:
            cloud_round = None  # R-15：404 存在性未知，轮读是读操作——syncing 即可
        # 云端轮读是异步边界：期间可能已落终态/计时，本地投影须按最新行重组
        latest = self._pending.get(reply_id) or record
        if cloud_round is None:
            return _syncing_shape(latest)
        return {**_cloud_shape(reply_id, cloud_round), **monitor_view(latest)}


def _local_shape(record: PendingReplyRecord, status: str) -> dict[str, Any]:
    """本地形状：免计费/拒绝轮的零金额投影（version_source=local）。

    ``worked_ms``/``segment_started_at``＝净执行时长（2026-12-01 五轮反馈）：
    running 轮附当前段起点供 live 合成；终态段起点为 NULL、累计值定格。
    """
    view: dict[str, Any] = {
        **monitor_view(record),
        "reply_id": record.reply_id,
        "status": status,
        "state_version": record.local_version,
        "version_source": "local",
        "effective_balance": "0",
        "effective_quota": None,
        "precision_summary": "unknown",
        "expires_at": record.expires_at,
        "next_poll_after_ms": None,
        "worked_ms": record.worked_ms,
        "segment_started_at": record.segment_started_at,
    }
    if record.run_state in _EXECUTION_STATES:
        view["execution_state"] = record.run_state
    for field in _ZERO_AMOUNTS:
        view[field] = "0"
    return view


def _syncing_shape(record: PendingReplyRecord) -> dict[str, Any]:
    """syncing 形状：批次认知未定/云端不可读，金额待核对。"""
    view = _local_shape(record, "syncing")
    view["expires_at"] = record.expires_at
    return view


def _cloud_shape(reply_id: str, cloud_round: dict[str, Any]) -> dict[str, Any]:
    """云端 RoundReadResponse → RoundSummary 映射（version_source=cloud）。"""
    status = _CLOUD_STATUS_MAP.get(str(cloud_round.get("status") or ""), "error")
    precision = str(cloud_round.get("precision_summary") or "")
    version = cloud_round.get("state_version")
    view: dict[str, Any] = {
        "reply_id": reply_id,
        "status": status,
        "state_version": version if isinstance(version, int) else 0,
        "version_source": "cloud",
        "effective_balance": _text_of(cloud_round.get("effective_balance")),
        "effective_quota": cloud_round.get("effective_quota"),
        "precision_summary": precision if precision in _PRECISIONS else "unknown",
        "expires_at": _text_of(cloud_round.get("expires_at")),
        "next_poll_after_ms": _int_of(cloud_round.get("next_poll_after_ms")),
    }
    execution_state = str(cloud_round.get("execution_state") or "")
    if execution_state in _EXECUTION_STATES:
        view["execution_state"] = execution_state
    for field in _ZERO_AMOUNTS:
        view[field] = _text_of(cloud_round.get(field))
    return view


def _text_of(value: Any) -> str | None:
    return str(value) if value is not None else None


def _int_of(value: Any) -> int | None:
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    return None
