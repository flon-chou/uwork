"""会话消息提交契约（内容部件与发送载荷）。

内容部件与发送体是「用户消息进入会话」的载荷形状，被派发、能力引用校验与轮内
中间件共同消费；能力引用的语义校验在 ``capability/references.py``。
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class TextPart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["text"]
    text: str


class CapabilityPart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["capability"]
    capability_id: str = Field(pattern=r"^[a-z2-7]{12}$")
    kind: Literal["skill", "plugin", "connector"]


ContentPart = TextPart | CapabilityPart


class ChatSendPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str
    content_parts: list[ContentPart] | None = None
    model_id: str = Field(min_length=1)
    space_id: str | None = None
    attachment_ids: list[str] = Field(default_factory=list, max_length=50)
    # 权限档（2026-12-01 整改轮）：仅新会话生效（ensure_session 后落官方会话档）；
    # 缺省 accept_edits；既有会话经 permission-mode 路由显式切换。值域同 UI 三档。
    permission_mode: str | None = None
