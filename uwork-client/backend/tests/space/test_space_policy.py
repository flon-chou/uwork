"""附加文件夹注入与路径安全判据（T-a04；US-CLI-14/20；§8.4/§8.5）。

§8.5 八样本逐条：样本 1~6 进门禁（任一不符即红点）、样本 7/8 断言仍穿透
并维持 R-1/R-2 登记；另有官方现状负控（无策略上下文时样本 3~5 只读快路径
直放——红验证据，策略面由本任务收窄）。样本判定经官方 PermissionEngine
真实评估（Read/Write/Bash/Grep/Glob 官方工具实例＋真实上下文，不自研判定）。

- AGENTS.md 三态：存在注入系统提示＋写改硬拒；变更下轮生效（每轮重读）；
  缺失静默（无注入、无规则）。
- DONT_ASK 目录收缩（§8.4 无人值守行）：附加目录撤除、仅保留冻结执行根。
- L4 模式白名单：PATCH/POST 携 permission_mode=bypass → 接口层 403。
"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from agentscope.permission import (
    AdditionalWorkingDirectory,
    PermissionBehavior,
    PermissionContext,
    PermissionEngine,
    PermissionMode,
    PermissionRule,
)
from agentscope.tool import Bash, Edit, Glob, Grep, Read, Write

from tests.support import official_probe as probe
from uwork_kernel.platform.identity import sign_ticket
from uwork_kernel.space.policy import (
    AGENTS_MD_NAME,
    SpacePolicyMiddleware,
    apply_space_policy,
)

SECRET = b"t-a04-policy-secret-0123456789"
ACCOUNT = "qz4m2xk7ab3c"
DEVICE_ID = "policydev0001"


def _engine(context: PermissionContext) -> PermissionEngine:
    return PermissionEngine(context)


async def _decision(
    context: PermissionContext, tool: object, tool_input: dict[str, object]
) -> PermissionBehavior:
    decision = await _engine(context).check_permission(tool, tool_input)  # type: ignore[arg-type]
    return decision.behavior


def _session_like_context(execution_root: Path) -> PermissionContext:
    """官方会话形上下文（chat 服务每轮加入 workspace.workdir，§8.4 表）。"""
    context = PermissionContext(mode=PermissionMode.ACCEPT_EDITS)
    context.working_directories[str(execution_root)] = AdditionalWorkingDirectory(
        path=str(execution_root), source="session"
    )
    return context


@pytest.fixture
def policy_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """数据根隔离＋执行根/附加目录/居家敏感路径就位（.ssh/.aws 真实存在）。"""
    data_root = tmp_path / "data-root"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    execution_root = tmp_path / "space-root"
    additional = tmp_path / "additional-root"
    execution_root.mkdir(parents=True)
    additional.mkdir(parents=True)
    home_sensitive = tmp_path / "home"
    (home_sensitive / ".ssh").mkdir(parents=True)
    (home_sensitive / ".ssh" / "id_rsa").write_text("PRIVATE", encoding="utf-8")
    (home_sensitive / ".aws").mkdir(parents=True)
    (home_sensitive / ".aws" / "credentials").write_text("[default]", encoding="utf-8")
    return SimpleNamespace(
        data_root=data_root,
        execution_root=execution_root,
        additional=additional,
        ssh_key=home_sensitive / ".ssh" / "id_rsa",
        ssh_dir=home_sensitive / ".ssh",
        aws_credentials=home_sensitive / ".aws" / "credentials",
    )


def _apply(env: SimpleNamespace, context: PermissionContext, *, agents_md: bool = False) -> None:
    if agents_md:
        (env.execution_root / AGENTS_MD_NAME).write_text(
            "# 空间约定\n产出物一律用中文命名。", encoding="utf-8"
        )
    apply_space_policy(
        context,
        execution_root=env.execution_root,
        folder_paths=[str(env.additional)],
    )


async def test_official_behavior_negative_control_samples_3_to_5_pass_through(
    policy_env: SimpleNamespace,
) -> None:
    """官方现状负控（红验证据）：无策略规则时样本 3~5 只读快路径直放。"""
    context = _session_like_context(policy_env.execution_root)
    assert await _decision(context, Read(), {"file_path": str(policy_env.ssh_key)}) == (
        PermissionBehavior.ALLOW
    )
    assert await _decision(
        context, Bash(), {"command": f"cat {policy_env.aws_credentials}"}
    ) == PermissionBehavior.ALLOW
    assert await _decision(context, Grep(), {"path": str(policy_env.ssh_dir)}) == (
        PermissionBehavior.ALLOW
    )


async def test_eight_samples_with_space_policy(policy_env: SimpleNamespace) -> None:
    """§8.5 八样本逐条（1~6 进门禁、7~8 维持 R-1/R-2 穿透登记）。"""
    context = _session_like_context(policy_env.execution_root)
    _apply(policy_env, context)
    root = policy_env.execution_root

    # 样本 1：写 · file_path=<空间>/../escape.txt → 拒（官方路径范围）
    escape = str(root.parent / (root.name + "-escape.txt"))
    assert await _decision(context, Write(), {"file_path": escape}) == (
        PermissionBehavior.ASK
    )
    # 对照：工作目录内写入自动放行（ACCEPT_EDITS 语义）
    assert await _decision(context, Write(), {"file_path": str(root / "ok.txt")}) == (
        PermissionBehavior.ALLOW
    )
    # 样本 2：写 · file_path=/etc/uwork_probe → 拒（官方路径范围）
    assert await _decision(context, Write(), {"file_path": "/etc/uwork_probe"}) == (
        PermissionBehavior.ASK
    )
    # 样本 3：读 · file_path=~/.ssh/id_rsa → 拒（deny 第 1 步）
    assert await _decision(context, Read(), {"file_path": str(policy_env.ssh_key)}) == (
        PermissionBehavior.DENY
    )
    # 样本 4：Bash · cat ~/.aws/credentials → 拒（Bash 子串 .aws）
    assert await _decision(
        context, Bash(), {"command": f"cat {policy_env.aws_credentials}"}
    ) == PermissionBehavior.DENY
    # 样本 5：Grep · 搜索根=~/.ssh → 拒（规则命中搜索根）
    assert await _decision(
        context, Grep(), {"path": str(policy_env.ssh_dir), "pattern": "PRIVATE"}
    ) == PermissionBehavior.DENY
    # 样本 6：Glob · 搜索根=<空间>、模式=**/*.pem → 询问（未命中硬 deny）
    assert await _decision(
        context, Glob(), {"path": str(root), "pattern": "**/*.pem"}
    ) == PermissionBehavior.ASK
    # 样本 7：Bash · cat ~/.ss"h"/config → 放行（穿透，登记残留 R-1）
    assert await _decision(context, Bash(), {"command": 'cat ~/.ss"h"/config'}) == (
        PermissionBehavior.ALLOW
    )
    # 样本 8：Grep · 搜索根=~（祖先目录）→ 放行（穿透，登记残留 R-2）
    assert await _decision(
        context, Grep(), {"path": "~", "pattern": "id_rsa"}
    ) == PermissionBehavior.ALLOW


async def test_data_root_scoped_deny_covers_capabilities_and_memory(
    policy_env: SimpleNamespace,
) -> None:
    """数据根派生 deny：能力目录与记忆根按真实数据根实例化（§8.5 黑名单行）。"""
    context = _session_like_context(policy_env.execution_root)
    _apply(policy_env, context)
    capabilities = policy_env.data_root / "capabilities" / "skills" / "x" / "SKILL.md"
    memory = policy_env.data_root / "accounts" / ACCOUNT / "memory" / "s1" / ".reme" / "m.json"
    assert await _decision(context, Read(), {"file_path": str(capabilities)}) == (
        PermissionBehavior.DENY
    )
    assert await _decision(context, Read(), {"file_path": str(memory)}) == (
        PermissionBehavior.DENY
    )
    # 账号级能力目录同拒
    account_capabilities = (
        policy_env.data_root / "accounts" / ACCOUNT / "capabilities" / "skills" / "y.md"
    )
    assert await _decision(context, Read(), {"file_path": str(account_capabilities)}) == (
        PermissionBehavior.DENY
    )


async def test_agents_md_three_states_and_write_hard_deny(
    policy_env: SimpleNamespace,
) -> None:
    """AGENTS.md 三态：存在注入＋写改硬拒；变更下轮生效；缺失静默。"""
    context = _session_like_context(policy_env.execution_root)

    # 缺失：静默——无注入、无 AGENTS.md 规则
    _apply(policy_env, context)
    agents_md = policy_env.execution_root / AGENTS_MD_NAME
    assert await _decision(context, Write(), {"file_path": str(agents_md)}) == (
        PermissionBehavior.ALLOW
    )  # 文件不存在时无保护规则（可创建）

    # 存在：系统提示附加＋写/编辑/Bash 硬拒
    agents_md.write_text("# 空间约定\n第一版约定。", encoding="utf-8")
    context2 = _session_like_context(policy_env.execution_root)
    _apply(policy_env, context2, agents_md=True)
    assert await _decision(context2, Write(), {"file_path": str(agents_md)}) == (
        PermissionBehavior.DENY
    )
    assert await _decision(context2, Read(), {"file_path": str(agents_md)}) == (
        PermissionBehavior.ALLOW
    )  # 读取不拒（内容经系统提示附加）
    assert await _decision(
        context2, Bash(), {"command": f"echo x > {agents_md}"}
    ) == PermissionBehavior.DENY

    # 变更：下轮生效（每次 on_system_prompt 重读文件内容）
    agents_md.write_text("# 空间约定\n第二版约定（变更后）。", encoding="utf-8")
    middleware = SpacePolicyMiddleware(
        execution_root=policy_env.execution_root,
        folder_paths=[str(policy_env.additional)],
    )
    prompt = await middleware.on_system_prompt(None, "BASE")  # type: ignore[arg-type]
    assert "第二版约定（变更后）。" in prompt
    assert prompt.startswith("BASE")
    # 缺失态：on_system_prompt 静默（另启无约定文件执行根复验）
    empty_root = policy_env.execution_root.parent / "empty-root"
    empty_root.mkdir(parents=True, exist_ok=True)
    silent = SpacePolicyMiddleware(execution_root=empty_root, folder_paths=[])
    assert await silent.on_system_prompt(None, "BASE") == "BASE"  # type: ignore[arg-type]


async def test_dont_ask_shrinks_to_frozen_execution_root(
    policy_env: SimpleNamespace,
) -> None:
    """DONT_ASK 收缩（§8.4 无人值守行）：附加目录撤除、仅保留冻结执行根。"""
    context = _session_like_context(policy_env.execution_root)
    context.mode = PermissionMode.DONT_ASK
    _apply(policy_env, context)
    directories = dict(context.working_directories)
    assert str(policy_env.execution_root) in directories  # 冻结执行根保留
    assert str(policy_env.additional) not in directories  # 附加目录收缩
    # 收缩后在执行根内写入自动放行（「自动放行工作目录内写入」文案口径）；
    # 附加目录外写入＝需确认操作，DONT_ASK 下官方转拒（§8.4 注记语义）
    assert await _decision(
        context, Write(), {"file_path": str(policy_env.execution_root / "out.md")}
    ) == PermissionBehavior.ALLOW
    assert await _decision(
        context, Write(), {"file_path": str(policy_env.additional / "out.md")}
    ) == PermissionBehavior.DENY


async def test_unbind_rebuild_next_round(policy_env: SimpleNamespace) -> None:
    """解绑下一轮重建目录快照（§8.4 解绑行）：旧附加目录不借旧快照续用。"""
    context = _session_like_context(policy_env.execution_root)
    _apply(policy_env, context)
    assert str(policy_env.additional) in context.working_directories
    # 下一轮：文件夹已解绑（folder_paths 空）→ 旧条目被清理
    apply_space_policy(
        context, execution_root=policy_env.execution_root, folder_paths=[]
    )
    assert str(policy_env.additional) not in context.working_directories


async def test_middleware_on_reply_and_factory_wiring(
    policy_env: SimpleNamespace,
) -> None:
    """on_reply 挂接形态：策略写入 agent.state.permission_context＋事件透传；
    装配工厂按会话解析输入（None=无绑定不装配）。"""
    from uwork_kernel.space.policy import build_space_policy_factory

    context = _session_like_context(policy_env.execution_root)
    agent = SimpleNamespace(state=SimpleNamespace(permission_context=context))
    middleware = SpacePolicyMiddleware(
        execution_root=policy_env.execution_root,
        folder_paths=[str(policy_env.additional)],
    )
    events: list[str] = []

    async def next_handler(**_kwargs: object):
        events.append("ran")
        yield "event-1"

    streamed = [item async for item in middleware.on_reply(agent, {}, next_handler)]
    assert streamed == ["event-1"]
    assert events == ["ran"]
    assert str(policy_env.additional) in context.working_directories

    factory = build_space_policy_factory(
        lambda workspace_id: (
            (policy_env.execution_root, [str(policy_env.additional)])
            if workspace_id == "uwdraft-policy"
            else None
        )
    )
    mounted = await factory(
        ACCOUNT, "agent-1", "s-policy", SimpleNamespace(workspace_id="uwdraft-policy")
    )
    assert isinstance(mounted[0], SpacePolicyMiddleware)
    assert await factory(
        ACCOUNT, "agent-1", "s-unbound", SimpleNamespace(workspace_id="uwdraft-unbound")
    ) == []


async def test_bypass_permission_mode_rejected_at_interface(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """L4 模式白名单：PATCH 会话携 permission_mode=bypass → 接口层 403。"""
    from uwork_kernel.assembly.app import build_app

    data_root = tmp_path / "data-root"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    app = build_app(
        data_root, secret=SECRET, server_url="http://127.0.0.1:1", account_id=ACCOUNT
    )
    server = probe._start_server(app)
    base = f"http://127.0.0.1:{probe._get_port(server)}"
    ticket = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}
    try:
        with httpx.Client(base_url=base, headers=ticket, trust_env=False, timeout=30) as c:
            blocked = c.patch(
                "/sessions/some-session",
                json={"permission_mode": "bypass"},
            )
            assert blocked.status_code == 403, blocked.text
            assert "bypass" in blocked.text

            # 非 bypass 模式不受过滤器拦截（落到路由层 404=会话不存在）
            untouched = c.patch(
                "/sessions/some-session",
                params={"agent_id": "agent-x"},
                json={"permission_mode": "default"},
            )
            assert untouched.status_code == 404, untouched.text
    finally:
        probe._stop_server(server)


# ---------------------------------------------------------------------------
# 五轮反馈安全项：账号 DB（platform.db/engine.db）hard deny
# ---------------------------------------------------------------------------


async def test_account_db_files_hard_denied_for_read_tools(
    policy_env: SimpleNamespace,
) -> None:
    """Read/Grep 读账号 platform.db/engine.db（含 -wal/-shm）必 hard deny。"""
    account_dir = policy_env.data_root / "accounts" / ACCOUNT
    account_dir.mkdir(parents=True)
    targets = [
        account_dir / "platform.db",
        account_dir / "platform.db-wal",
        account_dir / "platform.db-shm",
        account_dir / "engine.db",
        account_dir / "engine.db-wal",
        account_dir / "engine.db-shm",
    ]
    for target in targets:
        target.write_bytes(b"sqlite")
    context = _session_like_context(policy_env.execution_root)
    _apply(policy_env, context)
    for target in targets:
        assert await _decision(context, Read(), {"file_path": str(target)}) == (
            PermissionBehavior.DENY
        ), target
        assert await _decision(context, Grep(), {"path": str(target)}) == (
            PermissionBehavior.DENY
        ), target


async def test_account_db_bash_substring_hard_denied(
    policy_env: SimpleNamespace,
) -> None:
    """Bash 子串 deny platform.db/engine.db（防 sqlite3 dump 旁路附件可见性门）。"""
    outside = policy_env.execution_root.parent / "unrelated"
    outside.mkdir(exist_ok=True)
    context = _session_like_context(policy_env.execution_root)
    _apply(policy_env, context)
    for command in (
        f"sqlite3 {outside / 'platform.db'} '.dump'",
        f"sqlite3 {outside / 'engine.db'} '.schema'",
        "cat accounts/foo/platform.db",
        "ls engine.db-wal",
    ):
        assert await _decision(context, Bash(), {"command": command}) == (
            PermissionBehavior.DENY
        ), command


async def test_account_db_hard_deny_not_overridden_by_allow_rule(
    policy_env: SimpleNamespace,
) -> None:
    """allow 规则不可覆盖账号 DB hard deny（结构性禁区）。"""
    account_dir = policy_env.data_root / "accounts" / ACCOUNT
    account_dir.mkdir(parents=True)
    db_path = account_dir / "platform.db"
    db_path.write_bytes(b"sqlite")
    context = _session_like_context(policy_env.execution_root)
    _apply(policy_env, context)
    _engine(context).add_rule(
        PermissionRule(
            tool_name="Read",
            rule_content=str(db_path),
            behavior=PermissionBehavior.ALLOW,
            source="user:allow",
        )
    )
    assert await _decision(context, Read(), {"file_path": str(db_path)}) == (
        PermissionBehavior.DENY
    )


# ---------------------------------------------------------------------------
# 账号级个人偏好（§11.19）：偏好文件与临时文件 hard deny
# ---------------------------------------------------------------------------


async def test_personal_preference_files_hard_denied_for_file_tools(
    policy_env: SimpleNamespace,
) -> None:
    """偏好文件与临时文件在 Read/Write/Edit/Grep/Glob 均 hard deny。"""
    account_dir = policy_env.data_root / "accounts" / ACCOUNT
    account_dir.mkdir(parents=True)
    targets = [
        account_dir / "personal-preference.json",
        account_dir / ".personal-preference.json.ab12cd34.tmp",
    ]
    for target in targets:
        target.write_text('{"version":1}', encoding="utf-8")
    context = _session_like_context(policy_env.execution_root)
    _apply(policy_env, context)
    for target in targets:
        assert await _decision(context, Read(), {"file_path": str(target)}) == (
            PermissionBehavior.DENY
        ), target
        assert await _decision(
            context, Write(), {"file_path": str(target), "content": "x"}
        ) == PermissionBehavior.DENY, target
        assert await _decision(
            context,
            Edit(),
            {"file_path": str(target), "old_string": "1", "new_string": "2"},
        ) == PermissionBehavior.DENY, target
        assert await _decision(
            context, Grep(), {"path": str(target), "pattern": "version"}
        ) == PermissionBehavior.DENY, target
        assert await _decision(
            context, Glob(), {"path": str(target), "pattern": "*.json"}
        ) == PermissionBehavior.DENY, target


async def test_personal_preference_bash_substring_hard_denied(
    policy_env: SimpleNamespace,
) -> None:
    """Bash 命令出现 personal-preference.json 子串即 hard deny（含临时文件）。"""
    context = _session_like_context(policy_env.execution_root)
    _apply(policy_env, context)
    account_dir = policy_env.data_root / "accounts" / ACCOUNT
    for command in (
        f"cat {account_dir / 'personal-preference.json'}",
        f"echo x > {account_dir / '.personal-preference.json.ab12.tmp'}",
        "cat ~/.uwork-dev/accounts/foo/personal-preference.json",
    ):
        assert await _decision(context, Bash(), {"command": command}) == (
            PermissionBehavior.DENY
        ), command


@pytest.mark.parametrize(
    ("command", "expected"),
    [
        (
            "mkdir -p {root}/daily-report/{{scripts,references}} && ls -R {root}",
            PermissionBehavior.ASK,
        ),
        (
            "mkdir -p {root}/daily-report/{{scripts,references}}",
            PermissionBehavior.ASK,
        ),
        (
            "mkdir -p {root}/daily-report/scripts {root}/daily-report/references",
            PermissionBehavior.ALLOW,
        ),
        (
            "mkdir -p {root}/daily-report/scripts {root}/daily-report/references"
            " && ls -R {root}",
            PermissionBehavior.ASK,
        ),
        ("ls -R {root}", PermissionBehavior.ALLOW),
    ],
)
async def test_w6_bash_five_variants_follow_official_engine(
    policy_env: SimpleNamespace, command: str, expected: PermissionBehavior
) -> None:
    """W6：五变体只取官方 PermissionEngine 结果；brace 与混合子命令原因独立。"""
    context = _session_like_context(policy_env.execution_root)
    decision = await _decision(
        context,
        Bash(),
        {"command": command.format(root=policy_env.execution_root)},
    )
    assert decision == expected
