"""附件权限注入中间件与装配（Task 8；设计 §13.3/§13.5）。

``AttachmentPolicyMiddleware.on_reply``：每轮从 ``AttachmentStore`` 查当前
session 活跃附件，按单源 ``PathPolicy``（read_attachment profile）逐附件向
官方 ``PermissionEngine`` 注入 tool-specific deny/ask 规则：hard deny→DENY、
根外→ASK、根内→不加规则（用户允许＝官方 ``rules=[]``，不添加 round-scoped
allow；ask 先于只读快路径）。规则按 ``attachment_id`` 精确匹配（工具侧
``match_rule``），source 携带策略版本（``attachment_policy:<version>``），
每轮先清后加——策略版本变化下一轮生效（§13.2 策略版本重验语义）。

不自研权限引擎：规则全部经官方 ``PermissionRule``/``PermissionEngine.add_rule``
生效；每次调用的最终重验（account/owner/身份/hard deny）在 ``read_attachment``
工具内完成，两层互为纵深。
"""

from __future__ import annotations

from collections.abc import AsyncGenerator, Awaitable, Callable
from pathlib import Path
from typing import Any, NamedTuple

from agentscope.middleware import MiddlewareBase
from agentscope.permission import (
    PermissionBehavior,
    PermissionContext,
    PermissionEngine,
    PermissionRule,
)

from uwork_kernel.attachment_service import (
    AttachmentPolicy,
    AttachmentService,
    PathPolicy,
)
from uwork_kernel.attachment_store import AttachmentStore
from uwork_kernel.attachment_tool import build_attachment_tool_factory
from uwork_kernel.attachment_types import AttachmentRecord

# 每轮重建标记：规则按 source 前缀清理（策略版本变化下一轮生效，§13.2）
ATTACHMENT_RULE_SOURCE = "attachment_policy"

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


def _drop_round_rules(context: PermissionContext) -> None:
    """清理上一轮注入的 read_attachment 规则（每轮重建，含旧版本）。"""
    for rules_map in (context.deny_rules, context.ask_rules, context.allow_rules):
        for tool in list(rules_map):
            kept = [
                rule
                for rule in rules_map[tool]
                if not str(rule.source).startswith(ATTACHMENT_RULE_SOURCE)
            ]
            if kept:
                rules_map[tool] = kept
            else:
                del rules_map[tool]


class AttachmentPolicyMiddleware(MiddlewareBase):
    """每轮附件权限注入（§13.5：tool-specific deny/ask；hard deny 优先）。"""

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

    async def on_reply(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., AsyncGenerator[Any, None]],
    ) -> AsyncGenerator[Any, None]:
        """本轮入口注入规则（工具调用前生效；先清后加）。"""
        state = getattr(agent, "state", None)
        context = getattr(state, "permission_context", None)
        if isinstance(context, PermissionContext):
            self._apply(context)
        async for item in next_handler(**input_kwargs):
            yield item

    async def on_system_prompt(self, agent: Any, current_prompt: str) -> str:
        """追加指令式附件用法段（官方 transformer；五轮反馈 bridging）。

        内容为使用指引（附件行形态/裸 id/先 metadata 后 text 分页/office
        直接给解析文本/仅在必要时向用户提问），不含路径与账号信息。
        """
        return current_prompt + ATTACHMENT_USAGE_PROMPT

    def _apply(self, context: PermissionContext) -> None:
        _drop_round_rules(context)
        engine = PermissionEngine(context)
        source = f"{ATTACHMENT_RULE_SOURCE}:{self._policy.version()}"
        for record in self._active_records():
            decision = self._policy.classify(
                record.real_path, operation="read_attachment"
            )
            if decision.behavior not in (
                PermissionBehavior.DENY,
                PermissionBehavior.ASK,
            ):
                # 根内 ALLOW：不加规则（用户允许＝官方 rules=[]，§13.5）
                continue
            engine.add_rule(
                PermissionRule(
                    tool_name="read_attachment",
                    rule_content=record.attachment_id,
                    behavior=decision.behavior,
                    source=source,
                )
            )

    def _active_records(self) -> list[AttachmentRecord]:
        """当前 session 未移除附件（与 ``AttachmentService.list_owner`` 同口径：
        removed 不出清单、denied 仍保留 DENY 规则面）。"""
        rows = self._store.list_by_owner(self._account_id, "session", self._session_id)
        return [row for row in rows if row.status != "removed"]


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
) -> AttachmentAssembly:
    """账号运行时附件装配（§13.3 单源路径策略；每会话按空间绑定解析执行根）。

    session 无绑定/空间已删除＝无执行根：全部附件走 ask（与附件路由同口径）。
    """

    def _session_inputs(session_id: str) -> tuple[Path | None, list[str]]:
        if spaces is not None:
            resolved = spaces.policy_inputs(session_id)
            if resolved is not None:
                return resolved[0], [str(item) for item in resolved[1]]
        return None, []

    def _service(session_id: str) -> AttachmentService:
        root, folders = _session_inputs(session_id)
        return AttachmentService(
            db_path=db_path,
            account_id=account_id,
            execution_root=root,
            folder_paths=folders,
            policy=PathPolicy(execution_root=root, folder_paths=folders),
        )

    async def policy_factory(
        user_id: str, agent_id: str, session_id: str
    ) -> list[AttachmentPolicyMiddleware]:
        root, folders = _session_inputs(session_id)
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
