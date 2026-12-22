"""E2E 网关模型运营前置种子（幂等）：渠道复用、支持档位维护与模型上架。"""

from __future__ import annotations

import httpx

from tests.support.cloud_stack import ops_login

PLATFORM_THINKING_LEVELS = ["low", "medium", "high", "xhigh", "max"]


def seed_gateway_model(
    server_base: str,
    *,
    channel_name: str,
    provider: str,
    custom_base_url: str,
    upstream_model_id: str,
    custom_protocol: str = "openai",
    api_key: str = "sk-e2e",
    is_available: bool = True,
    default_level: str | None = None,
    thinking_levels: list[str] | None = None,
) -> tuple[str, str]:
    """确保渠道指向当前上游、模型在目录内且业务默认值已发布，返回 (channel_id, model_id)。

    渠道与供应商一对一（uq_model_channel_provider）：同 provider 已存在则 PATCH 复用；
    自定义兼容端点快照只取 ID，非空 default_level 前须先由运营 PATCH thinking_levels。
    """
    headers = {"Authorization": ops_login(server_base)}
    with httpx.Client(base_url=server_base, headers=headers, trust_env=False, timeout=30) as http:
        listed = http.get("/api/v1/admin/channels")
        assert listed.status_code == 200, listed.text
        existing = next((c for c in listed.json() if c["provider"] == provider), None)
        if existing is None:
            created = http.post(
                "/api/v1/admin/channels",
                json={
                    "name": channel_name,
                    "provider": provider,
                    "custom_base_url": custom_base_url,
                    "custom_protocol": custom_protocol,
                    "api_key": api_key,
                },
            )
            assert created.status_code == 200, created.text
            channel_id = created.json()["id"]
        else:
            channel_id = existing["id"]
            patched = http.patch(
                f"/api/v1/admin/channels/{channel_id}",
                json={
                    "name": channel_name,
                    "custom_base_url": custom_base_url,
                    "custom_protocol": custom_protocol,
                    "api_key": api_key,
                    "status": "active",
                },
            )
            assert patched.status_code == 200, patched.text

        added = http.post(
            f"/api/v1/admin/channels/{channel_id}/models",
            json={"models": [{"upstream_model_id": upstream_model_id}]},
        )
        assert added.status_code == 200, added.text

        listed_after = http.get("/api/v1/admin/channels")
        assert listed_after.status_code == 200, listed_after.text
        row = next(c for c in listed_after.json() if c["id"] == channel_id)
        model_id = next(
            e["model_id"]
            for e in row["model_catalog"]
            if e["upstream_model_id"] == upstream_model_id
        )

        if thinking_levels is not None:
            patched_levels = http.patch(
                f"/api/v1/admin/channels/{channel_id}/models",
                params={"model_id": model_id},
                json={"thinking_levels": thinking_levels},
            )
            assert patched_levels.status_code == 200, patched_levels.text

        defaults_body: dict[str, object] = {"is_available": is_available}
        if default_level is not None:
            defaults_body["default_level"] = default_level
        defaults = http.put(
            "/api/v1/admin/models/defaults",
            params={"model_id": model_id},
            json=defaults_body,
        )
        assert defaults.status_code == 200, defaults.text
        return channel_id, model_id
