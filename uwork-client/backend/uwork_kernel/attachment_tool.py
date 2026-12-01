"""read_attachment 官方 Toolkit 工具（chat-window-redesign-2026-11 设计 §13.5）。

单次输出上限常量经真实校准门锁定：Task 1 Step 5 红测
（tests/test_attachment_output_calibration.py）以「内核→云端模型网关→上游」
全真链路逐档实测（64 KiB→4 MiB），常量不得高于实测安全上界。

工具本体（Task 8）：action 仅 ``metadata|text|data``（无 OCR，待栈内 OCR 服务
落地另立设计）；range 为字节区间 ``[start,end)``，``end-start`` 超过上限明确
报错要求缩小 range（不静默截断）；encoding 本期仅 utf-8；metadata 不含路径；
data 返回官方 ``DataBlock``；返回官方 ``ToolChunk``。每次调用重验 account、
session owner（``_agent_state.session_id`` 归属）、文件身份（stale 拒绝）与
当前路径策略（单源 ``PathPolicy``），hard deny 优先于一切。只接受当前
account＋session owner 可见 ID；ask 语义由官方 PermissionEngine 承担
（AttachmentPolicyMiddleware 每轮注入 tool-specific deny/ask），工具自身只守
hard deny 与身份硬门。
"""

from __future__ import annotations

import base64
import json
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any, Final, Literal

from agentscope.message import (
    Base64Source,
    DataBlock,
    TextBlock,
    ToolResultState,
)
from agentscope.permission import (
    PermissionBehavior,
    PermissionContext,
    PermissionDecision,
)
from agentscope.tool import ParamsBase, ToolBase, ToolChunk
from pydantic import BaseModel, Field

from uwork_kernel.attachment_extract import AttachmentExtractError, text_view_bytes
from uwork_kernel.attachment_service import AttachmentService, AttachmentServiceError

ATTACHMENT_OUTPUT_LIMIT_BYTES: Final[int] = 1024 * 1024

_ACTIONS: Final[frozenset[str]] = frozenset({"metadata", "text", "data"})
_ENCODINGS: Final[frozenset[str]] = frozenset({"utf-8"})


class _RangeParam(BaseModel):
    """字节区间 ``[start,end)``（含头不含尾）。"""

    start: int = Field(ge=0, description="起始字节偏移（含）。")
    end: int = Field(ge=0, description="结束字节偏移（不含）。")


class _ReadAttachmentParams(ParamsBase):
    """read_attachment 入参（§13.5：attachment_id/action/range/encoding）。"""

    attachment_id: str = Field(
        description="当前会话可见的附件裸 ID（消息附件行 attachment_id= 的值；"
        "不带 attref_ 前缀）。",
    )
    action: Literal["metadata", "text", "data"] = Field(
        description="metadata=元数据（含 text_size，不含路径）；"
        "text=文本视图 UTF-8（PDF/Word/Excel/PPT 自动解析）；data=原始二进制。",
    )
    range: _RangeParam | None = Field(
        default=None,
        description=(
            "text/data 必填的字节区间对象 {\"start\":…, \"end\":…}（闭开区间 [start,end)），"
            "不是数组；end-start 不得超过单次上限"
            f" {ATTACHMENT_OUTPUT_LIMIT_BYTES} 字节，过大将被拒绝，请分页读取；"
            "text 的区间作用于文本视图字节（先 metadata 看 text_size）。"
        ),
    )
    encoding: str | None = Field(
        default=None, description="文本编码，本期仅支持 utf-8（缺省即 utf-8）。",
    )


def _chunk(text: str, state: ToolResultState) -> ToolChunk:
    return ToolChunk(content=[TextBlock(type="text", text=text)], state=state)


def _error(message: str, *, denied: bool = False) -> ToolChunk:
    """错误/拒绝块（拒绝走官方 DENIED 语义，不泄露文件正文与路径）。"""
    return _chunk(
        message, ToolResultState.DENIED if denied else ToolResultState.ERROR
    )


class ReadAttachmentTool(ToolBase):
    """官方 Toolkit 附件读取工具（§13.5；只读＋状态注入）。"""

    name: str = "read_attachment"
    description: str = (
        "读取当前会话已登记的附件。attachment_id 只接受消息附件行给出的裸 ID"
        "（形如 `[附件] {name}（attachment_id=…，…）` 中的 attachment_id 值；"
        "带 attref_ 前缀的块 ID 不是附件 ID）。"
        "action=metadata 返回附件元数据（含 text_size=文本视图字节数，不含路径）；"
        "action=text 返回文本视图 UTF-8 片段（PDF/Word/Excel/PPT 自动解析为文本，"
        "纯文本为原文）；action=data 返回原始二进制片段（base64）。"
        "推荐先 metadata 看 text_size，再对 text 用 range 分页读取："
        "range 是对象 {\"start\": 起始字节, \"end\": 结束字节}（闭开区间 [start,end)），"
        "不是数组——传数组会被参数校验拒绝。"
        "区间不得超过单次上限，超出会被拒绝——请缩小 range 分页读取。"
        "只能读取当前会话可见的附件。"
    )
    input_schema: dict[str, Any] = _ReadAttachmentParams.model_json_schema()
    is_read_only: bool = True
    is_concurrency_safe: bool = True
    is_state_injected: bool = True

    def __init__(self, service: AttachmentService) -> None:
        """绑定当前会话的附件服务（执行根/策略由装配按会话解析）。"""
        super().__init__()
        self._service = service

    async def call(
        self,
        *,
        attachment_id: str = "",
        action: str = "metadata",
        range: dict[str, Any] | None = None,
        encoding: str | None = None,
        _agent_state: Any = None,
    ) -> ToolChunk:
        """读取附件；每次调用重验 account/owner/身份/策略（hard deny 优先）。"""
        if action not in _ACTIONS:
            return _error(f"action 仅支持 metadata/text/data，收到：{action!r}")
        if encoding is not None and encoding not in _ENCODINGS:
            return _error(f"encoding 本期仅支持 utf-8，收到：{encoding!r}")
        # 裸 id 契约（五轮反馈）：块 ID 前缀不做剥离兼容，边界错误＋指引
        if attachment_id.startswith("attref_"):
            return _error(
                "attachment_id 应为消息附件行给出的裸 ID"
                f"（去掉 attref_ 前缀：{attachment_id[len('attref_'):]}）；"
                "请传消息附件行 attachment_id= 的值"
            )
        session_id = getattr(_agent_state, "session_id", None)
        if not session_id:
            return _error("缺少会话状态（_agent_state.session_id），拒绝读取")
        record = self._service.get(attachment_id)
        if record is None:
            return _error("附件不存在或对当前账号不可见")
        if record.owner_type != "session" or record.owner_id != session_id:
            return _error("附件不属于当前会话，拒绝读取", denied=True)
        if record.status == "removed":
            return _error("附件已被移除，不可读取")
        decision = await self._service.classify_read(attachment_id)
        if decision.behavior == PermissionBehavior.DENY:
            # hard deny 优先于一切（含 stale 身份与既有授权，§13.3/§13.5）
            return _error("附件路径策略已拒绝读取（hard deny）", denied=True)
        if record.status == "denied":
            return _error("附件已被策略拒绝，策略版本变化前不可读取", denied=True)
        try:
            record = await self._service.validate(attachment_id)
        except AttachmentServiceError as exc:
            return _error(f"{exc.code}: {exc.message}")
        if record.status == "denied":
            return _error("附件路径策略已拒绝读取（hard deny）", denied=True)
        if record.status == "stale":
            return _error("文件不存在或身份已变化（stale），请重新添加附件")
        if action == "metadata":
            text_size = await self._text_view_size(record)
            if isinstance(text_size, ToolChunk):
                return text_size
            return self._metadata_chunk(
                record.name, record.size, record.mime, record.attachment_id, text_size
            )
        bounds = self._range_bytes(range)
        if isinstance(bounds, ToolChunk):
            return bounds
        start, end = bounds
        if action == "text":
            # 文本视图（五轮反馈）：可解析 mime＝官方解析器文本；其余＝原始字节
            view = await self._text_view_bytes(record)
            if isinstance(view, ToolChunk):
                return view
            if view is not None:
                return self._text_chunk(view[start:end])
        try:
            with open(record.real_path, "rb") as handle:
                handle.seek(start)
                payload = handle.read(end - start)
        except OSError:
            return _error("文件不可读（可能已被移动或删除），请重新添加附件")
        if action == "text":
            return self._text_chunk(payload)
        return self._data_chunk(payload, record.mime, record.name)

    async def _text_view_bytes(self, record: Any) -> bytes | None | ToolChunk:
        """文本视图字节（可解析 mime）；失败映射 ERROR 块，无解析器返回 None。"""
        try:
            return await text_view_bytes(Path(record.real_path), record.mime)
        except AttachmentExtractError:
            return _error("附件文本解析失败，请改用 action=data 获取原始内容")

    async def _text_view_size(self, record: Any) -> int | ToolChunk:
        """metadata 的 text_size（文本视图字节数；无解析器＝原始字节数）。"""
        view = await self._text_view_bytes(record)
        if isinstance(view, ToolChunk):
            return view
        if view is not None:
            return len(view)
        return int(record.size)

    async def check_permissions(
        self,
        tool_input: dict[str, Any],
        context: PermissionContext,
    ) -> PermissionDecision:
        """本工具自身无额外权限面：直通交官方规则评估（deny/ask 由策略注入）。"""
        return PermissionDecision(
            behavior=PermissionBehavior.PASSTHROUGH,
            message="Attachment reading is read-only.",
        )

    async def match_rule(
        self, rule_content: str | None, tool_input: dict[str, Any]
    ) -> bool:
        """规则匹配：策略规则以 attachment_id 为内容做精确匹配。"""
        if rule_content is None:
            return True
        return tool_input.get("attachment_id") == rule_content

    # —— 输出块（metadata 不含路径；data 走官方 DataBlock） ——

    @staticmethod
    def _metadata_chunk(
        name: str, size: int, mime: str, attachment_id: str, text_size: int
    ) -> ToolChunk:
        view = json.dumps(
            {
                "attachment_id": attachment_id,
                "name": name,
                "size": size,
                "mime": mime,
                "text_size": text_size,
            },
            ensure_ascii=False,
        )
        return _chunk(view, ToolResultState.SUCCESS)

    @staticmethod
    def _text_chunk(payload: bytes) -> ToolChunk:
        try:
            text = payload.decode("utf-8")
        except UnicodeDecodeError:
            return _error(
                "该字节区间不是合法 UTF-8 文本（encoding 仅 utf-8；"
                "二进制内容请用 action=data）"
            )
        return _chunk(text, ToolResultState.SUCCESS)

    @staticmethod
    def _data_chunk(payload: bytes, mime: str, name: str) -> ToolChunk:
        block = DataBlock(
            source=Base64Source(
                data=base64.b64encode(payload).decode("ascii"), media_type=mime
            ),
            name=name,
        )
        return ToolChunk(content=[block], state=ToolResultState.SUCCESS)

    def _range_bytes(self, bounds: dict[str, Any] | None) -> tuple[int, int] | ToolChunk:
        """range 校验（§13.5）：字节区间 [start,end)，end≤start+输出上限。"""
        if bounds is None:
            return _error(
                "action=text/data 必须提供 range=[start,end) 字节区间；"
                "请提供 range 分页读取"
            )
        if not isinstance(bounds, dict):
            return _error("range 必须是 {start,end} 字节区间对象")
        start, end = bounds.get("start"), bounds.get("end")
        if not isinstance(start, int) or not isinstance(end, int) or start < 0:
            return _error("range.start/range.end 必须是非负整数（字节偏移）")
        if end <= start:
            return _error("range 必须满足 end>start（字节区间 [start,end)）")
        if end - start > ATTACHMENT_OUTPUT_LIMIT_BYTES:
            return _error(
                f"range 过大：end-start={end - start} 超过单次上限 "
                f"{ATTACHMENT_OUTPUT_LIMIT_BYTES} 字节；请缩小 range 分页读取"
            )
        return start, end


def build_attachment_tool_factory(
    service: Callable[[str], AttachmentService],
) -> Callable[[str, str, str], Awaitable[list[ReadAttachmentTool]]]:
    """extra_agent_tools 工厂（官方三参签名）。

    ``service`` 为每会话附件服务解析器：按 ``session_id`` 构造带该会话执行根
    与路径策略的 ``AttachmentService``（装配见 attachment_policy）。
    """

    async def factory(
        user_id: str, agent_id: str, session_id: str
    ) -> list[ReadAttachmentTool]:
        return [ReadAttachmentTool(service=service(session_id))]

    return factory
