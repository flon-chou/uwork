"""官方客户端纯辅助（自 transport.client 拆出；GUARDRAIL-16 单文件预算）。"""

from __future__ import annotations

from typing import Any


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


__all__ = [
    "_agent_id",
    "_chat_config",
    "_credential_drifted",
    "_route_key",
    "history_message",
    "queue_evidence",
    "reply_after",
]
