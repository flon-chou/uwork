"""子 Agent 模板注册（设计 §4.5/§3.20.7）：内置角色＋插件 com.uwork/agents/*.md 聚合。

官方 SubAgentTemplate 为纯数据模板，在 create_app 一次注入（app 级静态）：运行期
插件安装/启停只影响下一次内核构建。官方无 model/tools 字段，二者解析后不映射
（worker 继承 leader 模型与权限面）；模板 type 全局唯一，重复按输入顺序取首个。
"""

from __future__ import annotations

import logging
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any

import yaml
from agentscope.app import SubAgentTemplate
from agentscope.permission import PermissionContext, PermissionMode

from uwork_kernel.capability.plugin_manifest import (
    PluginManifestError,
    parse_plugin_manifest,
)

logger = logging.getLogger("uwork_kernel.expert.sub_agent_templates")
ComponentGate = Callable[[str, str], bool]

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


def _builtin_templates() -> list[SubAgentTemplate]:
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


def _escape_format_literal(text: str) -> str:
    """官方用 str.format 渲染模板；转义正文花括号为字面量防 KeyError。"""
    return text.replace("{", "{{").replace("}", "}}")


def _read_agent(path: Path) -> tuple[dict[str, Any], str]:
    text = path.read_text(encoding="utf-8")
    if not text.startswith("---"):
        return {}, text.strip("\r\n")
    end = text.find("\n---", 3)
    if end < 0:
        raise ValueError("frontmatter unclosed")
    loaded: Any = yaml.safe_load(text[3:end])
    if loaded is None:
        front: dict[str, Any] = {}
    elif isinstance(loaded, dict):
        front = {str(key): value for key, value in loaded.items()}
    else:
        raise ValueError("frontmatter not object")
    return front, text[end + 4:].strip("\r\n")


def _plugin_templates(
    plugin_dirs: Iterable[Path],
    *,
    seen: set[str],
    is_component_enabled: ComponentGate | None,
    allowed_plugins: set[str] | None = None,
) -> list[SubAgentTemplate]:
    templates: list[SubAgentTemplate] = []
    for plugin_dir in plugin_dirs:
        if allowed_plugins is not None and plugin_dir.name not in allowed_plugins:
            continue
        try:
            manifest = parse_plugin_manifest(plugin_dir)
        except (PluginManifestError, OSError):
            logger.warning("plugin_subagent_skipped reason=manifest plugin=%s", plugin_dir.name)
            continue
        root = plugin_dir / "com.uwork" / "agents"
        if not root.is_dir():
            continue
        plugin_id = plugin_dir.name
        for path in sorted(root.rglob("*.md")):
            if path.is_symlink() or not path.is_file():
                continue
            rel = path.relative_to(root).as_posix()
            component_path = f"com.uwork/agents/{rel}"
            if is_component_enabled is not None and not is_component_enabled(
                plugin_id, component_path
            ):
                continue
            name = rel[:-3]
            template_type = f"{manifest.name}:{name}"
            if template_type in seen:
                logger.warning("plugin_subagent_skipped reason=duplicate type=%s", template_type)
                continue
            try:
                front, body = _read_agent(path)
            except (OSError, UnicodeDecodeError, ValueError, yaml.YAMLError):
                logger.warning("plugin_subagent_skipped reason=invalid name=%s", name)
                continue
            description = front.get("description")
            if not isinstance(description, str) or not description.strip():
                logger.warning("plugin_subagent_skipped reason=description name=%s", name)
                continue
            if not body.strip():
                logger.warning("plugin_subagent_skipped reason=body name=%s", name)
                continue
            seen.add(template_type)
            templates.append(SubAgentTemplate(
                type=template_type,
                description=description.strip(),
                system_prompt_template=_escape_format_literal(body),
                override_leader_mode=False,
                extend_leader_permission_rules=True,
                extend_leader_working_directories=True,
            ))
    return templates


def sub_agent_templates(
    plugin_dirs: Iterable[Path] | None = None,
    *,
    is_component_enabled: ComponentGate | None = None,
    allowed_plugins: set[str] | None = None,
) -> list[SubAgentTemplate]:
    builtins = _builtin_templates()
    if not plugin_dirs:
        return builtins
    seen = {template.type for template in builtins}
    return builtins + _plugin_templates(
        plugin_dirs, seen=seen, is_component_enabled=is_component_enabled,
        allowed_plugins=allowed_plugins)


def template_plugin_id(plugin_dirs: Iterable[Path], template_type: str) -> str | None:
    """由子代理模板 type（`<插件名>:<代理名>`）反查所属插件 ID（未命中返回 None）。"""
    if ":" not in template_type:
        return None
    plugin_name = template_type.partition(":")[0]
    for plugin_dir in plugin_dirs:
        try:
            manifest = parse_plugin_manifest(plugin_dir)
        except (PluginManifestError, OSError):
            continue
        if manifest.name == plugin_name:
            return plugin_dir.name
    return None
