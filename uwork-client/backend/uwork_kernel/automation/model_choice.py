"""任务执行模型解析（§10.2／§10.4）。

空 model_id 按「账号当前默认模型」解析：与新建会话草稿同一规则——先取设备设置
里该账号上次使用的模型（仍可用且在候选内才用），否则按模型目录排序取首个可用且
用途为对话的模型；候选受空间归属策略约束（组织空间排除自定义模型并按允许清单
过滤）。非空 model_id 在执行时再次核验可用性，解析失败显式抛
AUTOMATION_MODEL_INVALID，由执行器落 failed（§10.4）。
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from uwork_kernel.automation.errors import AUTOMATION_MODEL_INVALID, AutomationError
from uwork_kernel.model.catalog import merged_models
from uwork_kernel.model.custom import custom_model_views
from uwork_kernel.model.custom_store import BYOK_MODEL_PREFIX
from uwork_kernel.platform.observability import trace_event_hooks

SpaceOwner = Callable[[str], tuple[str, str] | None]
OrgPolicyReader = Callable[[], Awaitable[dict[str, Any] | None]]


def build_org_policy_reader(
    server_url: str, authorization: Callable[[], str | None]
) -> OrgPolicyReader:
    """组织允许模型策略只读通道（GET /api/v1/me/organization，与前端同源）。"""
    import httpx

    async def read() -> dict[str, Any] | None:
        token = authorization()
        if not token:
            return None
        try:
            async with httpx.AsyncClient(
                base_url=server_url,
                trust_env=False,
                timeout=10,
                event_hooks=trace_event_hooks(),
            ) as client:
                response = await client.get(
                    "/api/v1/me/organization", headers={"Authorization": token}
                )
        except httpx.HTTPError:
            return None
        if response.status_code != 200:
            return None
        try:
            body = response.json()
        except ValueError:
            return None
        return body if isinstance(body, dict) else None

    return read


class AutomationModelResolver:
    """执行期模型选择：显式 model_id 校验或账号默认对话模型解析。"""

    def __init__(
        self,
        account_models: Any,
        *,
        space_owner: SpaceOwner,
        org_policy: OrgPolicyReader | None = None,
        last_model: Callable[[], str | None] | None = None,
        custom_views: Callable[[], list[dict[str, Any]]] = custom_model_views,
    ) -> None:
        self._account_models = account_models
        self._space_owner = space_owner
        self._org_policy = org_policy
        self._last_model = last_model
        self._custom_views = custom_views

    async def resolve(self, model_id: object, *, space_id: str) -> str:
        explicit = model_id.strip() if isinstance(model_id, str) and model_id.strip() else ""
        is_org, allowed = await self._space_rules(space_id)
        if explicit:
            if await self._allowed(explicit, is_org=is_org, allowed=allowed):
                return explicit
            raise AutomationError(AUTOMATION_MODEL_INVALID, "所选模型不存在或不可用")
        candidates = await self._platform_candidates(allowed if is_org else None)
        if not is_org:
            candidates += [
                view["model_id"]
                for view in self._custom_views()
                if view.get("purpose") == "chat" and view.get("is_available", True)
            ]
        if not candidates:
            raise AutomationError(AUTOMATION_MODEL_INVALID, "账号暂无可用的对话模型")
        remembered = self._last_model() if self._last_model is not None else None
        if remembered is not None and remembered in candidates:
            return remembered
        return str(candidates[0])

    async def _space_rules(self, space_id: str) -> tuple[bool, list[str] | None]:
        owner = self._space_owner(space_id) if space_id else None
        if owner is None or owner[0] != "organization":
            return False, None
        allowed: list[str] | None = None
        if self._org_policy is not None:
            try:
                policy = await self._org_policy()
            except Exception:
                policy = None  # 组织策略不可达不阻断默认解析：由网关闭环校验最终裁决
            if isinstance(policy, dict):
                organization = policy.get("organization")
                if (
                    isinstance(organization, dict)
                    and str(organization.get("id") or "") == owner[1]
                    and isinstance(policy.get("allowed_model_ids"), list)
                ):
                    allowed = [
                        str(item)
                        for item in policy["allowed_model_ids"]
                        if isinstance(item, str)
                    ]
        return True, allowed

    async def _platform_candidates(self, allowed: list[str] | None) -> list[str]:
        try:
            rows = await self._account_models.read_models_catalog()
        except Exception as exc:
            raise AutomationError(
                AUTOMATION_MODEL_INVALID, "模型目录暂不可达，无法解析任务模型"
            ) from exc
        allowed_set = None if allowed is None else set(allowed)
        return [
            view.model_id
            for view in merged_models(rows)
            if view.is_available
            and view.model_purpose == "chat"
            and (allowed_set is None or view.model_id in allowed_set)
        ]

    async def _allowed(
        self, model_id: str, *, is_org: bool, allowed: list[str] | None
    ) -> bool:
        if model_id.startswith(BYOK_MODEL_PREFIX):
            if is_org:
                return False
            return any(
                view.get("model_id") == model_id
                and view.get("purpose") == "chat"
                and view.get("is_available", True)
                for view in self._custom_views()
            )
        candidates = await self._platform_candidates(allowed if is_org else None)
        return model_id in candidates
