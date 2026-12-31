"""在途轮所有权：恢复扫描不得接管被任意所有者持有的 reply。

- ``acquire_inflight`` 登记一条所有权凭证；``release_inflight`` 按令牌只撤销自身，
  不会清除同一 reply 的其他所有者（handoff 与 run 可并存交接）。
- handoff 凭证分进行中与待接手：调用正常返回受理态后经 ``complete_handoff`` 转为
  待接手，等待官方 ``on_reply`` 接手。
- ``adopt_inflight`` 供官方执行者（admission.on_reply）接手：先登记自身再撤销
  该 reply 的全部 handoff 凭证，保证排队窗口到真正执行的交接无空窗。
- ``reclaim_pending_handoff`` 仅在恢复已核实无交接进行时回收待接手凭证，
  避免官方运行始终未启动时凭证无限期阻断恢复；无云端权威可核实的免计费轮
  由 ``pending_handoff_expired`` 按上界判定。
"""

from __future__ import annotations

import os
import threading
import time
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final, Literal

from uwork_kernel.platform import lifecycle

if TYPE_CHECKING:
    from uwork_kernel.turn.store import PendingReplyRecord, PendingReplyStore

OwnerKind = Literal["handoff", "handoff_pending", "run"]
_HANDOFF_KINDS: Final[frozenset[str]] = frozenset({"handoff", "handoff_pending"})
_ACTIVE_KINDS: Final[frozenset[str]] = frozenset({"handoff", "run"})

_LOCK = threading.Lock()
_CLAIMS: dict[str, dict[int, OwnerKind]] = {}
_PENDING_SINCE: dict[int, float] = {}
_NEXT_TOKEN = 0


@dataclass(frozen=True, slots=True)
class InflightClaim:
    """单次在途所有权凭证（令牌隔离，释放只撤销自身）。"""

    reply_id: str
    token: int
    kind: OwnerKind


def acquire_inflight(reply_id: str, kind: OwnerKind = "run") -> InflightClaim:
    global _NEXT_TOKEN
    with _LOCK:
        _NEXT_TOKEN += 1
        claim = InflightClaim(reply_id, _NEXT_TOKEN, kind)
        _CLAIMS.setdefault(reply_id, {})[claim.token] = kind
        return claim


def complete_handoff(claim: InflightClaim, *, keep: bool) -> None:
    """调用返回后处置自身交接凭证：受理态转待接手，其余立即释放。"""
    if not keep:
        release_inflight(claim)
        return
    with _LOCK:
        owners = _CLAIMS.get(claim.reply_id)
        if owners is None or owners.get(claim.token) != "handoff":
            return
        owners[claim.token] = "handoff_pending"
        _PENDING_SINCE[claim.token] = time.monotonic()


def adopt_inflight(reply_id: str, kind: OwnerKind = "run") -> InflightClaim:
    """执行者接手：同一临界区内登记自身并撤销该 reply 的全部 handoff 凭证。"""
    global _NEXT_TOKEN
    with _LOCK:
        _NEXT_TOKEN += 1
        claim = InflightClaim(reply_id, _NEXT_TOKEN, kind)
        owners: dict[int, OwnerKind] = dict(_CLAIMS.get(reply_id, {}))
        for token, owner_kind in list(owners.items()):
            if owner_kind in _HANDOFF_KINDS:
                del owners[token]
                _PENDING_SINCE.pop(token, None)
        owners[claim.token] = kind
        _CLAIMS[reply_id] = owners
        return claim


def release_inflight(claim: InflightClaim) -> None:
    with _LOCK:
        owners = _CLAIMS.get(claim.reply_id)
        if owners is None or owners.pop(claim.token, None) is None:
            return
        _PENDING_SINCE.pop(claim.token, None)
        if not owners:
            _CLAIMS.pop(claim.reply_id, None)


def is_inflight(reply_id: str) -> bool:
    with _LOCK:
        return bool(_CLAIMS.get(reply_id))


def blocks_recovery(reply_id: str) -> bool:
    """进行中的调用或执行者持有所有权：恢复必须整体跳过。"""
    with _LOCK:
        return any(
            kind in _ACTIVE_KINDS for kind in _CLAIMS.get(reply_id, {}).values()
        )


def has_pending_handoff(reply_id: str) -> bool:
    with _LOCK:
        return any(
            kind == "handoff_pending" for kind in _CLAIMS.get(reply_id, {}).values()
        )


def reclaim_pending_handoff(reply_id: str) -> bool:
    """核实无交接进行后回收待接手凭证；不触进行中交接与执行者凭证。"""
    with _LOCK:
        owners = _CLAIMS.get(reply_id)
        if not owners:
            return False
        removed = [token for token, kind in owners.items() if kind == "handoff_pending"]
        for token in removed:
            del owners[token]
            _PENDING_SINCE.pop(token, None)
        if removed and not owners:
            _CLAIMS.pop(reply_id, None)
        return bool(removed)


def pending_handoff_expired(reply_id: str, max_age_seconds: float) -> bool:
    """该 reply 的待接手凭证是否都已超过上界；无待接手凭证返回 False。"""
    with _LOCK:
        since = [
            _PENDING_SINCE[token]
            for token, kind in _CLAIMS.get(reply_id, {}).items()
            if kind == "handoff_pending" and token in _PENDING_SINCE
        ]
    return bool(since) and all(
        time.monotonic() - value >= max_age_seconds for value in since
    )


def fresh_owned_record(
    store: PendingReplyStore,
    reply_id: str,
    expected_local_version: int,
    *,
    allow_pending_handoff: bool = False,
) -> PendingReplyRecord | None:
    """异步读取后/副作用前复核：在途、已收口或本地版本已变即视为过期观测。"""
    with _LOCK:
        kinds = set(_CLAIMS.get(reply_id, {}).values())
    if kinds and (
        not allow_pending_handoff or any(kind != "handoff_pending" for kind in kinds)
    ):
        return None
    latest = store.get(reply_id)
    if latest is None or latest.local_version != expected_local_version:
        return None
    if latest.run_state in ("terminal", "admission_rejected"):
        return None
    return latest


def foreign_live_owner(record: PendingReplyRecord) -> bool:
    """轮次是否归属另一存活内核进程（pid＋启动墙钟双要素）。"""
    pid, epoch = record.owner_pid, record.owner_epoch
    if pid is None:
        return False  # 历史未登记：按可接管处理
    if pid == os.getpid() and (epoch is None or epoch == lifecycle.owner_epoch()):
        return False
    return lifecycle.process_running(pid, epoch)
