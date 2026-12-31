"""任务执行模型解析（§10.2／§10.4）：显式校验、默认回退与空间策略。"""

from __future__ import annotations

from typing import Any

import pytest

from uwork_kernel.automation.errors import AUTOMATION_MODEL_INVALID, AutomationError
from uwork_kernel.automation.model_choice import AutomationModelResolver

ROWS: list[dict[str, Any]] = [
    {"model_id": "m-embed", "is_available": True, "model_purpose": "embedding"},
    {"model_id": "m-hidden", "is_available": False, "model_purpose": "chat"},
    {"model_id": "m-a", "is_available": True, "model_purpose": "chat"},
    {"model_id": "m-b", "is_available": True, "model_purpose": "chat"},
]
CUSTOM: list[dict[str, Any]] = [
    {"model_id": "byok:c1", "purpose": "chat", "is_available": True},
    {"model_id": "byok:e1", "purpose": "embedding", "is_available": True},
]


class _Catalog:
    def __init__(self, rows: list[dict[str, Any]] | Exception) -> None:
        self._rows = rows
        self.calls = 0

    async def read_models_catalog(self) -> list[dict[str, Any]]:
        self.calls += 1
        if isinstance(self._rows, Exception):
            raise self._rows
        return self._rows


def _resolver(
    rows: list[dict[str, Any]] | Exception = ROWS,
    *,
    owner: tuple[str, str] = ("account", "acct"),
    org_policy: Any = None,
    last_model: Any = None,
) -> AutomationModelResolver:
    return AutomationModelResolver(
        _Catalog(rows),
        space_owner=lambda _space_id: owner,
        org_policy=org_policy,
        last_model=last_model,
        custom_views=lambda: list(CUSTOM),
    )


async def test_default_picks_first_available_chat_model() -> None:
    resolver = _resolver()
    assert await resolver.resolve(None, space_id="sp") == "m-a"
    assert await resolver.resolve("", space_id="sp") == "m-a"


async def test_default_prefers_last_used_model_when_still_usable() -> None:
    assert await _resolver(last_model=lambda: "m-b").resolve(None, space_id="sp") == "m-b"
    assert await _resolver(last_model=lambda: "byok:c1").resolve(None, space_id="sp") == "byok:c1"
    # 上次模型已不可用/越出组织允许清单/为空：回落目录首个可用对话模型
    assert await _resolver(last_model=lambda: "m-hidden").resolve(None, space_id="sp") == "m-a"
    assert await _resolver(last_model=lambda: "m-missing").resolve(None, space_id="sp") == "m-a"

    async def policy() -> dict[str, Any]:
        return {"organization": {"id": "org-1"}, "allowed_model_ids": ["m-b"]}

    org = _resolver(
        owner=("organization", "org-1"), org_policy=policy, last_model=lambda: "m-a"
    )
    assert await org.resolve(None, space_id="sp-org") == "m-b"


async def test_explicit_model_is_validated_at_execution() -> None:
    resolver = _resolver()
    assert await resolver.resolve("m-b", space_id="sp") == "m-b"
    assert await resolver.resolve("byok:c1", space_id="sp") == "byok:c1"
    for candidate in ("m-embed", "m-hidden", "byok:unknown", "m-missing"):
        with pytest.raises(AutomationError) as excinfo:
            await resolver.resolve(candidate, space_id="sp")
        assert excinfo.value.code == AUTOMATION_MODEL_INVALID


async def test_organization_space_applies_allowed_models_and_excludes_custom() -> None:
    async def policy() -> dict[str, Any]:
        return {"organization": {"id": "org-1"}, "allowed_model_ids": ["m-b"]}

    resolver = _resolver(owner=("organization", "org-1"), org_policy=policy)
    assert await resolver.resolve(None, space_id="sp-org") == "m-b"
    assert await resolver.resolve("m-b", space_id="sp-org") == "m-b"
    for candidate in ("m-a", "byok:c1"):
        with pytest.raises(AutomationError) as excinfo:
            await resolver.resolve(candidate, space_id="sp-org")
        assert excinfo.value.code == AUTOMATION_MODEL_INVALID


async def test_organization_policy_mismatch_or_failure_keeps_full_catalog() -> None:
    async def stale_policy() -> dict[str, Any]:
        return {"organization": {"id": "other-org"}, "allowed_model_ids": ["m-b"]}

    resolver = _resolver(owner=("organization", "org-1"), org_policy=stale_policy)
    assert await resolver.resolve(None, space_id="sp-org") == "m-a"

    async def broken_policy() -> dict[str, Any]:
        raise RuntimeError("org down")

    resolver_down = _resolver(
        owner=("organization", "org-1"), org_policy=broken_policy
    )
    assert await resolver_down.resolve(None, space_id="sp-org") == "m-a"


async def test_custom_chat_model_is_default_fallback_when_no_platform_chat() -> None:
    rows = [{"model_id": "m-embed", "is_available": True, "model_purpose": "embedding"}]
    resolver = _resolver(rows)
    assert await resolver.resolve(None, space_id="sp") == "byok:c1"


async def test_catalog_unreachable_fails_default_and_platform_but_not_custom() -> None:
    resolver = _resolver(RuntimeError("down"))
    with pytest.raises(AutomationError) as excinfo:
        await resolver.resolve(None, space_id="sp")
    assert excinfo.value.code == AUTOMATION_MODEL_INVALID
    with pytest.raises(AutomationError) as excinfo:
        await resolver.resolve("m-a", space_id="sp")
    assert excinfo.value.code == AUTOMATION_MODEL_INVALID
    assert await resolver.resolve("byok:c1", space_id="sp") == "byok:c1"
