"""子 Agent 模板注册判据（设计 §4.5）：内置 Explore/GeneralPurpose 与 default 别名。"""

from __future__ import annotations

from agentscope.permission import PermissionMode

from uwork_kernel.expert.sub_agent_templates import sub_agent_templates

PLACEHOLDERS = (
    "{team_name}",
    "{team_description}",
    "{member_name}",
    "{member_description}",
    "{leader_name}",
)


def test_registers_explore_general_purpose_and_default() -> None:
    templates = {template.type: template for template in sub_agent_templates()}
    assert set(templates) == {"Explore", "GeneralPurpose", "default"}


def test_explore_is_read_only_and_independent_of_leader_mode() -> None:
    explore = next(t for t in sub_agent_templates() if t.type == "Explore")
    assert explore.permission_context.mode is PermissionMode.EXPLORE
    assert explore.override_leader_mode is True
    assert explore.extend_leader_permission_rules is False
    assert explore.extend_leader_working_directories is True


def test_general_purpose_follows_leader() -> None:
    general = next(t for t in sub_agent_templates() if t.type == "GeneralPurpose")
    assert general.override_leader_mode is False
    assert general.extend_leader_permission_rules is True
    assert general.extend_leader_working_directories is True


def test_default_is_alias_of_general_purpose() -> None:
    templates = {template.type: template for template in sub_agent_templates()}
    assert (
        templates["default"].system_prompt_template
        == templates["GeneralPurpose"].system_prompt_template
    )
    assert (
        templates["default"].permission_context.mode
        == templates["GeneralPurpose"].permission_context.mode
    )
    assert (
        templates["default"].override_leader_mode
        == templates["GeneralPurpose"].override_leader_mode
    )
    assert (
        templates["default"].extend_leader_permission_rules
        == templates["GeneralPurpose"].extend_leader_permission_rules
    )
    assert (
        templates["default"].extend_leader_working_directories
        == templates["GeneralPurpose"].extend_leader_working_directories
    )


def test_prompts_keep_official_placeholders_and_teamsay_report() -> None:
    for template in sub_agent_templates():
        for placeholder in PLACEHOLDERS:
            assert placeholder in template.system_prompt_template, (template.type, placeholder)
        assert "TeamSay" in template.system_prompt_template, template.type
        rendered = template.system_prompt_template.format(
            team_name="团队",
            team_description="目标",
            member_name="检索员",
            member_description="职责",
            leader_name="工作台",
        )
        assert "检索员" in rendered and "工作台" in rendered


def test_build_app_exposes_registered_templates(official_app) -> None:
    registered = official_app.state.custom_subagent_templates
    assert set(registered) == {"Explore", "GeneralPurpose", "default"}
    assert registered["Explore"].permission_context.mode is PermissionMode.EXPLORE
    assert registered["default"].system_prompt_template == (
        registered["GeneralPurpose"].system_prompt_template
    )
