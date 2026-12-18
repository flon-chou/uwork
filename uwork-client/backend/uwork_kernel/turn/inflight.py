"""在途轮所有权：恢复扫描不得接管被任意所有者持有的 reply。

- ``acquire_inflight`` 登记一条所有权凭证；``release_inflight`` 按令牌只撤销自身，
  不会清除同一 reply 的其他所有者（handoff 与 run 可并存交接）。
- ``adopt_inflight`` 供官方执行者（admission.on_reply）接手：先登记自身再撤销
  该 reply 的全部 handoff 凭证，保证排队窗口到真正执行的交接无空窗。
"""

from __future__ import annotations

import threading
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal

if TYPE_CHECKING:
    from uwork_kernel.turn.store import PendingReplyRecord, PendingReplyStore

OwnerKind = Literal["handoff", "run"]

_LOCK = threading.Lock()
_CLAIMS: dict[str, dict[int, OwnerKind]] = {}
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


def adopt_inflight(reply_id: str, kind: OwnerKind = "run") -> InflightClaim:
    """执行者接手：同一临界区内登记自身并撤销该 reply 的 handoff 交接凭证。"""
    global _NEXT_TOKEN
    with _LOCK:
        _NEXT_TOKEN += 1
        claim = InflightClaim(reply_id, _NEXT_TOKEN, kind)
        owners: dict[int, OwnerKind] = dict(_CLAIMS.get(reply_id, {}))
        for token, owner_kind in list(owners.items()):
            if owner_kind == "handoff":
                del owners[token]
        owners[claim.token] = kind
        _CLAIMS[reply_id] = owners
        return claim


def release_inflight(claim: InflightClaim) -> None:
    with _LOCK:
        owners = _CLAIMS.get(claim.reply_id)
        if owners is None or owners.pop(claim.token, None) is None:
            return
        if not owners:
            _CLAIMS.pop(claim.reply_id, None)


def is_inflight(reply_id: str) -> bool:
    with _LOCK:
        return bool(_CLAIMS.get(reply_id))


def fresh_owned_record(
    store: PendingReplyStore, reply_id: str, expected_local_version: int,
) -> PendingReplyRecord | None:
    """异步读取后/副作用前复核：在途、已收口或本地版本已变即视为过期观测。"""
    if is_inflight(reply_id):
        return None
    latest = store.get(reply_id)
    if latest is None or latest.local_version != expected_local_version:
        return None
    if latest.run_state in ("terminal", "admission_rejected"):
        return None
    return latest
