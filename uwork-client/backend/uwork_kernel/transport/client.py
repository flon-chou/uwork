"""AgentScope 2.0.12 官方非流式 ASGI 客户端。"""

from __future__ import annotations

from typing import Any

import httpx

from uwork_kernel.model.config import platform_credential_data
from uwork_kernel.platform.identity import sign_ticket
from uwork_kernel.platform.observability import current_trace_headers
from uwork_kernel.platform.runtime_auth import GATEWAY_TOKEN_PLACEHOLDER
from uwork_kernel.transport.client_support import (
    _agent_id,
    _chat_config,
    _credential_drifted,
    _route_key,
)
from uwork_kernel.transport.client_support import (
    history_message as history_message,
)
from uwork_kernel.transport.client_support import (
    queue_evidence as queue_evidence,
)
from uwork_kernel.transport.client_support import (
    reply_after as reply_after,
)
from uwork_kernel.transport.internal import INTERNAL_MODE_KEY, MODE_INTERNAL_HEADER

# re-export（既有 import 面稳定；冗余别名形式防 ruff 误删）
from uwork_kernel.transport.messages import (
    AttachmentRefMeta as AttachmentRefMeta,
)
from uwork_kernel.transport.messages import (
    attachment_ref_text as attachment_ref_text,
)
from uwork_kernel.transport.messages import (
    user_message as user_message,
)
from uwork_kernel.transport.time import normalize_timestamps

_ALLOWED_METHOD_PATHS: frozenset[tuple[str, str]] = frozenset(
    {
        ("GET", "/agent/"),
        ("POST", "/agent/"),
        ("GET", "/credential/"),
        ("POST", "/credential/"),
        ("PATCH", "/credential/{id}"),
        ("GET", "/sessions/"),
        ("POST", "/sessions/"),
        ("GET", "/sessions/{id}/messages"),
        ("GET", "/sessions/{id}/status"),
        ("POST", "/sessions/{id}/interrupt"),
        ("PATCH", "/sessions/{id}"),
        ("DELETE", "/sessions/{id}"),
        ("POST", "/chat/"),
        ("GET", "/chat/queue"),
    }
)


class OfficialClientError(RuntimeError):
    """官方调用失败；保留 HTTP 状态供产品错误映射。"""

    def __init__(self, message: str, *, status_code: int = 502) -> None:
        super().__init__(message)
        self.status_code = status_code


class OfficialClient:
    """仅经同进程 ASGI 调用公开路由，不自建官方服务平行实现。"""

    def __init__(
        self,
        app: Any,
        account_id: str,
        *,
        ticket: str | None = None,
        secret: bytes | None = None,
    ) -> None:
        if ticket is None and secret is None:
            raise ValueError("OfficialClient 需要有效票据或签发密钥")
        self._app = app
        self._account_id = account_id
        self._ticket = ticket
        self._secret = secret

    async def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json: dict[str, Any] | None = None,
        expected: tuple[int, ...] = (200,),
        headers: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        route = _route_key(method, path)
        if (method, route) not in _ALLOWED_METHOD_PATHS:
            raise OfficialClientError(f"官方客户端不允许调用 {method} {path}", status_code=400)
        headers = {
            "x-user-id": self._account_id,
            **current_trace_headers(),
            **(headers or {}),
        }
        ticket = self._ticket or (
            sign_ticket(self._secret or b"", self._account_id) if self._secret else None
        )
        if ticket is not None:
            headers["x-uwork-kernel-ticket"] = ticket
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=self._app),
                base_url="http://kernel",
                trust_env=False,
                timeout=30,
            ) as client:
                response = await client.request(
                    method, path, params=params, json=json, headers=headers
                )
        except httpx.TimeoutException as exc:
            raise OfficialClientError("官方调用超时，结果未知") from exc
        except httpx.HTTPError as exc:
            raise OfficialClientError("官方调用失败，结果未知") from exc
        if response.status_code not in expected:
            raise OfficialClientError(
                f"官方调用返回 {response.status_code}", status_code=response.status_code
            )
        return normalize_timestamps(dict(response.json())) if response.content else {}

    async def list_agents(self) -> list[str]:
        body = await self._request("GET", "/agent/")
        return [str(item["id"]) for item in body.get("agents", []) if item.get("id")]

    async def ensure_agent(self, name: str = "专家工作台") -> str:
        body = await self._request("GET", "/agent/")
        found = _agent_id(body, name)
        if found:
            return found
        try:
            created = await self._request("POST", "/agent/", json={"name": name}, expected=(201,))
        except OfficialClientError:
            found = _agent_id(await self._request("GET", "/agent/"), name)
            if found:
                return found
            raise
        found = str(created.get("agent_id", ""))
        if found:
            return found
        found = _agent_id(await self._request("GET", "/agent/"), name)
        if found:
            return found
        raise OfficialClientError("官方建 agent 响应缺少 agent_id")

    def _credential_data(self, config: dict[str, Any]) -> dict[str, Any]:
        credential_type = str(config["type"])
        if credential_type == "uwork_gateway_credential":
            return platform_credential_data(str(config["credential_id"]), str(config["base_url"]))
        if credential_type == "ollama_credential":
            return {"id": str(config["credential_id"]), "type": "ollama_credential",
                    "name": "UWork Local Embedding", "host": str(config.get("base_url") or "")}
        return {
            "type": credential_type,
            "name": "UWork BYOK Model Gateway",
            "api_key": GATEWAY_TOKEN_PLACEHOLDER,
            "base_url": str(config["base_url"]),
        }

    async def ensure_credential(self, config: dict[str, Any]) -> str:
        credential_id = str(config["credential_id"])
        body = await self._request("GET", "/credential/")
        credentials = body.get("credentials", [])
        existing = next(
            (item for item in credentials if str(item.get("id")) == credential_id), None
        )
        if existing is None and str(config["type"]) == "uwork_gateway_credential":
            existing = next(
                (
                    item
                    for item in credentials
                    if item.get("data", {}).get("type") == "uwork_gateway_credential"
                    and item.get("data", {}).get("name") == "UWork Model Gateway"
                ),
                None,
            )
        data = self._credential_data(config)
        if existing is not None:
            found_id = str(existing["id"])
            if _credential_drifted(existing.get("data", {}), data):
                await self._request("PATCH", f"/credential/{found_id}", json={"data": data})
            return found_id
        created = await self._request("POST", "/credential/", json={"data": data}, expected=(201,))
        return str(created.get("credential_id", credential_id))

    async def ensure_session(
        self,
        agent_id: str,
        config: dict[str, Any],
        workspace_id: str | None = None,
        *,
        name: str | None = None,
    ) -> str:
        payload: dict[str, Any] = {
            "agent_id": agent_id,
            "chat_model_config": _chat_config(config),
        }
        if workspace_id is not None:
            payload["workspace_id"] = workspace_id
        if name is not None:
            payload["name"] = name
        # 不传 name：保留官方自动命名（§8.17.5 裁定 13）；内核只做显示投影。
        body = await self._request("POST", "/sessions/", json=payload, expected=(201,))
        return str(body.get("session_id", ""))

    async def create_session(
        self,
        agent_id: str,
        *,
        workspace_id: str,
        name: str,
        chat_model_config: dict[str, Any] | None,
        fallback_chat_model_config: dict[str, Any] | None = None,
        knowledge_config: dict[str, Any] | None = None,
    ) -> str:
        """创建独立官方会话（分支任务：显式标题＋复制来源配置；不落首条消息）。"""
        payload: dict[str, Any] = {
            "agent_id": agent_id,
            "workspace_id": workspace_id,
            "name": name,
        }
        if chat_model_config is not None:
            payload["chat_model_config"] = chat_model_config
        if fallback_chat_model_config is not None:
            payload["fallback_chat_model_config"] = fallback_chat_model_config
        if knowledge_config is not None:
            payload["knowledge_config"] = knowledge_config
        body = await self._request("POST", "/sessions/", json=payload, expected=(201,))
        session_id = str(body.get("session_id", ""))
        if session_id == "":
            raise OfficialClientError("官方建会话响应缺少 session_id")
        return session_id

    async def rename_session(self, agent_id: str, session_id: str, name: str) -> None:
        """手动改名 transport 封装（官方 PATCH sessions；签名不含轮次上下文）。"""
        await self._request(
            "PATCH",
            f"/sessions/{session_id}",
            params={"agent_id": agent_id},
            json={"name": name},
        )

    async def list_sessions(self, agent_id: str) -> list[dict[str, Any]]:
        body = await self._request("GET", "/sessions/", params={"agent_id": agent_id})
        return [dict(item) for item in body.get("sessions", [])]

    async def find_session(self, workspace_id: str) -> dict[str, Any] | None:
        agents = await self._request("GET", "/agent/")
        for agent in agents.get("agents", []):
            agent_id = str(agent.get("id", ""))
            if not agent_id:
                continue
            for view in await self.list_sessions(agent_id):
                session = view.get("session", view)
                if session.get("config", {}).get("workspace_id") == workspace_id:
                    return dict(session)
        return None

    async def locate_session(self, session_id: str) -> dict[str, Any] | None:
        """跨 agent 只读定位官方会话视图；Phase B snapshot/model switch 共用。"""
        agents = await self._request("GET", "/agent/")
        for agent in agents.get("agents", []):
            agent_id = str(agent.get("id", ""))
            if not agent_id:
                continue
            for view in await self.list_sessions(agent_id):
                session = view.get("session", view)
                if str(session.get("id")) == session_id:
                    merged = dict(view)
                    merged["agent_id"] = agent_id
                    return merged
        return None

    async def workspace_id_of(self, session_id: str) -> str | None:
        """会话→官方工作区实例（官方会话记录来源，§8.3；子 Agent 随 Leader 实例）。"""
        view = await self.locate_session(session_id)
        if view is None:
            return None
        session = view.get("session", view)
        workspace_id = session.get("config", {}).get("workspace_id")
        return workspace_id if isinstance(workspace_id, str) and workspace_id != "" else None

    async def send_chat(
        self, agent_id: str, session_id: str, message: dict[str, Any]
    ) -> dict[str, Any]:
        """官方 ``/chat/``（新消息/权限 resume/问答 answer 共用单机制）。

        AskUser 由官方 ``extra_agent_tools`` 全量装配（send/resume/answer 与官方
        inbox 唤醒同一工具面），请求体不再携带 ``client_builtin_tools``。
        """
        return await self._request(
            "POST",
            "/chat/",
            json={
                "agent_id": agent_id,
                "session_id": session_id,
                "input": message,
            },
            expected=(200,),
        )

    async def queue(self, agent_id: str, session_id: str) -> list[dict[str, Any]]:
        body = await self._request(
            "GET", "/chat/queue", params={"agent_id": agent_id, "session_id": session_id}
        )
        return [dict(item) for item in body.get("items", [])]

    async def status(self, agent_id: str, session_id: str) -> dict[str, Any]:
        return await self._request(
            "GET", f"/sessions/{session_id}/status", params={"agent_id": agent_id}
        )

    async def interrupt(self, agent_id: str, session_id: str) -> None:
        """官方幂等打断：运行中取消、HITL 停驻走清理路径、空闲 no-op。"""
        await self._request(
            "POST",
            f"/sessions/{session_id}/interrupt",
            params={"agent_id": agent_id},
            expected=(200, 202),
        )

    async def history(
        self,
        agent_id: str,
        session_id: str,
        *,
        before: str | None = None,
        limit: int = 200,
    ) -> dict[str, Any]:
        params: dict[str, Any] = {"agent_id": agent_id, "limit": limit}
        if before is not None:
            params["before"] = before
        return await self._request("GET", f"/sessions/{session_id}/messages", params=params)

    async def patch_session(
        self, agent_id: str, session_id: str, config: dict[str, Any]
    ) -> dict[str, Any]:
        return await self._request(
            "PATCH",
            f"/sessions/{session_id}",
            params={"agent_id": agent_id},
            json={"chat_model_config": _chat_config(config)},
        )

    async def update_session_permission(
        self, agent_id: str, session_id: str, mode: str
    ) -> dict[str, Any]:
        """切换官方会话权限档（2026-12-01 整改轮；§8.5 L4）。

        bypass 经 ASGI 过滤器时须携进程内密钥头（唯一签发方＝内核自有
        permission-mode 路由）；运行中官方返回 409，由调用方映射产品语义。
        """
        return await self._request(
            "PATCH",
            f"/sessions/{session_id}",
            params={"agent_id": agent_id},
            json={"permission_mode": mode},
            headers={MODE_INTERNAL_HEADER: INTERNAL_MODE_KEY},
        )

    async def delete_session(self, agent_id: str, session_id: str) -> None:
        await self._request(
            "DELETE",
            f"/sessions/{session_id}",
            params={"agent_id": agent_id},
            expected=(204,),
        )
