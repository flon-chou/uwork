"""公开中间件装配本轮能力并记录官方执行证据，不直接调用业务工具。"""

from __future__ import annotations

import json
from collections.abc import AsyncGenerator, Callable
from pathlib import Path
from typing import Any

from agentscope.app.message_bus import MessageBus
from agentscope.message import Msg
from agentscope.middleware import MiddlewareBase
from agentscope.permission import PermissionBehavior, PermissionDecision
from agentscope.skill import Skill
from agentscope.tool import Toolkit, ToolResponse

from uwork_kernel.capability.acting import normalized_tool_arguments
from uwork_kernel.capability.references import ReferenceDirectory, ReferenceError, plugin_gate
from uwork_kernel.capability.round_assembly import assemble_referenced
from uwork_kernel.capability.skill_store import SkillStore
from uwork_kernel.expert.sub_agent_templates import template_plugin_id
from uwork_kernel.session.contract import ChatSendPayload
from uwork_kernel.session.store import ChatStore
from uwork_kernel.turn.contract import event_type
from uwork_kernel.turn.monitor import (
    _failed_snapshot,
    _mapped_tool_name,
    add_call,
    observe_round_event,
    record_monitor,
)
from uwork_kernel.turn.resources import MonitorResources, merge_resources
from uwork_kernel.turn.store import PendingReplyStore


class CapabilityRoundMiddleware(MiddlewareBase):
    def __init__(
        self,
        *,
        directory: ReferenceDirectory,
        skill_store: SkillStore,
        account_id: str,
        db_path: Path,
        session_id: str,
        agent_id: str,
        workspace: Any,
        bus: MessageBus,
        spaces: Any,
        cli_runtime: Any = None,
    ) -> None:
        self.directory, self.account, self.session = directory, account_id, session_id
        self.cli_runtime = cli_runtime
        self.skill_store = skill_store
        self.workspace, self.bus, self.agent_id = workspace, bus, agent_id
        self.pending, self.dispatches = PendingReplyStore(db_path), ChatStore(db_path)
        workspace_id = str(getattr(workspace, "workspace_id", "") or "")
        self.space_id: str | None = None
        status_of = getattr(spaces, "workspace_space_status", None)
        if workspace_id and callable(status_of):
            status = status_of(workspace_id)
            if isinstance(status, tuple) and status:
                self.space_id = str(status[0])
        self.resources = MonitorResources(
            account_id,
            db_path,
            session_id,
            spaces,
            workspace_id or None,
        )
        self.reply_id = ""
        self.skills: list[Skill] = []
        self.fixed: list[dict[str, Any]] = []
        self.calls: dict[str, str] = {}
        self.call_inputs: dict[str, str] = {}
        self.call_names: dict[str, str] = {}
        self.external: set[str] = set()
        self.selected: list[dict[str, Any]] = []

    async def on_check_permission(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Any],
    ) -> PermissionDecision:
        base: PermissionDecision = await next_handler(**input_kwargs)
        tool_call = input_kwargs.get("tool_call")
        tool_input = input_kwargs.get("tool_input")
        if getattr(tool_call, "name", "") != "AgentCreate" or not isinstance(
            tool_input, dict
        ):
            return base
        template_type = tool_input.get("subagent_type")
        if not isinstance(template_type, str):
            return base
        plugin_dirs = sorted(self.directory.assembly.installed_dirs("plugin").values())
        plugin_id = template_plugin_id(plugin_dirs, template_type)
        if plugin_id is None:
            return base
        allowed = await plugin_gate(self.directory, space_id=self.space_id)
        if allowed is not None and plugin_id not in allowed:
            return PermissionDecision(
                behavior=PermissionBehavior.DENY,
                message="当前空间未批准该插件子代理，已拒绝创建",
                decision_reason="plugin:org_space",
            )
        return base

    async def on_reply(
        self, agent: Any, input_kwargs: dict[str, Any], next_handler: Callable[..., Any]
    ) -> AsyncGenerator[Any, None]:
        if self.cli_runtime is not None:
            allowed = await plugin_gate(self.directory, space_id=self.space_id)
            self.cli_runtime.refresh(allowed_plugins=allowed)  # 每轮按启停/空间门刷新 CLI env 注入
        inputs = input_kwargs.get("inputs")
        continuation = event_type(inputs) in (
            "USER_CONFIRM_RESULT",
            "EXTERNAL_EXECUTION_RESULT",
            "USER_INTERRUPT",
        )
        if continuation:
            self.reply_id = str(getattr(inputs, "reply_id", ""))
            if self.reply_id != agent.state.reply_id:
                raise ReferenceError("CAPABILITY_REFERENCE_INVALID", "续接轮身份不一致")
            record = self.pending.get(self.reply_id)
            if record is None or record.session_id != self.session:
                raise ReferenceError("CAPABILITY_ASSEMBLY_FAILED", "原轮记录不可用，请核对")
            monitor = json.loads(record.monitor_json) if record.monitor_json else {}
            self.selected = monitor.get("capability_references", [])
            self.fixed = monitor.get("capabilities", [])
            message = agent.state.get_reply_message(agent.name)
            if message is not None:
                for block in message.content:
                    if getattr(block, "type", "") == "tool_call":
                        # N-2：续接不重发 TOOL_CALL_END，按 block.input 重建映射名。
                        self.calls[block.id] = _mapped_tool_name(block.name, block.input)
                        self.call_inputs[block.id] = block.input
                        if str(block.state) == "submitted":
                            self.external.add(block.id)
            if event_type(inputs) != "USER_INTERRUPT":
                await self._assemble(agent, resume=True)
        async for event in next_handler(**input_kwargs):
            if event_type(event) == "REPLY_START":
                self.reply_id = str(event.reply_id)
                # 先交外层计费门登记本轮；生成器继续时预检已完成。
                yield event
                await self._begin(agent, inputs)
                continue
            kind = event_type(event)
            if kind == "TOOL_CALL_START":
                self.call_names[str(getattr(event, "tool_call_id", ""))] = str(
                    getattr(event, "tool_call_name", "") or ""
                )
            elif kind == "TOOL_CALL_DELTA":
                cid = str(getattr(event, "tool_call_id", ""))
                self.call_inputs[cid] = self.call_inputs.get(cid, "") + str(
                    getattr(event, "delta", "") or ""
                )
            elif kind == "TOOL_CALL_END":
                cid = str(getattr(event, "tool_call_id", ""))
                raw = self.call_names.get(cid, "")
                self.calls[cid] = _mapped_tool_name(raw, self.call_inputs.get(cid, ""))
            await observe_round_event(
                self.pending, self.bus, self.reply_id, self.calls, event, self.external
            )
            yield event

    async def _begin(self, agent: Any, inputs: Any) -> None:
        messages = inputs if isinstance(inputs, list) else [inputs]
        message = next(
            (msg for msg in messages if isinstance(msg, Msg) and msg.role == "user"), None
        )
        payload = None
        if message is not None:
            cmid = (message.metadata or {}).get("client_message_id")
            record = self.dispatches.get(str(cmid)) if cmid else None
            if (
                record is not None
                and record.account_id == self.account
                and record.session_id == self.session
            ):
                payload = ChatSendPayload.model_validate_json(record.payload_json)
                self.selected = await self.directory.validate(
                    payload.content_parts, space_id=self.space_id)
            elif (message.metadata or {}).get("capability_references"):
                raise ReferenceError("CAPABILITY_REFERENCE_INVALID", "引用缺少本账号发送登记")
        await record_monitor(
            self.pending,
            self.bus,
            self.reply_id,
            lambda monitor: monitor.update(capability_references=self.selected),
        )
        if payload and message:
            provided = self.resources.provided(payload.attachment_ids, message.id, self.reply_id)
            await record_monitor(
                self.pending,
                self.bus,
                self.reply_id,
                lambda monitor: merge_resources(monitor, provided),
            )
        await self._assemble(agent, resume=False)

    async def _assemble(self, agent: Any, *, resume: bool) -> None:
        # 默认面技能由自持技能目录的有效集决定（§3.2.1），中间件不再过滤技能；
        # 连接器按本机启停过滤（存活实例的内存窗口由该过滤兜住，§3.19.3）。
        base_basic = agent.toolkit.tool_groups[0]
        default_mcps = self.directory.filter_default_mcps(base_basic)
        if not self.selected and default_mcps is None:
            return  # 默认面无停用连接器：不重建 Toolkit（本轮可发现面不变）
        if not self.selected:
            agent.toolkit = Toolkit(
                tools=list(base_basic.tools),
                skills_or_loaders=list(base_basic.skills_or_loaders),
                mcps=default_mcps if default_mcps is not None else list(base_basic.mcps),
                tool_groups=agent.toolkit.tool_groups[1:])
            await agent.toolkit.get_tool_schemas()
            return
        try:
            agent.toolkit, self.skills, snapshots = await assemble_referenced(
                base_basic, directory=self.directory, skill_store=self.skill_store,
                workspace=self.workspace, agent_id=self.agent_id, session_id=self.session,
                selected=self.selected, fixed=self.fixed, resume=resume,
                default_mcps=default_mcps, other_groups=agent.toolkit.tool_groups[1:],
                space_id=self.space_id)
            self.fixed = snapshots
            await record_monitor(
                self.pending, self.bus, self.reply_id,
                lambda monitor: monitor.update(capabilities=snapshots),
            )
        except Exception as exc:
            code = exc.code if isinstance(exc, ReferenceError) else "CAPABILITY_ASSEMBLY_FAILED"
            failed = [
                _failed_snapshot(ref, code, []) for ref in self.selected]
            await record_monitor(
                self.pending, self.bus, self.reply_id,
                lambda monitor: monitor.update(capabilities=failed),
            )
            raise ReferenceError(code, "本轮能力装配失败，未继续调用模型或业务工具") from exc

    async def on_system_prompt(self, agent: Any, current_prompt: str) -> str:
        required = {item["capability_id"] for item in self.selected}
        for item in self.fixed:
            if item["capability_id"] in required:
                required.update(item.get("components", []))
        loaded = [skill for skill in self.skills if skill.name.removeprefix("cap_") in required]
        if not loaded:
            return current_prompt
        return (
            current_prompt
            + "\n\n"
            + "\n\n".join(
                f"<skill name={json.dumps(skill.name)}>\n{skill.markdown}\n</skill>"
                for skill in loaded
            )
        )

    async def on_acting(
        self, agent: Any, input_kwargs: dict[str, Any], next_handler: Callable[..., Any]
    ) -> AsyncGenerator[Any, None]:
        call = input_kwargs["tool_call"]
        arguments = await normalized_tool_arguments(agent, call)
        name = call.name
        mapped_name = "Skill:" + str(arguments.get("skill")) if (
            name == "Skill" and arguments is not None and arguments.get("skill")
        ) else name
        # 到此已通过官方参数校验和 PermissionEngine；凭证/治理策略再验不授予额外权限。
        if any(mapped_name in item.get("tools", []) for item in self.fixed):
            entries = await (self.directory.read() if self.space_id is None
                             else self.directory.read(space_id=self.space_id))
            for item in self.fixed:
                if mapped_name in item.get("tools", []):
                    live = self.directory.require(entries, item["capability_id"])
                    if live.digest != item["digest"] or live.view["version"] != item["version"]:
                        raise ReferenceError(
                            "CAPABILITY_ASSEMBLY_FAILED", "能力实体已变化，停止本次调用"
                        )
        await record_monitor(
            self.pending,
            self.bus,
            self.reply_id,
            lambda monitor: add_call(monitor, call.id, mapped_name, "invoked", executed=True),
        )
        path = arguments.get("file_path") if arguments is not None else None
        existed: bool | None = None
        if isinstance(path, str):
            # S-4：相对路径按执行根解析后预判存在性，与 _file 归一同口径。
            inputs = self.resources.spaces.policy_inputs(self.session)
            target = Path(path)
            if not target.is_absolute() and inputs is not None:
                target = inputs[0] / path
            existed = target.exists()
        async for result in next_handler(**input_kwargs):
            if isinstance(result, ToolResponse):
                state = {
                    "success": "succeeded",
                    "error": "failed",
                    "denied": "denied",
                    "interrupted": "interrupted",
                }.get(str(result.state), "failed")
                resources = self.resources.collect(
                    name, arguments or {}, result, self.reply_id, call.id, existed=existed
                )

                def update(
                    monitor: dict[str, Any],
                    state: str = state,
                    resources: list[dict[str, Any]] = resources,
                ) -> None:
                    add_call(monitor, call.id, mapped_name, state, executed=True)
                    merge_resources(monitor, resources)
                    if arguments is None or (not resources and (
                        name in (
                            "Bash", "PowerShell", "Read", "Write", "Edit",
                            "read_attachment", "WebFetch",
                        )
                        or name.startswith("mcp__")
                    )):
                        gap = {
                            "tool_call_id": call.id,
                            "name": name,
                            "reason": (
                                "参数不可安全解析，未做资料归属复核"
                                if arguments is None else "未提供可核验的资料记录"
                            ),
                        }
                        if gap not in monitor["coverage"]:
                            monitor["coverage"].append(gap)

                await record_monitor(self.pending, self.bus, self.reply_id, update)
            yield result



def build_capability_round_factory(
    directory: ReferenceDirectory, skill_store: SkillStore, *,
    db_path: Path, bus: MessageBus, spaces: Any, cli_runtime: Any = None
) -> Callable[..., Any]:
    """公开中间件工厂：每轮实例装配与观测，不修改共享工作区持久设置。"""

    async def factory(
        user_id: str, agent_id: str, session_id: str, workspace: Any = None
    ) -> list[CapabilityRoundMiddleware]:
        if workspace is None:
            return []
        return [CapabilityRoundMiddleware(
            directory=directory, skill_store=skill_store,
            account_id=user_id, db_path=db_path,
            session_id=session_id, agent_id=agent_id, workspace=workspace,
            bus=bus, spaces=spaces, cli_runtime=cli_runtime,
        )]

    return factory
