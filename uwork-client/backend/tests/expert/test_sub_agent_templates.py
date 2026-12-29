"""子 Agent 模板注册判据（设计 §4.5）：内置 Explore/GeneralPurpose 与 default 别名。"""

from __future__ import annotations

import json
from pathlib import Path

from agentscope.permission import PermissionMode

from uwork_kernel.expert.sub_agent_templates import sub_agent_templates

ACCOUNT = "qz4m2xk7ab3c"
PID = "pluginbbbb22"
SCHEMA = "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json"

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


def _agent_plugin(root: Path, agents: dict[str, str], *, name: str = "p") -> Path:
    plugin_dir = root / "capabilities" / "plugins" / PID
    plugin_dir.mkdir(parents=True, exist_ok=True)
    (plugin_dir / "plugin.json").write_text(
        json.dumps({"$schema": SCHEMA, "name": name, "version": "1.0.0"}),
        encoding="utf-8",
    )
    for aname, content in agents.items():
        target = plugin_dir / "com.uwork" / "agents" / f"{aname}.md"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    return plugin_dir


def test_plugin_agent_to_subagent_template(tmp_path: Path) -> None:
    plugin_dir = _agent_plugin(
        tmp_path,
        {"reviewer": "---\ndescription: review code\nmodel: worker-model\ntools: Read\n---\n"
                     "你是审阅者，输出 JSON 形如 {\"ok\": true}。"},
    )
    templates = sub_agent_templates(plugin_dirs=[plugin_dir])
    template = next(t for t in templates if t.type == "p:reviewer")
    assert template.description == "review code"
    assert template.system_prompt_template  # body
    # model/tools 官方无字段，不映射（如实断言）
    assert "worker-model" not in template.system_prompt_template
    rendered = template.system_prompt_template.format(
        team_name="团队", team_description="目标", member_name="审阅者",
        member_description="职责", leader_name="工作台",
    )
    assert '{"ok": true}' in rendered
    assert template.override_leader_mode is False
    assert template.extend_leader_permission_rules is True
    assert template.extend_leader_working_directories is True
    assert template.permission_context.mode is PermissionMode.DEFAULT


def test_plugin_agent_state_gate_duplicate_and_invalid(tmp_path: Path) -> None:
    plugin_dir = _agent_plugin(tmp_path, {"reviewer": "---\ndescription: ok\n---\nbody"})
    assert not [
        t for t in sub_agent_templates(
            plugin_dirs=[plugin_dir],
            is_component_enabled=lambda pid, path: False)
        if t.type == "p:reviewer"
    ]
    assert [
        t for t in sub_agent_templates(
            plugin_dirs=[plugin_dir],
            is_component_enabled=lambda pid, path: path == "com.uwork/agents/reviewer.md")
        if t.type == "p:reviewer"
    ]
    # 同类型重复：确定性取首个（避免官方 create_app 重复类型 ValueError）
    other = tmp_path / "other"
    (other / "com.uwork" / "agents").mkdir(parents=True)
    (other / "plugin.json").write_text(
        json.dumps({"$schema": SCHEMA, "name": "p", "version": "2.0.0"}), encoding="utf-8")
    (other / "com.uwork" / "agents" / "reviewer.md").write_text(
        "---\ndescription: second\n---\nbody2", encoding="utf-8")
    dup = sub_agent_templates(plugin_dirs=[plugin_dir, other])
    matches = [t for t in dup if t.type == "p:reviewer"]
    assert len(matches) == 1 and matches[0].description == "ok"
    # 缺 description / 非法 frontmatter 跳过不阻断
    bad_dir = tmp_path / "bad"
    (bad_dir / "com.uwork" / "agents").mkdir(parents=True)
    (bad_dir / "plugin.json").write_text(
        json.dumps({"$schema": SCHEMA, "name": "bad", "version": "1.0.0"}), encoding="utf-8")
    (bad_dir / "com.uwork" / "agents" / "broken.md").write_text(
        "---\ndescription: [bad\n---\nbody", encoding="utf-8")
    assert not [t for t in sub_agent_templates(plugin_dirs=[bad_dir]) if t.type.startswith("bad:")]


def test_build_app_exposes_plugin_agent_template(
    tmp_path: Path, monkeypatch
) -> None:
    import zipfile

    from uwork_kernel.assembly.app import build_app
    from uwork_kernel.installer.core import CapabilityInstaller
    from uwork_kernel.installer.plugin_installer import PluginInstaller
    from uwork_kernel.platform.db import init_databases

    data_root = tmp_path / "data"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = data_root / "accounts" / ACCOUNT
    init_databases(account_dir)
    # §3.7 启动对账会隔离无安装记录目录：夹具经真实安装器落盘登记
    source = _agent_plugin(tmp_path / "staging", {
        "reviewer": "---\ndescription: review code\n---\nreview body"},
        name="demo-plugin")
    archive = tmp_path / "demo-plugin.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("capability.json", json.dumps({
            "capability_id": PID, "kind": "plugin", "version": "1.0.0",
            "display_name": "demo-plugin",
        }))
        for path in sorted(source.rglob("*")):
            if path.is_file():
                zf.write(path, path.relative_to(source).as_posix())
    PluginInstaller(CapabilityInstaller(
        data_root, account_dir=account_dir)).install_plugin(
        archive, PID, "organization")
    app = build_app(
        data_root, secret=b"x" * 32, server_url="http://127.0.0.1:1", account_id=ACCOUNT)
    registered = app.state.custom_subagent_templates
    assert "demo-plugin:reviewer" in registered
    assert registered["demo-plugin:reviewer"].system_prompt_template == "review body"
