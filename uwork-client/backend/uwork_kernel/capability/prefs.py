"""账号启用偏好与云端偏好通道（T-b04；§3.11.1/§3.18；2026-12-02 R2 拆分承载 GUARDRAIL-16）。

本地缓存（platform.db system_preference_cache）收敛/回写与云端偏好/组织 HTTP 通道；
启停的装配副作用在 capability_assembly，本模块只做偏好读写。
"""

from __future__ import annotations

import contextlib
import json
import sqlite3
from collections.abc import Callable
from pathlib import Path

PrefGet = Callable[[str], dict[str, object]]
PrefPut = Callable[[str, dict[str, object]], dict[str, object]]
OrgFetch = Callable[[str], dict[str, object] | None]


def enabled_of(payload: dict[str, object]) -> list[str]:
    raw = payload.get("enabled_capability_ids", [])
    return [str(item) for item in raw] if isinstance(raw, list) else []


def drop_cached_enabled(account_dir: Path, capability_id: str) -> bool:
    """本地启用缓存收敛（删失效 ID）；返回是否变更。"""
    with contextlib.closing(sqlite3.connect(account_dir / "platform.db")) as conn:
        row = conn.execute(
            "SELECT payload_json FROM system_preference_cache WHERE account_id=?",
            (account_dir.name,)).fetchone()
        if row is None:
            return False
        try:
            payload = json.loads(str(row[0]))
        except json.JSONDecodeError:
            return False
        capability = payload.get("capability")
        enabled = capability.get("enabled_capability_ids") \
            if isinstance(capability, dict) else None
        if not isinstance(enabled, list) or capability_id not in enabled:
            return False
        capability["enabled_capability_ids"] = [x for x in enabled if x != capability_id]
        with conn:
            conn.execute(
                "UPDATE system_preference_cache SET payload_json=? WHERE account_id=?",
                (json.dumps(payload), account_dir.name))
    return True


def write_preference_cache(account_dir: Path, cloud_result: dict[str, object]) -> None:
    """云端保存成功后事务外刷新本地缓存（§3.11.1 契约）。"""
    with contextlib.closing(sqlite3.connect(
            account_dir / "platform.db")) as conn:
        row = conn.execute(
            "SELECT payload_json FROM system_preference_cache"
            " WHERE account_id=?", (account_dir.name,)).fetchone()
        payload = json.loads(str(row[0])) if row else {"model": {}}
        version = cloud_result.get("pref_version", 0)
        payload["capability"] = {
            "pref_version": version,
            "enabled_capability_ids": enabled_of(cloud_result)}
        with conn:
            conn.execute(
                "INSERT OR REPLACE INTO system_preference_cache"
                " (account_id, payload_json, pref_version, fetched_at)"
                " VALUES (?, ?, ?, datetime('now'))",
                (account_dir.name, json.dumps(payload),
                 (version if isinstance(version, int) else 0) + 1000))


def _pref_http(server_url: str, method: str, path: str, token: str,
               payload: dict[str, object] | None = None) -> dict[str, object] | None:
    """云端偏好/组织请求（404→None，其余非 200 抛 OSError）；令牌归一 Bearer 前缀。"""
    import httpx

    auth = token if " " in token else f"Bearer {token}"
    response = httpx.request(method, f"{server_url}{path}",
                             headers={"Authorization": auth}, json=payload,
                             trust_env=False, timeout=10)
    if response.status_code == 404:
        return None
    if response.status_code != 200:
        raise OSError(f"云端请求失败：{path} {response.status_code}")
    return dict(response.json())


def pref_defaults(server_url: str) -> tuple[PrefGet, PrefPut, OrgFetch]:
    """云端偏好读写与组织核验默认通道（令牌归一 Bearer；未登录/404 按失败处理）。"""
    def get(token: str) -> dict[str, object]:
        data = _pref_http(server_url, "GET", "/api/v1/me/capability-preferences", token)
        if data is None:
            raise OSError("云端偏好读取失败：404")
        return data

    def put(token: str, payload: dict[str, object]) -> dict[str, object]:
        data = _pref_http(server_url, "PUT", "/api/v1/me/capability-preferences",
                          token, payload)
        if data is None:
            raise OSError("云端偏好写入失败：404")
        return data

    def org(token: str) -> dict[str, object] | None:
        return _pref_http(server_url, "GET", "/api/v1/me/organization", token)

    return get, put, org


def converge_enabled(account_dir: Path, capability_id: str, *,
                     pref_get: PrefGet | None = None, pref_put: PrefPut | None = None,
                     token: str = "") -> dict[str, object]:
    """卸载后启用偏好失效 ID 收敛（§3.18 D11）：本地缓存必收敛；云端可达则回写。

    云端不可达不静默丢失：本地已收敛、preference_synced=false 并附原因。
    """
    local = drop_cached_enabled(account_dir, capability_id)
    if pref_get is None or pref_put is None or not token:
        return {"enabled_converged": local, "preference_synced": False}
    try:
        raw = pref_get(token).get("enabled_capability_ids", [])
        enabled = [str(x) for x in raw] if isinstance(raw, list) else []
        if capability_id not in enabled:
            return {"enabled_converged": local, "preference_synced": True}
        result = pref_put(token, {"enabled_capability_ids": [
            item for item in enabled if item != capability_id]})
        write_preference_cache(account_dir, result)
        return {"enabled_converged": True, "preference_synced": True}
    except (OSError, ValueError) as exc:
        return {"enabled_converged": local, "preference_synced": False,
                "error": f"云端偏好同步失败（本地已收敛，待下次同步）：{exc}"}
