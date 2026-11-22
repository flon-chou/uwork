"""偏好缓存与写入契约（§3.11.1；自 model_preference.py 拆出——单文件上限拆分，
随泳道 c）。

``PreferenceStore``：``system_preference_cache`` 读写全契约——
- ``payload_json`` 双域（model/capability）独立云端版本；
- ``pending_write_json`` 离线暂存（完整目标值＋local_write_id＋written_at），
  ``has_unsynced_write=1`` 不静默丢失；
- 重连重放 ``replay_pending`` 成功仅清除被确认 local_write_id（重放期间
  新编辑不丢）；失败保留并报告未同步；
- 多端后写胜出：云端回包整域覆盖（``refresh_from_cloud``）；
- 60s 内存缓存（§9.3 中间件取偏好通道，TTL 过期重读 SQLite）。
"""

from __future__ import annotations

import contextlib
import datetime as dt
import json
import secrets
import sqlite3
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

# 偏好内存缓存时长（§9.3：中间件工厂按账号取偏好，60s 缓存）
PREFERENCE_TTL_SECONDS = 60.0

_MODEL_DOMAIN = "model"
_CAPABILITY_DOMAIN = "capability"


@dataclass(frozen=True)
class RoundPreference:
    """一轮生效的偏好（保存端已钳位后的目标值；中间件与缓存共用载体）。"""

    thinking: bool | None = None
    level: str | None = None
    display: bool | None = None
    window_tokens: int | None = None

# ---------------------------------------------------------------------------
# 本地缓存契约（§3.11.1）
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class PendingWrite:
    """一条离线暂存写（按域独立，重放仅清被确认 local_write_id）。"""

    domain: str
    value: dict[str, Any]
    local_write_id: str
    written_at: str


class PreferenceStore:
    """``system_preference_cache`` 读写＋60s 内存缓存（单账号运行时）。

    - ``refresh_from_cloud``：云端 GET/PUT 成功后事务外刷新对应域缓存
      （多端后写胜出：以云端回包为准整域覆盖）。
    - ``stage_offline_write``：断网写暂存（完整目标值＋local_write_id），
      置 ``has_unsynced_write=1``，不静默丢失。
    - ``replay_pending``：重连重放当前待写目标；成功仅清除被确认的
      local_write_id（重放期间的新编辑不丢），失败保留并报告未同步。
    """

    def __init__(
        self,
        db_path: Path,
        account_id: str,
        clock: Callable[[], float] = time.monotonic,
        ttl_seconds: float = PREFERENCE_TTL_SECONDS,
    ) -> None:
        self._db_path = db_path
        self._account_id = account_id
        self._clock = clock
        self._ttl = ttl_seconds
        self._memo: dict[str, tuple[float, dict[str, Any]]] = {}

    # —— 读取（60s 内存缓存 → SQLite）——

    def model_domain(self) -> dict[str, Any]:
        """模型偏好域 ``{pref_version, value}``（无行→空对象＋版本 0）。"""
        return self._domain(_MODEL_DOMAIN)

    def capability_domain(self) -> dict[str, Any]:
        return self._domain(_CAPABILITY_DOMAIN)

    def current_preference(self, model_name: str) -> RoundPreference | None:
        """逐模型覆盖优先，其次默认档（§9.7 自定义页签语义的服务端镜像）。"""
        domain = self.model_domain()
        value = domain.get("value") or {}
        entry = (value.get("overrides") or {}).get(model_name) or (
            value.get("defaults") or {}
        )
        if not entry:
            return None
        return RoundPreference(
            thinking=entry.get("thinking"),
            level=entry.get("level"),
            display=entry.get("display"),
            window_tokens=entry.get("window_tokens"),
        )

    def _domain(self, domain: str) -> dict[str, Any]:
        now = self._clock()
        memo = self._memo.get(domain)
        if memo is not None and now - memo[0] < self._ttl:
            return memo[1]
        payload = self._read_payload()
        result = payload.get(domain) or {"pref_version": 0}
        self._memo[domain] = (now, result)
        return result

    # —— 云端同步 ——

    def refresh_from_cloud(
        self,
        domain: str,
        pref_version: int,
        value: dict[str, Any] | list[str],
    ) -> None:
        """云端保存成功/拉取成功后刷新对应域缓存（§3.11.1 事务外刷新）。"""
        self._mutate(
            lambda payload: payload.__setitem__(
                domain, {"pref_version": pref_version, "value": value}
            )
        )
        self._memo.pop(domain, None)

    async def replay_pending(
        self,
        put: Callable[[str, dict[str, Any] | list[str]], Awaitable[dict[str, Any]]],
    ) -> dict[str, str]:
        """重连重放：逐域调用云端 PUT；成功仅清被确认 local_write_id。

        ``put`` 返回云端回包（含 pref_version）；重放期间产生的新编辑
        （local_write_id 不同）不被清除。
        """
        report: dict[str, str] = {}
        pending: dict[str, dict[str, Any]] = json.loads(
            self._column("pending_write_json") or "{}"
        )
        for domain, entry in list(pending.items()):
            target = entry["value"]
            try:
                result = await put(domain, target)
            except Exception:
                report[domain] = "unsynced"
                continue
            # 重放期间再编辑：仅当 pending 里的 local_write_id 未变才清除
            latest: dict[str, Any] = json.loads(
                self._column("pending_write_json") or "{}"
            )
            if latest.get(domain, {}).get("local_write_id") == entry["local_write_id"]:
                pending_latest = dict(latest)
                pending_latest.pop(domain, None)
                self._mutate_columns(
                    pending_write_json=json.dumps(pending_latest, ensure_ascii=False),
                    has_unsynced_write=1 if pending_latest else 0,
                )
            self.refresh_from_cloud(
                domain, int(result.get("pref_version", 0)), target
            )
            report[domain] = "synced"
        return report

    # —— 离线暂存 ——

    def stage_offline_write(
        self, domain: str, value: dict[str, Any] | list[str]
    ) -> str:
        """断网写暂存（完整目标值＋local_write_id＋written_at），不静默丢失。"""
        local_write_id = secrets.token_hex(8)
        pending: dict[str, dict[str, Any]] = json.loads(
            self._column("pending_write_json") or "{}"
        )
        pending[domain] = {
            "value": value,
            "local_write_id": local_write_id,
            "written_at": dt.datetime.now(dt.UTC).isoformat(),
        }
        self._mutate_columns(
            pending_write_json=json.dumps(pending, ensure_ascii=False),
            has_unsynced_write=1,
        )
        self._memo.pop(domain, None)
        return local_write_id

    def pending_writes(self) -> dict[str, PendingWrite]:
        raw = self._pending_raw()
        return {
            domain: PendingWrite(
                domain=domain,
                value=entry["value"],
                local_write_id=entry["local_write_id"],
                written_at=entry["written_at"],
            )
            for domain, entry in raw.items()
        }

    def has_unsynced_write(self) -> bool:
        return bool(self._column("has_unsynced_write"))

    def fetched_at(self) -> str | None:
        value = self._column("fetched_at")
        return str(value) if value is not None else None

    # —— SQLite 基础 ——

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self._db_path)
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

    def _row(self) -> sqlite3.Row | None:
        with contextlib.closing(self._connect()) as conn:
            conn.row_factory = sqlite3.Row
            row = conn.execute(
                "SELECT * FROM system_preference_cache WHERE account_id=?",
                (self._account_id,),
            ).fetchone()
            return row if isinstance(row, sqlite3.Row) else None

    def _column(self, name: str) -> Any:
        row = self._row()
        return None if row is None else row[name]

    def _read_payload(self) -> dict[str, Any]:
        raw = self._column("payload_json")
        return json.loads(raw) if raw else {}

    def _pending_raw(self) -> dict[str, dict[str, Any]]:
        raw = self._column("pending_write_json")
        return json.loads(raw) if raw else {}

    def _ensure_row(self, conn: sqlite3.Connection) -> None:
        conn.execute(
            "INSERT OR IGNORE INTO system_preference_cache"
            " (account_id, payload_json, pref_version, pending_write_json,"
            "  has_unsynced_write, fetched_at)"
            " VALUES (?, '{}', 0, '{}', 0, ?)",
            (self._account_id, dt.datetime.now(dt.UTC).isoformat()),
        )

    def _mutate(self, fn: Callable[[dict[str, Any]], None]) -> None:
        with contextlib.closing(self._connect()) as conn:
            with conn:
                self._ensure_row(conn)
                payload = json.loads(
                    conn.execute(
                        "SELECT payload_json FROM system_preference_cache"
                        " WHERE account_id=?",
                        (self._account_id,),
                    ).fetchone()[0]
                )
                fn(payload)
                conn.execute(
                    "UPDATE system_preference_cache SET payload_json=?"
                    " WHERE account_id=?",
                    (json.dumps(payload, ensure_ascii=False), self._account_id),
                )

    def _mutate_columns(self, **columns: Any) -> None:
        with contextlib.closing(self._connect()) as conn:
            with conn:
                self._ensure_row(conn)
                sets = ", ".join(f"{k}=?" for k in columns)
                conn.execute(
                    f"UPDATE system_preference_cache SET {sets} WHERE account_id=?",
                    (*columns.values(), self._account_id),
                )


# ---------------------------------------------------------------------------
