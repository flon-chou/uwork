"""组织策略通道（§3.11.1）：能力启停真源改本机后唯一保留的云端只读面。

能力启停不再读写云端偏好（`business_capability_state` 为本机唯一真源），本模块
只保留组织策略读取——策略外能力仍不可启用、不可进候选。
"""

from __future__ import annotations

from collections.abc import Callable

from uwork_kernel.platform.observability import outbound_trace_headers

OrgFetch = Callable[[str], dict[str, object] | None]


def org_default(server_url: str) -> OrgFetch:
    """组织策略读取默认通道（令牌归一 Bearer；404＝无组织归属返回 None）。"""

    def org(token: str) -> dict[str, object] | None:
        import httpx

        auth = token if " " in token else f"Bearer {token}"
        response = httpx.request(
            "GET", f"{server_url}/api/v1/me/organization",
            headers={"Authorization": auth, **outbound_trace_headers()},
            trust_env=False, timeout=10,
        )
        if response.status_code == 404:
            return None
        if response.status_code != 200:
            raise OSError(f"组织策略读取失败：{response.status_code}")
        return dict(response.json())

    return org
