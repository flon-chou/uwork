"""子 Agent 模板注册（设计 §4.5）：角色配置单源，经 create_app 注入官方 AgentCreate。"""

from __future__ import annotations

from agentscope.app import SubAgentTemplate
from agentscope.permission import PermissionContext, PermissionMode

_GENERAL_PROMPT = (
    "你是 {member_name}，属于 {leader_name} 负责的团队「{team_name}」。\n\n"
    "团队目标：{team_description}\n\n"
    "你的职责：{member_description}\n\n"
    "按委派任务执行；完成后必须用 TeamSay 向 Leader 汇报结论、证据位置与未决事项。"
)

_EXPLORE_PROMPT = (
    "你是 {member_name}，属于 {leader_name} 负责的团队「{team_name}」。\n\n"
    "团队目标：{team_description}\n\n"
    "你的职责：{member_description}\n\n"
    "你是只读调研角色：只读取与检索，不写文件、不改环境、不执行有副作用的命令。"
    "完成后用 TeamSay 向 Leader 汇报结论与证据位置。"
)


def _general_purpose(type_: str, description: str) -> SubAgentTemplate:
    return SubAgentTemplate(
        type=type_,
        description=description,
        system_prompt_template=_GENERAL_PROMPT,
        override_leader_mode=False,
        extend_leader_permission_rules=True,
        extend_leader_working_directories=True,
    )


def sub_agent_templates() -> list[SubAgentTemplate]:
    return [
        SubAgentTemplate(
            type="Explore",
            description="只读调研：检索与汇总，不写文件不改环境。",
            system_prompt_template=_EXPLORE_PROMPT,
            permission_context=PermissionContext(mode=PermissionMode.EXPLORE),
            override_leader_mode=True,
            extend_leader_permission_rules=False,
            extend_leader_working_directories=True,
        ),
        _general_purpose("GeneralPurpose", "通用全能力：按委派任务执行并汇报。"),
        _general_purpose("default", "等同 GeneralPurpose，未指定类型时使用。"),
    ]
