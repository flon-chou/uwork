"""公开中间件装配本轮能力并记录官方执行证据，不直接调用业务工具。"""

from __future__ import annotations

import dataclasses
import json
from collections.abc import AsyncGenerator, Callable
from pathlib import Path
from typing import Any

from agentscope.app.message_bus import MessageBus
from agentscope.message import Msg
from agentscope.middleware import MiddlewareBase
from agentscope.skill import LocalSkillLoader, Skill
from agentscope.tool import Toolkit, ToolResponse

from uwork_kernel.capability.acting import normalized_tool_arguments
from uwork_kernel.capability.references import ReferenceDirectory, ReferenceError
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
        account_id: str,
        db_path: Path,
        session_id: str,
        agent_id: str,
        workspace: Any,
        bus: MessageBus,
        spaces: Any,
    ) -> None:
        self.directory, self.account, self.session = directory, account_id, session_id
        self.workspace, self.bus, self.agent_id = workspace, bus, agent_id
        self.pending, self.dispatches = PendingReplyStore(db_path), ChatStore(db_path)
        self.resources = MonitorResources(account_id, db_path, session_id, spaces)
        self.reply_id = ""
        self.skills: list[Skill] = []
        self.fixed: list[dict[str, Any]] = []
        self.calls: dict[str, str] = {}
        self.call_inputs: dict[str, str] = {}
        self.call_names: dict[str, str] = {}
        self.external: set[str] = set()
        self.selected: list[dict[str, Any]] = []

    async def on_reply(
        self, agent: Any, input_kwargs: dict[str, Any], next_handler: Callable[..., Any]
    ) -> AsyncGenerator[Any, None]:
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
                self.selected = await self.directory.validate(payload.content_parts)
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
        # 默认面与显式引用走同一本机有效集（§3.19.3）：无引用早退不证明默认集安全，
        # 官方种子复活的工作区副本也必须在本轮可发现面里滤掉。
        base_basic = agent.toolkit.tool_groups[0]
        filtered = await self.directory.filter_default_face(base_basic)
        if not self.selected and filtered is None:
            return  # 默认面无停用项：不重建 Toolkit（本轮可发现面不变）
        default_skills, default_mcps = filtered or (
            base_basic.skills_or_loaders, base_basic.mcps)
        if not self.selected:
            agent.toolkit = Toolkit(
                tools=list(base_basic.tools), skills_or_loaders=default_skills,
                mcps=default_mcps, tool_groups=agent.toolkit.tool_groups[1:])
            await agent.toolkit.get_tool_schemas()
            return
        try:
            entries = await self.directory.read()
            required = {item["capability_id"] for item in self.selected}
            if resume:
                # S-3：续接入口不做可选性硬门（拒绝决定须可达官方引擎）；
                # 可选性/撤销重验下沉 on_acting 逐调用门；此处仅版本/digest 钉扎。
                chosen = [item["capability_id"] for item in self.fixed]
            else:
                for ref in self.selected:
                    ref_item = self.directory.require(entries, ref["capability_id"], ref["kind"])
                    required.update(ref_item.components)
                # S-2：新轮只硬装配引用项＋组件；默认面经官方 Toolkit 原规则容错保留。
                chosen = sorted(required)
            default_skills, default_mcps = self.directory.exclude_referenced(
                default_skills, default_mcps, entries, chosen, required)
            clients = {
                c.name: c for c in await self.workspace.list_mcps(
                    agent_id=self.agent_id, session_id=self.session)
            }
            tools = list(base_basic.tools)
            self.skills = []
            snapshots = []
            for cid in chosen:
                previous = next(
                    (value for value in self.fixed if value["capability_id"] == cid), None
                )
                entry = entries.get(cid)
                if entry is None or not entry.view["selectable"]:
                    if resume and previous is not None:
                        snapshots.append(_failed_snapshot(
                            previous, "CAPABILITY_REFERENCE_UNAVAILABLE",
                            previous.get("calls", []),
                        ))
                        continue
                    self.directory.require(entries, cid)
                assert entry is not None
                item = entry
                if previous and (
                    previous["version"] != item.view["version"] or previous["digest"] != item.digest
                ):
                    raise ReferenceError(
                        "CAPABILITY_ASSEMBLY_FAILED", "原轮能力版本已变化，请结束后重试"
                    )
                names: list[str] = []
                status = "assembled"
                if item.kind == "skill":
                    loaded = await LocalSkillLoader(str(item.directory)).list_skills()
                    if len(loaded) != 1 or not loaded[0].markdown.strip():
                        raise ReferenceError("CAPABILITY_ASSEMBLY_FAILED", "技能正文读取失败")
                    skill = dataclasses.replace(loaded[0], name="cap_" + cid)
                    self.skills.append(skill)
                    names = ["Skill:" + skill.name]
                    status = "loaded" if cid in required else "assembled"
                elif item.kind == "connector":
                    client = clients.get(cid)
                    if client is None:
                        if resume:
                            snapshots.append(_failed_snapshot(
                                {**item.view, "digest": item.digest,
                                 "components": item.components},
                                "CAPABILITY_ASSEMBLY_FAILED",
                                previous.get("calls", []) if previous else [],
                                previous.get("tools", []) if previous else [],
                            ))
                            continue
                        raise ReferenceError("CAPABILITY_ASSEMBLY_FAILED", "连接器未进入会话工具集")
                    try:
                        if client.is_stateful and not client.is_connected:
                            await client.connect()
                        discovered = await client.list_tools()
                    except Exception:
                        if resume:
                            snapshots.append(_failed_snapshot(
                                {**item.view, "digest": item.digest,
                                 "components": item.components},
                                "CAPABILITY_ASSEMBLY_FAILED",
                                previous.get("calls", []) if previous else [],
                                previous.get("tools", []) if previous else [],
                            ))
                            continue
                        raise
                    names = [tool.name for tool in discovered]
                    if not names or len(names) != len(set(names)):
                        raise ReferenceError(
                            "CAPABILITY_ASSEMBLY_FAILED", "连接器未提供可用工具或名称冲突"
                        )
                    fresh = {tool.name for tool in discovered}
                    tools = [tool for tool in tools if tool.name not in fresh]
                    tools.extend(discovered)
                snapshots.append({
                    **item.view,
                    "digest": item.digest,
                    "components": item.components,
                    "tools": names,
                    "assembly": status,
                    "calls": previous.get("calls", []) if previous else [],
                })
            for snap in snapshots:
                if snap["kind"] == "plugin":
                    snap["tools"] = [
                        name
                        for child in snapshots
                        if child["capability_id"] in snap["components"]
                        for name in child["tools"]
                    ]
            if len({tool.name for tool in tools}) != len(tools):
                raise ReferenceError("CAPABILITY_ASSEMBLY_FAILED", "实例工具名称冲突")
            agent.toolkit = Toolkit(
                tools=tools,
                skills_or_loaders=[*default_skills, *self.skills],
                mcps=default_mcps,
                tool_groups=agent.toolkit.tool_groups[1:],
            )
            await agent.toolkit.get_tool_schemas()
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
            entries = await self.directory.read()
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
                        name in ("Bash", "PowerShell", "Read", "Write", "Edit", "read_attachment")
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
    directory: ReferenceDirectory, *, db_path: Path, bus: MessageBus, spaces: Any
) -> Callable[..., Any]:
    """公开中间件工厂：每轮实例装配与观测，不修改共享工作区持久设置。"""

    async def factory(
        user_id: str, agent_id: str, session_id: str, workspace: Any = None
    ) -> list[CapabilityRoundMiddleware]:
        if workspace is None:
            return []
        return [CapabilityRoundMiddleware(
            directory=directory, account_id=user_id, db_path=db_path,
            session_id=session_id, agent_id=agent_id, workspace=workspace,
            bus=bus, spaces=spaces,
        )]

    return factory
