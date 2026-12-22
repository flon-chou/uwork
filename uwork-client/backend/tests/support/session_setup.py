"""E2E 账号内核会话创建与空间绑定助手（对齐现行草稿建会话单轨，§8.3/§8.6）。"""

from __future__ import annotations

import uuid
from dataclasses import asdict
from typing import Any

import httpx

from uwork_kernel.dispatch.send import draft_workspace_id
from uwork_kernel.platform import runtime_paths
from uwork_kernel.space.manager import SpaceWorkspaceManager


def create_bound_session(
    client: httpx.Client,
    *,
    account_id: str,
    agent_id: str,
    model_id: str,
    credential_id: str,
    credential_type: str = "uwork_gateway_credential",
    name: str = "E2E 会话",
) -> dict[str, Any]:
    """按产品草稿建会话同款时序落官方会话与默认空间绑定，不发模型轮（零额外计费）。

    空间/执行根/设备预检先于官方 POST /sessions/，官方会话携 uwdraft_ 工作区实例创建，
    再由 bind_prepared 落 business_space_session 并把 default_session_id 收口到真实 session_id。
    具名创建以抑制官方自动命名额外模型调用，保证单轮扣费断言只计主回复这一次调用。
    先建后绑的 /v1/sessions/{id}/bind 已在 21238bf9 作为双轨入口删除，测试不得回流。
    """
    workspace_id = draft_workspace_id(account_id, str(uuid.uuid4()))
    spaces = SpaceWorkspaceManager(runtime_paths.account_dir(account_id))
    prepared = spaces.prepare_session_binding(
        None, owner_key=workspace_id, workspace_id=workspace_id
    )
    try:
        session = client.post(
            "/sessions/",
            json={
                "agent_id": agent_id,
                "name": name,
                "workspace_id": workspace_id,
                "chat_model_config": {
                    "type": credential_type,
                    "credential_id": credential_id,
                    "model": model_id,
                    "parameters": {},
                },
            },
        )
        assert session.status_code == 201, session.text
        session_id = session.json()["session_id"]
        binding = spaces.bind_prepared(session_id, prepared)
    except Exception:
        spaces.discard_prepared(prepared)
        raise
    return {
        "session_id": session_id,
        "agent_id": agent_id,
        "bound": asdict(binding),
    }
