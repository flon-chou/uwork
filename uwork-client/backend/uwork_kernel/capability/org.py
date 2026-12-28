"""组织策略通道（§3.11.1）：能力启停真源改本机后唯一保留的云端只读面。

能力启停不再读写云端偏好（`business_capability_state` 为本机唯一真源），本模块
只保留组织策略读取——策略外能力仍不可启用、不可进候选。
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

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


def org_space_denied_reason(
    policy: dict[str, Any] | None,
    *,
    capability_id: str,
    org_id: str,
    is_custom: bool,
) -> str | None:
    """组织空间批准校验（§3.12.3 DEC-4）：返回拒绝原因，None 表示批准。

    判据：组织策略 active 且组织一致；`custom_capability_disabled` 禁自定义能力
    （含其提取组件）；`allowed_capability_ids` 若下发按白名单过滤。
    """
    if not isinstance(policy, dict):
        return "组织策略不可用"
    organization = policy.get("organization")
    if not isinstance(organization, dict) or organization.get("status") != "active":
        return "组织未激活"
    policy_org_id = organization.get("id")
    if isinstance(policy_org_id, str) and policy_org_id and policy_org_id != org_id:
        return "空间归属与当前组织不一致"
    if policy.get("custom_capability_disabled") in (1, True) and is_custom:
        return "组织策略已禁用自定义能力"
    allowed = policy.get("allowed_capability_ids")
    if isinstance(allowed, list) and capability_id not in allowed:
        return f"组织策略外能力：{capability_id}"
    return None


def builtin_skill_denied_reason(
    policy: dict[str, Any] | None, *, capability_id: str, org_id: str
) -> str | None:
    """内置技能组织空间批准（§3.12.4）：复用自定义能力同判据。

    禁用自定义能力或白名单未批准即不批准；个人空间不套治理类组织策略。
    """
    return org_space_denied_reason(
        policy, capability_id=capability_id, org_id=org_id, is_custom=True
    )
