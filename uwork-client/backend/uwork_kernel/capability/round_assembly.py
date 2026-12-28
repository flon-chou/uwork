"""本轮硬装配（§3.2.1/§3.19.3）：显式引用项与插件组件经自持目录与官方连接器面装配。

由 ``CapabilityRoundMiddleware._assemble`` 调用；非连接器失败即抛（执行边界
fail-closed），逐能力快照交调用方登记监控。连接器本轮未就绪（预热超时/失败）
记 ``degraded`` 快照并继续，不阻断整轮（§8.17.8）；续接路径保留失败快照语义。
"""

from __future__ import annotations

import dataclasses
from typing import Any

from agentscope.skill import Skill
from agentscope.tool import Toolkit

from uwork_kernel.capability.references import ReferenceDirectory, ReferenceError
from uwork_kernel.capability.skill_store import SkillStore
from uwork_kernel.turn.monitor import _failed_snapshot


async def assemble_referenced(
    base_basic: Any, *, directory: ReferenceDirectory, skill_store: SkillStore,
    workspace: Any, agent_id: str, session_id: str,
    selected: list[dict[str, Any]], fixed: list[dict[str, Any]], resume: bool,
    default_mcps: list[Any] | None, other_groups: list[Any],
    space_id: str | None = None,
) -> tuple[Toolkit, list[Skill], list[dict[str, Any]]]:
    """按本轮引用装配 Toolkit，返回（Toolkit、本轮硬装配技能、逐能力快照）。"""
    entries = await (directory.read() if space_id is None
                     else directory.read(space_id=space_id))
    required = {item["capability_id"] for item in selected}
    if resume:
        # S-3：续接入口不做可选性硬门（拒绝决定须可达官方引擎）；
        # 可选性/撤销重验下沉 on_acting 逐调用门；此处仅版本/digest 钉扎。
        chosen = [item["capability_id"] for item in fixed]
    else:
        for ref in selected:
            ref_item = directory.require(entries, ref["capability_id"], ref["kind"])
            required.update(ref_item.components)
        # S-2：新轮只硬装配引用项＋组件；默认面经官方 Toolkit 原规则容错保留。
        chosen = sorted(required)
    known_entries = await (skill_store.entries() if space_id is None
                           else skill_store.entries(space_id=space_id))
    store_entries = {entry.capability_id: entry for entry in known_entries}
    # 本轮硬装配项从默认面剔除，避免同一物化条目以两种运行名重复暴露。
    referenced = {str(store_entries[cid].path) for cid in chosen if cid in store_entries}
    default_skills = [x for x in base_basic.skills_or_loaders
                      if str(getattr(x, "dir", "")) not in referenced]
    mcps = default_mcps if default_mcps is not None else list(base_basic.mcps)
    mcps = [c for c in mcps if c.name not in required]
    clients = {
        c.name: c for c in await workspace.list_mcps(
            agent_id=agent_id, session_id=session_id)
    }
    tools = list(base_basic.tools)
    skills: list[Skill] = []
    snapshots: list[dict[str, Any]] = []
    for cid in chosen:
        previous = next(
            (value for value in fixed if value["capability_id"] == cid), None)
        entry = entries.get(cid)
        if entry is None or not entry.view["selectable"]:
            if resume and previous is not None:
                snapshots.append(_failed_snapshot(
                    previous, "CAPABILITY_REFERENCE_UNAVAILABLE",
                    previous.get("calls", []),
                ))
                continue
            directory.require(entries, cid)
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
            stored = store_entries.get(cid)
            if stored is None or not stored.skill.markdown.strip():
                raise ReferenceError("CAPABILITY_ASSEMBLY_FAILED", "技能正文读取失败")
            skill = dataclasses.replace(stored.skill, name="cap_" + cid)
            skills.append(skill)
            names = ["Skill:" + skill.name]
            status = "loaded" if cid in required else "assembled"
        elif item.kind == "connector":
            client = clients.get(cid)
            if client is None or (client.is_stateful and not client.is_connected):
                if resume:
                    snapshots.append(_failed_snapshot(
                        {**item.view, "digest": item.digest,
                         "components": item.components},
                        "CAPABILITY_ASSEMBLY_FAILED",
                        previous.get("calls", []) if previous else [],
                        previous.get("tools", []) if previous else [],
                    ))
                    continue
                # 预热超时/未就绪：本轮显式降级并继续，不阻断整轮（§8.17.8）；
                # 外层连接器中间件按预热状态归并具体原因。
                snapshots.append({
                    **item.view,
                    "digest": item.digest,
                    "components": item.components,
                    "tools": [],
                    "calls": [],
                    "assembly": "degraded",
                    "error_code": "CONNECTOR_DEGRADED",
                    "error_detail": "连接器未就绪",
                })
                continue
            try:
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
            children = [
                child for child in snapshots
                if child["capability_id"] in snap["components"]
            ]
            snap["tools"] = [name for child in children for name in child["tools"]]
            failed = next(
                (child for child in children if child.get("assembly") == "failed"), None)
            degraded = next(
                (child for child in children if child.get("assembly") == "degraded"), None)
            if failed is not None:
                snap["assembly"] = "failed"
                snap["error_code"] = failed.get("error_code", "CAPABILITY_ASSEMBLY_FAILED")
                snap["error_detail"] = failed.get("error_detail", "插件组件装配失败")
            elif degraded is not None:
                snap["assembly"] = "degraded"
                snap["error_code"] = degraded.get("error_code", "CONNECTOR_DEGRADED")
                snap["error_detail"] = degraded.get("error_detail", "插件组件连接器未就绪")
    if len({tool.name for tool in tools}) != len(tools):
        raise ReferenceError("CAPABILITY_ASSEMBLY_FAILED", "实例工具名称冲突")
    toolkit = Toolkit(
        tools=tools,
        skills_or_loaders=[*default_skills, *skills],
        mcps=mcps,
        tool_groups=other_groups,
    )
    await toolkit.get_tool_schemas()
    return toolkit, skills, snapshots
