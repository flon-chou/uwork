"""附件装配中间件（Task 8；设计 §13.3/§13.5）。

附件域退出官方 ``PermissionEngine`` 规则面（上传即同意，2026-12-04 附件整改）：
``AttachmentPolicyMiddleware`` 仅保留 ``on_system_prompt`` 附件用法段，不注入
tool-specific deny/ask 规则；``read_attachment`` 作为只读工具由官方引擎只读快
路径全档放行，HITL 确认卡只服务工具执行面。每次调用的最终身份重验
（account/owner/身份/hard deny）在 ``read_attachment`` 工具内完成。
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any, NamedTuple

from agentscope.middleware import MiddlewareBase

from uwork_kernel.attachment.service import (
    AttachmentPolicy,
    AttachmentService,
    PathPolicy,
)
from uwork_kernel.attachment.store import AttachmentStore
from uwork_kernel.attachment.tool import build_attachment_tool_factory

# 系统提示附件用法段（五轮反馈 bridging；文本行/裸 id/分页指引，单口径）
ATTACHMENT_USAGE_PROMPT = """

## 附件使用
- 用户消息中的附件以结构行给出：`[附件] {name}（attachment_id=<裸ID>，<mime>，<size> 字节）`。
- 读取附件用 `read_attachment` 工具：attachment_id 只接受上述结构行里的裸 ID
  （带 attref_ 前缀的是界面块 ID，不是附件 ID，传入会被拒绝）。
- 先 `action=metadata` 查看元数据与 text_size，再用 `action=text` 配
  range={"start": 起始字节, "end": 结束字节}（对象，不是数组）分页读取文本视图；
  PDF/Word/Excel/PPT 会自动解析为文本，纯文本返回原文；需要原始二进制（如图片）
  用 `action=data`。
- 超过单次上限会被拒绝，请缩小 range 分页读取。
- 仅在确实缺少必要信息时才向用户提问，避免不必要的打断。"""


class AttachmentPolicyMiddleware(MiddlewareBase):
    """附件系统提示段（§13.5：附件域不注入规则；读取走官方只读快路径）。"""

    def __init__(
        self,
        *,
        store: AttachmentStore,
        policy: AttachmentPolicy,
        account_id: str,
        session_id: str,
    ) -> None:
        self._store = store
        self._policy = policy
        self._account_id = account_id
        self._session_id = session_id

    async def on_system_prompt(self, agent: Any, current_prompt: str) -> str:
        """追加指令式附件用法段（官方 transformer；五轮反馈 bridging）。

        内容为使用指引（附件行形态/裸 id/先 metadata 后 text 分页/office
        直接给解析文本/仅在必要时向用户提问），不含路径与账号信息。
        """
        return current_prompt + ATTACHMENT_USAGE_PROMPT


class AttachmentAssembly(NamedTuple):
    """附件域装配产物：策略中间件工厂＋工具工厂（extra_agent_* 双入口）。

    ``tools`` 以 ``list[Any]`` 承载（官方 extra_agent_tools 面为
    ``list[ToolBase]``，list 不变型故由调用侧直接透传）。
    """

    policy: Callable[..., Awaitable[list[AttachmentPolicyMiddleware]]]
    tools: Callable[..., Awaitable[list[Any]]]


def build_attachment_assembly(
    account_id: str,
    db_path: Path,
    spaces: Any = None,
    workspace_id_of: Callable[[str, str, str], Awaitable[str | None]] | None = None,
) -> AttachmentAssembly:
    """账号运行时附件装配（§13.3 单源路径策略；按官方工作区实例解析执行根）。

    会话→官方工作区实例经官方会话记录读（§8.3），再按实例取空间绑定；
    无绑定/空间已删除＝无执行根：preview/system_open 根外拒绝（上传即同意，
    读取不受执行根限制）。
    """

    def _inputs(workspace_id: str | None) -> tuple[Path | None, list[str]]:
        if spaces is not None and workspace_id:
            resolved = spaces.policy_inputs(workspace_id)
            if resolved is not None:
                return resolved[0], [str(item) for item in resolved[1]]
        return None, []

    async def _instance(user_id: str, agent_id: str, session_id: str) -> str | None:
        if workspace_id_of is None:
            return None
        return await workspace_id_of(user_id, agent_id, session_id)

    async def _service(
        user_id: str, agent_id: str, session_id: str
    ) -> AttachmentService:
        root, folders = _inputs(await _instance(user_id, agent_id, session_id))
        return AttachmentService(
            db_path=db_path,
            account_id=account_id,
            execution_root=root,
            folder_paths=folders,
            policy=PathPolicy(execution_root=root, folder_paths=folders),
        )

    async def policy_factory(
        user_id: str, agent_id: str, session_id: str, workspace: Any = None
    ) -> list[AttachmentPolicyMiddleware]:
        # 官方下发的工作区实例＝会话的实例身份（§8.3）；子 Agent 随 Leader 实例
        workspace_id = str(getattr(workspace, "workspace_id", "") or "")
        root, folders = _inputs(workspace_id)
        return [
            AttachmentPolicyMiddleware(
                store=AttachmentStore(db_path),
                policy=PathPolicy(execution_root=root, folder_paths=folders),
                account_id=account_id,
                session_id=session_id,
            )
        ]

    return AttachmentAssembly(
        policy=policy_factory, tools=build_attachment_tool_factory(_service)
    )