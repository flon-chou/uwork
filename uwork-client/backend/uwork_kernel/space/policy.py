"""附加文件夹注入与路径安全（T-a04；US-CLI-14/20；§8.4/§8.5）。

- ``SpacePolicyMiddleware``：每轮 ``on_reply`` 重建附加工作目录条目
  （source="space"，先清后加——解绑下一轮生效）＋``deny_rules``/``ask_rules``
  读黑名单预置（source="space_policy"，每轮重建）；AGENTS.md 存在时经官方
  ``on_system_prompt`` 钩子附加系统提示，且写/编辑/Bash 触及约定文件硬拒。
- ``PermissionModeWhitelistFilter``：ASGI 过滤器（§8.5 L4），接口层拦截
  ``permission_mode=bypass``（403）；``/sessions/`` 仅放行携进程内密钥的内核自有
  权限模式路由调用（2026-12-01 整改轮修订）。官方 ``/schedule`` 已由装配层统一 404
  （§10.1），过滤器对它的 bypass 拦截保留为第二道防线。
- 读黑名单预置语义唯一处=软件设计 §8.5（默认值与 CI 比对一致）：硬 deny
  敏感路径＋数据根派生禁区（能力目录两级、记忆根）＋Bash 子串；``*.pem``
  正文访问硬拒、Glob 名称搜索 ask（保留用户确认语义）。清单常量单源迁移至
  ``path_policy``（Task 7，§13.3）：本模块只做官方 ``PermissionRule`` 实例化，
  不再自持清单副本。

不自研权限引擎：全部规则经官方 ``PermissionRule``/``PermissionEngine`` 生效；
样本 7/8（引号拼接/祖先搜索根）按 R-1/R-2 登记维持穿透，不另加规则。
"""

from __future__ import annotations

import hmac
from collections.abc import AsyncGenerator, Callable
from pathlib import Path
from typing import Any

from agentscope.middleware import MiddlewareBase
from agentscope.permission import (
    AdditionalWorkingDirectory,
    PermissionBehavior,
    PermissionContext,
    PermissionEngine,
    PermissionMode,
    PermissionRule,
)
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from uwork_kernel.capability.commands import (
    command_metadata_from_inputs,
    command_rules_of,
    is_command_rule_source,
)
from uwork_kernel.platform import runtime_paths
from uwork_kernel.platform.path_policy import (
    BASH_SUBSTRING_DENY,
    GLOB_ASK_PATTERNS,
    read_deny_patterns,
)
from uwork_kernel.transport.internal import INTERNAL_MODE_KEY, MODE_INTERNAL_HEADER

AGENTS_MD_NAME = "AGENTS.md"

# 每轮重建标记：目录条目与规则按 source 清理（解绑/规则变更下一轮生效，§8.4）
SPACE_DIR_SOURCE = "space"
SPACE_RULE_SOURCE = "space_policy"


def read_deny_preset(data_root: Path) -> list[PermissionRule]:
    """读黑名单预置规则（§8.5；清单单源=path_policy，本函数只实例化官方规则）。"""
    file_deny = read_deny_patterns(data_root)
    def _rule(tool_name: str, rule_content: str, behavior: PermissionBehavior) -> PermissionRule:
        return PermissionRule(
            tool_name=tool_name,
            rule_content=rule_content,
            behavior=behavior,
            source=SPACE_RULE_SOURCE,
        )

    rules = [
        _rule(tool, pattern, PermissionBehavior.DENY)
        for tool in ("Read", "Write", "Edit", "Grep")
        for pattern in file_deny
    ]
    # Glob：路径/名称搜索同样吃硬 deny（§8.5「未命中其他硬 deny 时走 ask」），
    # 仅 *.pem 让位给 ask（保留样本 6 用户确认语义）
    rules += [
        _rule("Glob", pattern, PermissionBehavior.DENY)
        for pattern in file_deny
        if pattern != "*.pem"
    ]
    rules += [
        _rule("Bash", substring, PermissionBehavior.DENY)
        for substring in BASH_SUBSTRING_DENY
    ]
    rules += [
        _rule("Glob", pattern, PermissionBehavior.ASK)
        for pattern in GLOB_ASK_PATTERNS
    ]
    return rules


def _drop_stale_entries(context: PermissionContext) -> None:
    """按 source 清理上一轮注入的目录条目与规则（每轮重建，§8.4）。"""
    for path in [
        path
        for path, entry in context.working_directories.items()
        if entry.source == SPACE_DIR_SOURCE
    ]:
        context.working_directories.pop(path, None)
    for rules_map in (context.deny_rules, context.ask_rules, context.allow_rules):
        for tool in list(rules_map):
            kept = [
                r for r in rules_map[tool]
                if r.source != SPACE_RULE_SOURCE and not is_command_rule_source(r.source)
            ]
            if kept:
                rules_map[tool] = kept
            else:
                del rules_map[tool]


def apply_space_policy(
    context: PermissionContext,
    *,
    execution_root: Path,
    folder_paths: list[str],
    command_metadata: dict[str, Any] | None = None,
) -> None:
    """每轮策略应用（§8.4/§8.5）：目录重建＋黑名单预置＋AGENTS.md 硬拒。

    DONT_ASK（无人值守）把工作目录收缩为仅该会话已冻结的执行根，防止后台
    任务改动附加目录（§8.4 无人值守行；官方 session 条目不属产品管理面）。
    """
    _drop_stale_entries(context)
    if context.mode == PermissionMode.DONT_ASK:
        for path in [
            path
            for path, entry in context.working_directories.items()
            if entry.source != "session" and path != str(execution_root)
        ]:
            context.working_directories.pop(path, None)
        context.working_directories[str(execution_root)] = AdditionalWorkingDirectory(
            path=str(execution_root), source=SPACE_DIR_SOURCE
        )
    else:
        for folder in folder_paths:
            if folder != str(execution_root):
                context.working_directories[folder] = AdditionalWorkingDirectory(
                    path=folder, source=SPACE_DIR_SOURCE
                )
    engine = PermissionEngine(context)
    for rule in read_deny_preset(runtime_paths.data_root()):
        engine.add_rule(rule)
    agents_md = execution_root / AGENTS_MD_NAME
    if agents_md.is_file():
        for tool in ("Write", "Edit"):
            for pattern in (f"*/{AGENTS_MD_NAME}", AGENTS_MD_NAME):
                engine.add_rule(
                    PermissionRule(
                        tool_name=tool,
                        rule_content=pattern,
                        behavior=PermissionBehavior.DENY,
                        source=SPACE_RULE_SOURCE,
                    )
                )
        # Bash 重定向硬拒：官方 Bash 规则为子串匹配，无法仅匹配重定向形态——
        # 保守硬拒命令中出现约定文件名（内容已注入系统提示，无 Bash 读取需要）
        engine.add_rule(
            PermissionRule(
                tool_name="Bash",
                rule_content=AGENTS_MD_NAME,
                behavior=PermissionBehavior.DENY,
                source=SPACE_RULE_SOURCE,
            )
        )
    for rule in command_rules_of(command_metadata):
        engine.add_rule(rule)


class SpacePolicyMiddleware(MiddlewareBase):
    """每轮策略中间件（§8.4 附加文件夹＋§8.5 L3 读收窄＋AGENTS.md）。

    构造参数为该会话已冻结的执行根与本轮允许的附加文件夹（由装配工厂从
    SpaceWorkspaceManager 解析）；无绑定会话不装配（§8.3 无归属不运行）。
    """

    def __init__(self, *, execution_root: Path, folder_paths: list[str]) -> None:
        self.execution_root = execution_root
        self.folder_paths = list(folder_paths)

    async def on_reply(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., AsyncGenerator[Any, None]],
    ) -> AsyncGenerator[Any, None]:
        """本轮入口写策略（工具调用前生效；目录与规则每轮重建）。"""
        state = getattr(agent, "state", None)
        context = getattr(state, "permission_context", None)
        if isinstance(context, PermissionContext):
            apply_space_policy(
                context,
                execution_root=self.execution_root,
                folder_paths=self.folder_paths,
                command_metadata=command_metadata_from_inputs(
                    input_kwargs.get("inputs")),
            )
        async for item in next_handler(**input_kwargs):
            yield item

    async def on_system_prompt(self, agent: Any, prompt: str) -> str:
        """AGENTS.md 存在时附加系统提示（每轮重读，变更下轮生效，§8.4）。"""
        agents_md = self.execution_root / AGENTS_MD_NAME
        if not agents_md.is_file():
            return prompt
        try:
            content = agents_md.read_text(encoding="utf-8").strip()
        except OSError:
            return prompt
        if not content:
            return prompt
        return (
            f"{prompt}\n\n# 空间约定（{AGENTS_MD_NAME}）\n"
            f"以下为本空间约定文件内容，产出与行为须遵守：\n{content}"
        )


def build_space_policy_factory(
    resolve_inputs: Callable[[str], tuple[Path, list[str]] | None]
) -> Callable[..., Any]:
    """装配工厂（create_app extra_agent_middlewares 公开签名）。

    ``resolve_inputs(workspace_id)`` 按官方工作区实例返回（执行根, 附加文件夹
    清单）或 None；None（无绑定/空间已删除）不装配策略中间件——无归属会话不运行
    （§8.3）。
    """

    async def factory(
        user_id: str, agent_id: str, session_id: str, workspace: Any
    ) -> list[MiddlewareBase]:
        workspace_id = getattr(workspace, "workspace_id", None)
        if not isinstance(workspace_id, str) or workspace_id == "":
            return []
        inputs = resolve_inputs(workspace_id)
        if inputs is None:
            return []
        execution_root, folder_paths = inputs
        return [
            SpacePolicyMiddleware(
                execution_root=execution_root, folder_paths=folder_paths
            )
        ]

    return factory


class PermissionModeWhitelistFilter:
    """ASGI 过滤器（§8.5 L4）：接口层拦截 ``permission_mode=bypass``。

    2026-12-01 整改轮修订：``/schedule`` 无人值守入口**任何情况下**拒绝
    bypass（403，与密钥无关）；``/sessions/`` PATCH/POST/PUT 默认拒绝
    bypass，唯一放行条件＝请求头携进程内密钥（``permission_gate`` 单例，
    只有内核自有 permission-mode 路由经 ``OfficialClient`` 签发）。非 bypass
    请求与 JSON 解析失败的体原样透传（交由后续校验层处理）。

    2026-12-30：官方 ``/schedule`` 由装配层 ``ScheduleSurfaceBlocker`` 统一 404（§10.1），
    正常请求到不了本过滤器；``/schedule`` 分支保留为第二道防线，行为不变。
    """

    _METHODS = frozenset({"PATCH", "POST", "PUT"})
    _PATH_PREFIXES = ("/sessions/", "/schedule")

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope.get("method") not in self._METHODS:
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")
        if not path.startswith(self._PATH_PREFIXES):
            await self.app(scope, receive, send)
            return
        body = bytearray()
        while True:
            message: Message = await receive()
            if message["type"] != "http.request":
                break
            body.extend(message.get("body", b""))
            if not message.get("more_body"):
                break
        if self._carries_bypass(bytes(body)) and not self._internal_allowed(scope, path):
            await _send_forbidden(send)
            return
        buffered = bytes(body)
        sent = False

        async def replay() -> Message:
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": buffered, "more_body": False}
            return {"type": "http.disconnect"}

        await self.app(scope, replay, send)

    @staticmethod
    def _carries_bypass(body: bytes) -> bool:
        import json

        try:
            parsed = json.loads(body.decode("utf-8")) if body else None
        except (UnicodeDecodeError, json.JSONDecodeError):
            return False
        return isinstance(parsed, dict) and parsed.get("permission_mode") == "bypass"

    @staticmethod
    def _internal_allowed(scope: Scope, path: str) -> bool:
        """bypass 放行判据：仅 ``/sessions/`` 更新＋进程内密钥（常时比较）。"""
        if not path.startswith("/sessions/"):
            return False  # /schedule 无密钥豁免
        headers = {
            key.decode("latin-1").lower(): value.decode("latin-1")
            for key, value in scope.get("headers", [])
        }
        candidate = headers.get(MODE_INTERNAL_HEADER, "")
        return hmac.compare_digest(candidate, INTERNAL_MODE_KEY)


async def _send_forbidden(send: Send) -> None:
    import json

    body = json.dumps(
        {
            "detail": (
                "permission_mode=bypass 不被允许（模式白名单，§8.5 L4）；"
                "完全访问仅可经内核权限模式路由对交互会话设置"
            )
        },
        ensure_ascii=False,
    ).encode("utf-8")
    await send(
        {
            "type": "http.response.start",
            "status": 403,
            "headers": [
                (b"content-type", b"application/json; charset=utf-8"),
                (b"content-length", str(len(body)).encode("ascii")),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})
