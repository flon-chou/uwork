"""AgentScope 2.0.12 官方非流式 ASGI 客户端。"""

from __future__ import annotations

import hashlib
from typing import Any, Final, NamedTuple

import httpx
from agentscope.message import Msg, TextBlock

from uwork_kernel.identity import sign_ticket
from uwork_kernel.model_config import platform_credential_data
from uwork_kernel.permission_gate import INTERNAL_MODE_KEY, MODE_INTERNAL_HEADER
from uwork_kernel.runtime_auth import GATEWAY_TOKEN_PLACEHOLDER

# 客户端内置外部工具全量启用（2026-12-01 五轮反馈裁定）：send/resume/answer
# 三入口统一经 send_chat 携带；官方按声明装配 AskUser（toolkit 分支），
# resume 唤醒路径同样消费该字段。
CLIENT_BUILTIN_TOOLS: Final[tuple[str, ...]] = ("AskUser",)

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
        headers = {"x-user-id": self._account_id, **(headers or {})}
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
        return dict(response.json()) if response.content else {}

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
        if str(config["type"]) == "uwork_gateway_credential":
            return platform_credential_data(str(config["credential_id"]), str(config["base_url"]))
        return {
            "type": str(config["type"]),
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
    ) -> str:
        payload: dict[str, Any] = {
            "agent_id": agent_id,
            "chat_model_config": _chat_config(config),
        }
        if workspace_id is not None:
            payload["workspace_id"] = workspace_id
        body = await self._request("POST", "/sessions/", json=payload, expected=(201,))
        return str(body.get("session_id", ""))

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

    async def send_chat(
        self, agent_id: str, session_id: str, message: dict[str, Any]
    ) -> dict[str, Any]:
        """官方 ``/chat/``（新消息/权限 resume/问答 answer 共用单机制）。

        统一携带 ``client_builtin_tools``（AskUser 全量启用，五轮反馈裁定）；
        权限 resume 的 UserConfirmResultEvent 同 body 声明无害（官方按声明
        装配 AskUser，与既有工具并存）。
        """
        return await self._request(
            "POST",
            "/chat/",
            json={
                "agent_id": agent_id,
                "session_id": session_id,
                "input": message,
                "client_builtin_tools": list(CLIENT_BUILTIN_TOOLS),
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


def _route_key(method: str, path: str) -> str:
    if method not in ("GET", "POST", "PATCH", "DELETE"):
        return path
    parts = path.strip("/").split("/")
    if len(parts) >= 2 and parts[0] == "sessions":
        parts[1] = "{id}"
    elif len(parts) >= 2 and parts[0] == "credential":
        parts[1] = "{id}"
    return "/" + "/".join(parts) + ("/" if path.endswith("/") else "")


def _agent_id(body: dict[str, Any], name: str) -> str:
    for item in body.get("agents", []):
        if item.get("data", {}).get("name") == name:
            return str(item.get("id", ""))
    return ""


def _chat_config(config: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": str(config["type"]),
        "credential_id": str(config["credential_id"]),
        "model": str(config["model"]),
        "model_class": str(config.get("model_class", "")),
        "parameters": dict(config.get("parameters", {})),
    }


class AttachmentRefMeta(NamedTuple):
    """发送期附件结构行元数据（投影契约见设计 §8.1：裸 id 文本行）。"""

    attachment_id: str
    name: str
    mime: str
    size: int


def attachment_ref_text(meta: AttachmentRefMeta) -> str:
    """附件投影单口径文本行（2026-12-01 五轮反馈裁定；裸 id，无前缀）。"""
    return (
        f"[附件] {meta.name}（attachment_id={meta.attachment_id}，"
        f"{meta.mime}，{meta.size} 字节）"
    )


def user_message(
    client_message_id: str,
    text: str,
    attachments: list[AttachmentRefMeta],
) -> tuple[dict[str, Any], dict[str, str]]:
    """用户消息构造：附件结构文本行＋显式 attachment_id→block_id 映射。

    模型侧文本＝裸 id 结构行（`[附件] {name}（attachment_id=…，…）`）；
    块 ID 保留 `attref_<attachment_id>`（UI 真源＝ref 表按块 ID 关联，
    不受文本变化影响）；`source_block_id` 由调用方用返回映射显式写入，
    不再按文本键反查。非附件文本块仍用 `block_<digest>_<index>` 形状。
    """
    digest = hashlib.sha256(client_message_id.encode()).hexdigest()[:32]
    lines = [text, *(attachment_ref_text(meta) for meta in attachments)]
    blocks: list[Any] = []
    mapping: dict[str, str] = {}
    for index, line in enumerate(lines):
        if index == 0:
            block_id = f"block_{digest}_0"
        else:
            meta = attachments[index - 1]
            block_id = f"attref_{meta.attachment_id}"
            mapping[meta.attachment_id] = block_id
        blocks.append(TextBlock(text=line, id=block_id))
    message = Msg(
        name="user",
        role="user",
        id=f"msg_{digest}",
        content=blocks,
        metadata={"client_message_id": client_message_id},
    )
    return dict(message.model_dump(mode="json")), mapping


def history_message(history: dict[str, Any], client_message_id: str) -> dict[str, Any] | None:
    """按官方 metadata 幂等键定位用户消息，不解析正文。"""
    return next(
        (
            message
            for message in history.get("messages", [])
            if message.get("metadata", {}).get("client_message_id") == client_message_id
        ),
        None,
    )


def queue_evidence(queue: list[dict[str, Any]], client_message_id: str) -> str | None:
    """按 metadata 幂等键在官方待发送队列中定位 queue_item。"""
    for item in queue:
        inputs = item.get("input", [])
        if not isinstance(inputs, list):
            inputs = [inputs]
        if any(
            msg.get("metadata", {}).get("client_message_id") == client_message_id
            for msg in inputs
        ):
            return str(item["id"])
    return None


def reply_after(history: dict[str, Any], message: dict[str, Any]) -> str | None:
    """官方历史中该用户消息之后第一条 assistant 消息 ID，即本轮 reply 定位。"""
    messages = history.get("messages", [])
    for item in messages[messages.index(message) + 1 :]:
        if item.get("role") == "assistant":
            return str(item.get("id"))
    return None


def _credential_drifted(current: dict[str, Any], authoritative: dict[str, Any]) -> bool:
    keys = ("type", "name", "api_key", "base_url")
    return any(str(current.get(key, "")) != str(authoritative.get(key, "")) for key in keys)
