# 子 Agent 与执行清单实施计划（2026-12）

> 文档角色：战役计划。需求真源＝[US-CLI-100](../specs/client/expert.md)、[US-CLI-101](../specs/client/chat.md)；设计真源＝software-design §4.5、§8.14、§8.17.6、§8.17.9、§8.18、§11.17.12 与 [ADR-024](../design/architecture.md)；裁定登记＝[specs §5.11](../specs/README.md)。本文只承载任务拆解、顺序与验收门，不重复需求与设计正文。

**Goal:** 让主 Agent 在会话内委派的子 Agent 可被创建、查看与回投确认，并在发送框上方呈现官方执行清单进度，同时修正助手消息复制显隐与问答回执形态。

**Architecture:** 全部复用 AgentScope 2.0.12 官方能力：子 Agent 模板经 `create_app(custom_subagent_templates=…)` 注册；团队变更、子 Agent 人机回环、执行清单三类信号经官方中间件与内置投影器产出，主进程按白名单投影；子 Agent 过程流经主进程附属订阅读取非 Leader 会话官方事件流；回投经 Leader 会话官方 `/chat/` 由官方路由转发到子 Agent 会话。产品侧不自建执行通道、不自建投影器、不绕开 `create_app`。

**Tech Stack:** 内核 Python 3.12 · uv · AgentScope 2.0.12（钉版）· FastAPI；客户端 TypeScript · Electron · React 19 · AntD 5 + AntD X · vitest；内核 pytest + ruff + mypy strict（`files = ["uwork_kernel"]`）。

**Spec:** [US-CLI-100](../specs/client/expert.md)、[US-CLI-101](../specs/client/chat.md)、[§8.18](../design/software-design/space-chat.md)、[§11.17.12](../design/software-design/client-infra.md)、[ADR-024](../design/architecture.md)。

## Global Constraints

- AgentScope 严格钉版 2.0.12；禁止导入 `agentscope.*._*` 私有模块、禁止 monkeypatch（GUARDRAIL-14）。
- 渲染层禁止导入 electron，只经 preload 暴露的桥；跨 IPC 载荷一律在主进程按白名单投影（`src/shared/` 同源类型）。
- 内核不建第二套权限引擎、不建任务状态机、不建投影器；判定全部交官方 `PermissionEngine` 与官方状态。
- 权限请求摘要维持脱敏口径（`maskedToolInputSummary`），不得改用执行链的截断披露。
- `CUSTOM:state_updated` 只放行 `tasks_context.tasks` 的 `id/subject/state/blocks/blocked_by`；`permission_context` 不得进渲染层。
- 注释只写非显而易见的 WHY；文档与注释一律中文；术语遵守 [glossary.md](../specs/glossary.md)（用「子 Agent」「执行清单」「附属订阅」，不用禁用同义词）。
- 定向前端测试用 `pnpm exec vitest run <文件>`（`pnpm test -- <文件>` 会跑全量）；内核定向用 `uv run pytest <文件> -q`。
- 提交需用户授权：本计划不预授权提交，每任务完成后先汇报再提交。

## 范围与顺序

| 阶段 | 内容 | 依赖 | 可独立验收 |
|---|---|---|---|
| 0 | 子 Agent 轮取证门（已执行，结论不通过） | 无 | 是（结论即交付） |
| B0 | 子 Agent 运行前置修复：解析键改官方工作区实例、内部轮容量等待 | 无 | 是 |
| A | 助手 footer 复制常显＋间距、问答回执卡片 | 无 | 是 |
| B | 执行清单事件放行、内核快照补清单、进度胶囊 | 无 | 是 |
| C | 子 Agent 模板、事件放行、团队详情与侧栏过滤、回投端点、附属订阅、右栏标签 | B0 完成且取证复跑通过 | 是 |

阶段 A、B 与 B0、C 无耦合，可各自单独交付；阶段 C 未通过取证门前不进入实施。

---

## 阶段 0：取证门

### Task 0: 子 Agent 轮取证（不改产品代码）

**状态（2026-12-12）**：已执行，结论不通过（根因＝执行根按会话行解析、子 Agent 无绑定行）。整改见阶段 B0，复跑见 Task F3。

**Files:**
- 证据落 `tmp/sub-agent-probe-2026-12/`（已 gitignore，任务结束清理）
- 结论回写本文「取证结论」段

**Interfaces:**
- Consumes: 现有客户端与内核运行时（`~/.uwork-dev` 开发根）
- Produces: 一句话结论（通过／不通过）＋失败环节定位；阶段 C 的准入依据

- [ ] **Step 1: 发起最小委派**

在客户端新会话发送：「请建一个两人团队，分别负责检索与汇总，各做一件事后向我汇报。」等待主 Agent 调用 `TeamCreate` 与 `AgentCreate`。

- [ ] **Step 2: 取团队详情与子 Agent 会话身份**

Leader 会话 id 从客户端会话路由取得；成员身份从内核 HTTP 面读官方会话视图（`GET /sessions/?agent_id=<Leader agent_id>` 的响应体含 `team`：Leader + 成员 `session_id`）。把成员 `agent_id`、`session_id`、`name` 记入 `tmp/sub-agent-probe-2026-12/team.json`。

- [ ] **Step 3: 读子 Agent 会话历史与状态**

对每个成员会话读 `GET /sessions/{member_session_id}/messages?agent_id=<member_agent_id>` 与 `GET /sessions/{member_session_id}/status?agent_id=<member_agent_id>`（内核已透传官方路径，主进程 `kernelFetch` 可直取），记录：轮终态、是否存在模型调用块、最后一条工具结果及其状态、是否有 `TeamSay` 汇报。

- [ ] **Step 4: 归因失败环节**

按四类逐项排除并记录证据：空间策略（§8.4/§8.5 中间件是否要求空间绑定）、预检与空间解析（`turn/admission.py` 的 `_start_local_round` → `RoundContextResolver.resolve`）、模型守卫、提示词分层（§4.12）。内核日志位置：`<UWORK_DATA_ROOT 或 ~/.uwork-dev>/logs/kernel-<account_id>.log`。

- [ ] **Step 5: 写结论并停**

在本文「取证结论」段写：通过／不通过、失败环节、证据文件路径。**不通过则阶段 C 暂停**，按定位另立修复任务，不在本计划内预写修复方案。

**取证结论**（2026-12-12 执行）：

- 结论：不通过。子 Agent 轮在官方会话准备期即失败，无模型调用、无工具结果、无 TeamSay；阶段 C 全部任务暂停。
- 失败环节：`uwork_kernel/space/manager.py` 的 `SpaceWorkspaceManager.resolve_execution_root`（经 `space/execution_root.py` 的 `ExecutionWorkspaceManager._workdir_for`，由官方 `agentscope/app/_service/_chat.py` 在回复前调用 `get_workspace` 触发）对未绑定会话抛 `SpaceError(SPACE_SESSION_UNBOUND)`。子 Agent 会话由官方 `AgentCreate` 直接创建、不经 UWork 空间绑定，`business_space_session` 无对应行；官方把该异常归为 `error.type=setup`，成员会话无 REPLY_START，内核未登记该轮。空间策略、预检与空间解析、模型守卫、提示词分层四类均已排除（均需 REPLY_START 之后才生效，成员会话未进入）。
- 证据：`tmp/sub-agent-probe-2026-12/`（`team.json`、`member-scout-messages.json`、`member-scout2-messages.json`、`member-*-status.json`、`leader-final-messages.json`、`sessions-list-2.json`）；只读复现 `resolve_execution_root` 对两个成员会话抛 `SPACE_SESSION_UNBOUND`、对 Leader 会话返回执行根；内核日志 `~/.uwork-dev/logs/kernel-t35mr2rnnqxc.log` 中成员会话 `round start` 计数为 0。

**取证复跑结论**（2026-12-13 执行，F3；阶段 0 不通过后的整改复跑）：

- 结论：仍不通过，但失败环节已前移到产品链之外——委派请求真实发出、官方会话建立、空间绑定落行、计费预检 200 通过后，模型请求被上游供应商拒绝（阿里云百炼：Access denied, please make sure your account is in good standing，错误码指引 overdue-payment），官方推理未开始，TeamCreate 未被调用，团队与子 Agent 轮无从产生。阶段 C 继续暂停，阻塞项是供应商账号状态而非本仓代码。
- 已验证通过的整改链路（真实运行时）：① 账号库按 local_schema.sql 清库重建成功（business_space_session 含 workspace_id；旧库无该列时内核按 LOCAL_SCHEMA_INCOMPATIBLE 拒绝启动，故必须重建）；② 新会话绑定行按实例键落行（workspace_id＋space_id＋execution_root），执行根为账号层默认空间目录；③ 计费主体按官方工作区实例解析（预检 200 携带默认空间 ID，若按会话行解析会落 SPACE_SESSION_UNBOUND）；④ 本轮 SPACE_SESSION_UNBOUND 零命中，预检调用 2 次（1×200、1×409）且无 429 风暴。
- 未验证项：子 Agent 会话继承 Leader 实例的执行根、团队详情投影、子 Agent 轮的工具调用与 TeamSay、内部唤醒轮容量等待的真实排队——全部依赖上游模型可用，前置失败发生在模型调用之前。
- 环境事实：本地云端模型目录仅 qwen3.8-flash（可路由但上游欠费被拒）与 qwen4-max（MODEL_NOT_READY：尚未配置业务默认值）；公网目录的 MiniMax/Claude 系列在本地云返回 404「模型不在平台目录」。恢复供应商账号或为本地云配置一个可用通道后，按 Task 0 五步原样复跑即可。
- 证据：tmp/sub-agent-probe-2026-12/（models.json、dispatch-send.json、dispatch-send-2.json、leader-messages-2.json、leader-status-2.json、sessions-list-2.json、team-2.json、probe.py、probe2.py）；内核日志 ~/.uwork-dev/logs/kernel-t35mr2rnnqxc.log 03:11–03:13 段（round start 2 次、预检 1×200、模型网关 400 invalid_request）；上游原文 GATEWAY_UPSTREAM_REJECTED（trace_id c3y22p4nxv67 等）；账号目录备份 ~/.uwork-dev/backups/f3-20261213-030940/（含 SHA256SUMS.txt，37 文件逐项校验一致，可原样恢复旧 platform.db 与 engine.db）。

**取证复跑补记**（2026-12-15 执行，按用户指定模型 Deepseek-V4.1-Flash-1017）：

- 结论：仍不通过，失败环节与 2026-12-13 一致（上游供应商账号状态），与本仓代码无关。委派再次真实发出（会话 445f6dcc7d204f7c9d89999203b5586a）：dispatch 200 → 官方会话 201 → 空间绑定落行 → 计费预检 200 → 模型请求 400（上游欠费），官方推理未开始，团队未建立。
- 本地云模型目录三通道实测（最小请求直调网关）：deepseek-v4.1-flash-1017 与 qwen3.8-flash 同指阿里云通道，均返回 GATEWAY_UPSTREAM_REJECTED（Access denied … overdue-payment）；qwen4-max 预检 409 MODEL_NOT_READY（尚未配置业务默认值，无通道）。即当前本地环境无可用模型通道，F3 在模型调用处必然阻断。
- 补充证据（2026-12-13 03:25 那轮，Deepseek）：模型曾真实产出回复文本「我先看一下工作区现状，并同时把团队建起来。」，随后因登录令牌过期被中断——03:25:50 起云端调用（checkpoint/close）全部 401，官方续跑时归为 error.type=setup。即空间绑定与计费主体解析在模型侧均已通过，失败点仍在供应商侧与令牌时效。
- 观察（与 B0 无关，另立跟踪）：内核持有登录态快照，客户端仅在刷新事件时经 pushAuthState 推送新令牌（src/main/auth.ts:84）；客户端闲置期令牌过期后，长轮次在云端调用处持续 401 并被官方归为 setup 错。取证复跑须在客户端活跃刷新窗口内进行。
- 遗留清理：已关闭历史未封账轮（d3b76552…、probe-rep-0002、probe-42d15e9f7380），账号并发名额释放；复跑脚本 tmp/sub-agent-probe-2026-12/probe4.py（含遗留轮清理与模型固定），通道恢复后原样执行即可。


**取证复跑结论（2026-12-15 第五次，充值＋重启客户端后，Deepseek-V4.1-Flash-1017）：子 Agent 核心链路通过，Leader 续跑被两个后续问题阻断**

- **通过的核心判据**：`TeamCreate` 成功（团队「机制自检小组」`e3ea33388f6a446ab889a29ce42e9ae6`，Leader 会话 `b3608ced306c47969d68cc6f2d46d983`）；`AgentCreate` 成功（成员 scout：agent `15273bef2009474ab95350050610b836`、session `2269325c004a4e469cfff6dc539ba0a0`）；scout 轮完整执行——模型网关 `chat/completions` 200、工具 `Bash`/`Write`/`TeamSay`、轮 `completed`，产物 `scout-notes.md` 落在 **Leader 的空间执行根** `~/.uwork-dev/accounts/t35mr2rnnqxc/spaces/l4mz2ncd74wt/`（执行根继承生效），全程无 `SPACE_SESSION_UNBOUND`；`AskUser` 链路真实触发并由 probe5 代答（选中「团队机制自检（推荐）」）后 `dispatched` 续跑完成。
- **容量等待按设计工作**：不再出现 22 秒 171 轮热循环；Leader 唤醒轮每 ~63 秒一次、单轮最多等待 60 秒后 `billing_stopped`（日志 `round start` 间隔与预检 429 频率吻合）。
- **待跟进问题一（容量持续被占满）**：15:29:53–15:35:48 期间 107 次预检 429（`BILLING_CONCURRENCY_LIMIT`），7 个唤醒轮全部被拒；scout 轮 15:30:23 已 close 200，Leader 首轮 `cea0bcad` 本地已 `terminal/completed` 但云端 close 直到 15:36:23 才首次尝试（401 失败）。容量占用与封账时机需另查（涉及云端轮执行态与本地封账链，不在 B0 范围）。
- **待跟进问题二（令牌约 15 分钟过期）**：内核 15:20:49 启动，15:35:53 起云调用 401（`/api/v1/me/organization` 200→401），此后唤醒轮 `AUTH_INVALID_CREDENTIALS`、close 401——既有「内核持有登录态快照、刷新不推新令牌」问题的复现。
- **未完成部分**：Leader 收到 scout 汇报后的续跑连续被上述两点阻断，汇总成员未创建、团队最终汇报未产出。证据：`tmp/sub-agent-probe-2026-12/`（`team-5.json`、`team-5b.json`、`leader-messages-5*.json`、`member-2269325c…-messages-5b.json`、`ask-answer-5.json`、`dispatch-send-4.json`）；内核日志 15:20–15:40 段。
- **阶段 0 判定（2026-12-15）**：第五次复跑的子 Agent 核心判据通过；第六次复跑在 B-1/B-2 修复后进一步完成两个成员及 Leader 的端到端闭环，阶段 0 最终通过。

**第六次端到端复验（2026-12-15，Deepseek-V4.1-Flash-1017）**：委派发送、AskUser 作答、TeamCreate、researcher 执行与 TeamSay、Leader 续跑创建 summarizer、summarizer 执行与 TeamSay、Leader 最终汇报均完成。5 个本地轮均 terminal/completed，5 个云端批次均 closed/terminal，running 占用与 outbox pending 均为 0。16:59 的短暂容量拒绝经同轮等待后恢复；17:09:07 主进程主动续期推送内核 HTTP 200，17:05 起观察窗口内无 401。阶段 B0 与两阻断收口，后续仍按 A→B→C 实施顺序推进。
---

## 阶段 B0：子 Agent 运行前置修复（ADR-025）

> 阶段 0 取证不通过后的整改：按官方架构把「会话→空间/执行根」的解析键改为官方工作区实例（`SessionConfig.workspace_id`），并让官方内部唤醒轮的容量拒绝不再以结束回复收场。不兼容旧业务代码、不打补丁：删除「先建后绑」端点，旧绑定行不回填，账号库按 `local_schema.sql` 清库重建（**清库重建须用户单独授权**）。

### Task F1a: 绑定与执行根改按官方工作区实例

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/platform/schema/local_schema.sql`（`business_space_session` 增 `workspace_id TEXT NOT NULL` 与 `uq_space_session_workspace` 唯一索引）
- Modify: `uwork-client/backend/uwork_kernel/platform/db.py:27-40`（`assert_local_schema` 增 `workspace_id`）
- Modify: `uwork-client/backend/uwork_kernel/space/manager.py`（`PreparedSessionBinding` 增 `workspace_id`；`prepare_session_binding` 增参；`bind_prepared` 写列；`resolve_execution_root` 改按实例并返回 `Path | None`；删除 `bind_session`）
- Modify: `uwork-client/backend/uwork_kernel/space/execution_root.py`（`_workdir_for` 按实例解析）
- Modify: `uwork-client/backend/uwork_kernel/api/spaces.py`（删除 `POST /v1/sessions/{session_id}/bind` 与 `BindSessionPayload`）
- Modify: `uwork-client/backend/uwork_kernel/dispatch/send.py`（建会话后读回官方 `config.workspace_id`，与传入值不一致即报错）
- Test: `uwork-client/backend/tests/space/test_space_workspace.py`、`uwork-client/backend/tests/space/test_spaces.py`

**Interfaces:**
- Consumes: 官方 `get_workspace(user_id, agent_id, session_id, workspace_id)`；官方会话 `config.workspace_id`；产品实例前缀 `uwdraft_`（`draft_workspace_id`）
- Produces: `SpaceWorkspaceManager.resolve_execution_root(workspace_id: str) -> Path | None`（非产品实例返回 `None`）；`PreparedSessionBinding.workspace_id: str`；`ExecutionWorkspaceManager(..., resolve_execution_root: Callable[[str], str | None])`

- [ ] **Step 1: 写失败测试**

`tests/space/test_space_workspace.py` 追加（既有夹具的 resolver 同步改为按 workspace_id）：

```python
async def test_worker_inherits_leader_workspace_instance(tmp_path: Path) -> None:
    account = tmp_path / "accounts" / "acc"
    account.mkdir(parents=True)
    leader_root = tmp_path / "leader-root"
    leader_root.mkdir()
    seen: list[str] = []

    def resolve(workspace_id: str) -> str | None:
        seen.append(workspace_id)
        return str(leader_root) if workspace_id == "uwdraft_leader" else None

    manager = ExecutionWorkspaceManager(str(account), resolve_execution_root=resolve)
    try:
        worker = await manager.get_workspace("acc", "agent-worker", "session-worker", "uwdraft_leader")
        assert worker.workdir == str(leader_root)
        assert seen == ["uwdraft_leader"]
    finally:
        await manager.close_all()


async def test_official_instance_without_binding_uses_agent_default(tmp_path: Path) -> None:
    account = tmp_path / "accounts" / "acc"
    account.mkdir(parents=True)
    manager = ExecutionWorkspaceManager(str(account), resolve_execution_root=lambda _wid: None)
    try:
        workspace = await manager.get_workspace("acc", "agent-x", "session-x", "official-minted")
        assert workspace.workdir == str(account / "agents" / "agent-x")
    finally:
        await manager.close_all()
```

`tests/space/test_spaces.py` 追加：

```python
def test_execution_root_resolves_by_workspace_instance(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    account_dir = tmp_path / "accounts" / "acc"
    account_dir.mkdir(parents=True)
    init_databases(account_dir)
    manager = SpaceWorkspaceManager(account_dir)
    monkeypatch.setattr(manager, "_require_device_id", lambda: "device-1")
    prepared = manager.prepare_session_binding(
        None, owner_key="uwdraft_leader", workspace_id="uwdraft_leader"
    )
    manager.bind_prepared("session-leader", prepared)
    assert manager.resolve_execution_root("uwdraft_leader") == Path(prepared.execution_root)
    assert manager.resolve_execution_root("official-minted") is None
    with pytest.raises(SpaceError) as excinfo:
        manager.resolve_execution_root("uwdraft_missing")
    assert excinfo.value.code == SPACE_SESSION_UNBOUND
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd uwork-client/backend && uv run pytest tests/space/test_space_workspace.py tests/space/test_spaces.py -q`
Expected: FAIL（`_workdir_for` 仍按 session 解析、`resolve_execution_root` 仍按 session 且不返回 `None`、`prepare_session_binding` 无 `workspace_id` 形参）

- [ ] **Step 3: 改 schema 与结构保护**

`local_schema.sql` 的 `business_space_session` 增列与唯一索引（§2.7.2 已登记）：

```sql
  workspace_id TEXT NOT NULL,
```

```sql
CREATE UNIQUE INDEX uq_space_session_workspace ON business_space_session (workspace_id);
```

`platform/db.py` 的 `assert_local_schema`：

```python
    missing = ({"icon", "color"} - space_columns) | ({"title_source", "workspace_id"} - session_columns)
```

- [ ] **Step 4: 改管理器**

`space/manager.py`：

```python
PRODUCT_WORKSPACE_PREFIX = "uwdraft_"


def resolve_execution_root(self, workspace_id: str) -> Path | None:
    """按官方工作区实例读取执行根快照（§8.3）；非产品实例返回 None（交官方默认工作区）。"""
    if not workspace_id.startswith(PRODUCT_WORKSPACE_PREFIX):
        return None
    device_id = self._require_device_id()
    with connect_db(self._db_path) as conn:
        row = conn.execute(
            "SELECT execution_root, device_id FROM business_space_session"
            " WHERE workspace_id=?",
            (workspace_id,),
        ).fetchone()
    if row is None:
        raise SpaceError(
            SPACE_SESSION_UNBOUND,
            f"工作区实例未建立空间关联：{workspace_id}（§8.3）",
        )
    root_text, bound_device = str(row[0]), str(row[1])
    if bound_device != device_id:
        raise SpaceError(SPACE_EXECUTION_ROOT_UNAVAILABLE, "执行根属于其他设备")
    return Path(root_text)
```

`PreparedSessionBinding` 增 `workspace_id: str`；`prepare_session_binding(space_id, *, owner_key, workspace_id)` 填入；`bind_prepared` 的 INSERT 增该列；删除 `bind_session` 方法。

- [ ] **Step 5: 改执行根工作区管理器**

`space/execution_root.py`：

```python
    def _workdir_for(self, agent_id: str, session_id: str, workspace_id: str | None) -> str:
        if session_id == "" or workspace_id is None:
            return os.path.join(self._basedir, "agents", agent_id)
        root = self._resolve_execution_root(workspace_id)
        return root if root is not None else os.path.join(self._basedir, "agents", agent_id)
```

`get_workspace` 在 `workspace_id` 解析（含官方 `assign_workspace_id`）之后调用 `self._workdir_for(agent_id, session_id, workspace_id)`。

- [ ] **Step 6: 删除先建后绑端点并对齐绑定键**

`api/spaces.py` 删除 `POST /v1/sessions/{session_id}/bind` 路由与 `BindSessionPayload`；`dispatch/send.py` 在 `ensure_session` 之后读回官方会话 `config.workspace_id`，与传入的 `workspace_id` 不一致时抛显式错误（不静默写错键）。

- [ ] **Step 7: 迁移受影响测试**

以下测试用 `/v1/sessions/{id}/bind` 建绑定，改为经 `/v1/chat/send` 建会话（内核同一命令内建官方会话并绑定），或直接调 `prepare_session_binding`＋`bind_prepared`：`tests/space/test_spaces.py`、`tests/turn/test_interrupt.py`、`tests/model/test_custom_models.py`、`tests/transport/test_official_stream_frames.py`、`tests/dispatch/test_chat_send.py`（假上游的 `bind_session` 替身删除）。

- [ ] **Step 8: 跑测试与 lint**

Run: `cd uwork-client/backend && uv run pytest tests/space tests/dispatch tests/turn tests/model tests/transport -q && cd ../.. && make kernel-lint`
Expected: PASS

- [ ] **Step 9: 汇报后提交（清库重建另行授权）**

```bash
git add uwork-client/backend/uwork_kernel/platform/schema/local_schema.sql uwork-client/backend/uwork_kernel/platform/db.py uwork-client/backend/uwork_kernel/space/manager.py uwork-client/backend/uwork_kernel/space/execution_root.py uwork-client/backend/uwork_kernel/api/spaces.py uwork-client/backend/uwork_kernel/dispatch/send.py uwork-client/backend/tests
git commit -m "refactor(kernel): 执行根与空间绑定改按官方工作区实例解析"
```

### Task F1b: 空间策略与计费上下文按工作区实例解析

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/space/manager.py`（`policy_inputs`、`session_space_status` 改按 `workspace_id`，后者改名 `workspace_space_status`）
- Modify: `uwork-client/backend/uwork_kernel/space/policy.py:205-229`（工厂用官方 `workspace.workspace_id`）
- Modify: `uwork-client/backend/uwork_kernel/turn/contract.py:139-153`（`RoundContextResolver` 按实例解析）
- Modify: `uwork-client/backend/uwork_kernel/turn/admission.py`（注入 `workspace_id_of`；`_start_local_round` 改异步取实例）
- Modify: `uwork-client/backend/uwork_kernel/assembly/app.py:100-150,276`（storage 提前成变量；注入 `workspace_id_of`）
- Test: `uwork-client/backend/tests/turn/test_chat_round.py`、`uwork-client/backend/tests/space/test_space_workspace.py`

**Interfaces:**
- Consumes: 官方中间件工厂第四参 `workspace`（含 `workspace_id`）；官方 `storage.get_session(user_id, agent_id, session_id)`
- Produces: `RoundContextResolver(workspace_space_of).resolve(workspace_id: str | None, agent) -> ResolvedContext`（`SessionSpaceOf` 改名 `WorkspaceSpaceOf`，签名不变、参数语义改为 workspace_id）；`build_billing_middleware_factory(..., workspace_id_of: Callable[[str, str, str], Awaitable[str | None]])`；`BillingRoundMiddleware.__init__` 增 `user_id`、`agent_id`、`workspace_id_of` 三参

- [ ] **Step 1: 写失败测试**

`tests/turn/test_chat_round.py` 追加：

```python
async def test_round_context_uses_workspace_instance(store: PendingReplyStore, db: Path) -> None:
    billing = PrecheckCloud(ACCEPTED)
    rig = MiddlewareRig(billing, store, db, [TEXT, REPLY_END_OK])
    rig.resolver = RoundContextResolver(lambda wid: (SPACE, "active") if wid == "uwdraft_x" else None)
    await rig.run()
    assert billing.precheck_calls[0]["space_id"] == SPACE
```

（`MiddlewareRig` 需按新签名接收 `workspace_id_of`：测试里传 `async def _wid(_u, _a, _s): return "uwdraft_x"`，并把 `resolver` 换成按实例解析的实例。）

- [ ] **Step 2: 跑测试确认失败**

Run: `cd uwork-client/backend && uv run pytest tests/turn/test_chat_round.py -q`
Expected: FAIL（resolver 仍按 session、工厂无 `workspace_id_of`）

- [ ] **Step 3: 改解析器与策略工厂**

`turn/contract.py`：

```python
class RoundContextResolver:
    """从工作区实例绑定与 agent.model 解析本轮计费上下文。"""

    def __init__(self, workspace_space_of: WorkspaceSpaceOf) -> None:
        self._workspace_space_of = workspace_space_of

    def resolve(self, workspace_id: str | None, agent: Any) -> ResolvedContext:
        space = self._workspace_space_of(workspace_id) if workspace_id else None
        ...
```

`space/policy.py` 工厂：

```python
    async def factory(user_id: str, agent_id: str, session_id: str, workspace: Any) -> list[MiddlewareBase]:
        workspace_id = getattr(workspace, "workspace_id", None)
        if not isinstance(workspace_id, str) or workspace_id == "":
            return []
        inputs = resolve_inputs(workspace_id)
        if inputs is None:
            return []
        execution_root, folder_paths = inputs
        return [SpacePolicyMiddleware(execution_root=execution_root, folder_paths=folder_paths)]
```

`space/manager.py` 的 `policy_inputs` 与 `session_space_status` 查询改 `WHERE workspace_id=?`，后者改名 `workspace_space_status`。

- [ ] **Step 4: 改计费中间件注入**

`turn/admission.py`：`build_billing_middleware_factory` 增 `workspace_id_of` 形参；`BillingRoundMiddleware.__init__` 增 `user_id`、`agent_id`、`workspace_id_of` 三参并持有；`_start_local_round` 改为异步，先取实例再解析：

```python
    async def _start_local_round(self, reply_id: str, session_id: str, agent: Any, *, billable: bool) -> Any:
        effective_billable = billable and not is_byok_model(agent)
        self._reply_id = reply_id
        self._billable = effective_billable
        workspace_id = await self._workspace_id_of(self._user_id, self._agent_id, session_id)
        ctx = self._resolver.resolve(workspace_id, agent)
        return self._pending.upsert_started(...)
```

`on_reply` 中两处调用改为 `await self._start_local_round(...)`。`tests/turn/test_chat_round.py` 的 `MiddlewareRig` 同步按新构造签名传入 `user_id`/`agent_id`/`workspace_id_of`。

`assembly/app.py`：把 `AsyncSQLAlchemyStorage(...)` 提前为变量 `storage` 并同时传给 `create_app`；注入：

```python
async def workspace_id_of(user_id: str, agent_id: str, session_id: str) -> str | None:
    record = await storage.get_session(user_id, agent_id, session_id)
    if record is None:
        return None
    workspace_id = record.config.workspace_id
    return workspace_id if isinstance(workspace_id, str) and workspace_id != "" else None
```

- [ ] **Step 5: 跑测试与 lint**

Run: `cd uwork-client/backend && uv run pytest tests/turn tests/space -q && cd ../.. && make kernel-lint`
Expected: PASS

- [ ] **Step 6: 汇报后提交**

```bash
git add uwork-client/backend/uwork_kernel/space uwork-client/backend/uwork_kernel/turn uwork-client/backend/uwork_kernel/assembly/app.py uwork-client/backend/tests
git commit -m "refactor(kernel): 空间策略与计费上下文按工作区实例解析"
```

### Task F2: 官方内部唤醒轮的容量等待

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/turn/admission.py`（模块常量＋`on_reply` 预检段＋新增 `_await_capacity`）
- Test: `uwork-client/backend/tests/turn/test_chat_round.py`

**Interfaces:**
- Consumes: `parse_precheck` 的 `verdict.code == BILLING_CONCURRENCY_LIMIT`；`client_message_id_of(input_kwargs)`（内部轮为 `None`）
- Produces: 模块常量 `CAPACITY_WAIT_INITIAL = 0.5`、`CAPACITY_WAIT_MAX = 5.0`、`CAPACITY_WAIT_LIMIT = 60.0`；`BillingRoundMiddleware._await_capacity(record, session_id)`

- [ ] **Step 1: 写失败测试**

`tests/turn/test_chat_round.py` 追加：

```python
CAPACITY_429 = httpx.Response(
    429, json={"code": "BILLING_CONCURRENCY_LIMIT"},
    headers={"content-type": "application/problem+json"},
)


class ScriptedPrecheckCloud(PrecheckCloud):
    """按脚本回放预检响应（容量等待用例）。"""

    def __init__(self, responses: list[httpx.Response]) -> None:
        super().__init__(responses[0])
        self._responses = list(responses)

    async def precheck(self, reply_id, session_id, space_id, model_id):
        self.precheck_calls.append({
            "reply_id": reply_id, "session_id": session_id,
            "space_id": space_id, "model_id": model_id,
        })
        return self._responses.pop(0) if self._responses else self.verdict


async def test_internal_round_waits_for_capacity_then_proceeds(
    store: PendingReplyStore, db: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(admission, "CAPACITY_WAIT_LIMIT", 0.3)
    monkeypatch.setattr(admission, "CAPACITY_WAIT_INITIAL", 0.01)
    monkeypatch.setattr(admission, "CAPACITY_WAIT_MAX", 0.01)
    billing = ScriptedPrecheckCloud([CAPACITY_429, CAPACITY_429, ACCEPTED])
    rig = MiddlewareRig(billing, store, db, [TEXT, REPLY_END_OK])
    await rig.run()
    assert len(billing.precheck_calls) == 3
    assert rig.released == ["REPLY_START", "TEXT_BLOCK_DELTA", "REPLY_END"]


async def test_interactive_round_rejects_capacity_immediately(
    store: PendingReplyStore, db: Path
) -> None:
    billing = ScriptedPrecheckCloud([CAPACITY_429, ACCEPTED])
    rig = MiddlewareRig(billing, store, db, [TEXT, REPLY_END_OK], inputs=[MsgLike("cmid-1")])
    with pytest.raises(BillingStopError):
        await rig.run()
    assert len(billing.precheck_calls) == 1


async def test_capacity_wait_gives_up_after_limit(
    store: PendingReplyStore, db: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(admission, "CAPACITY_WAIT_LIMIT", 0.05)
    monkeypatch.setattr(admission, "CAPACITY_WAIT_INITIAL", 0.01)
    monkeypatch.setattr(admission, "CAPACITY_WAIT_MAX", 0.01)
    billing = ScriptedPrecheckCloud([CAPACITY_429] * 20)
    rig = MiddlewareRig(billing, store, db, [TEXT, REPLY_END_OK])
    with pytest.raises(BillingStopError):
        await rig.run()
    assert len(billing.precheck_calls) > 1
```

（`admission` 模块以 `from uwork_kernel.turn import admission` 导入供 monkeypatch。）

- [ ] **Step 2: 跑测试确认失败**

Run: `cd uwork-client/backend && uv run pytest tests/turn/test_chat_round.py -q`
Expected: FAIL（容量拒绝立即结束、无等待常量）

- [ ] **Step 3: 实现等待**

`turn/admission.py` 模块级常量与导入：

```python
from uwork_kernel.turn.ledger import BILLING_CONCURRENCY_LIMIT

CAPACITY_WAIT_INITIAL = 0.5
CAPACITY_WAIT_MAX = 5.0
CAPACITY_WAIT_LIMIT = 60.0
```

`on_reply` 预检段：

```python
        if self._billable:
            verdict = parse_precheck(await precheck_or_none(self._billing, record, session_id))
            if (
                verdict.kind == "rejected"
                and verdict.code == BILLING_CONCURRENCY_LIMIT
                and client_message_id is None
            ):
                verdict = await self._await_capacity(record, session_id)
            if verdict.kind == "rejected":
                ...  # 既有拒绝分支不变
```

新增方法：

```python
    async def _await_capacity(self, record: Any, session_id: str) -> Any:
        """官方内部轮遇容量拒绝：同轮有界等待复检，不以结束回复收场（§5.5.2）。"""
        self._pending.transition(record.reply_id, run_state=RunState.WAITING_ADMISSION)
        delay = CAPACITY_WAIT_INITIAL
        waited = 0.0
        verdict = parse_precheck(await precheck_or_none(self._billing, record, session_id))
        while (
            verdict.kind == "rejected"
            and verdict.code == BILLING_CONCURRENCY_LIMIT
            and waited < CAPACITY_WAIT_LIMIT
        ):
            await asyncio.sleep(delay)
            waited += delay
            delay = min(delay * 2, CAPACITY_WAIT_MAX)
            verdict = parse_precheck(await precheck_or_none(self._billing, record, session_id))
        self._pending.transition(record.reply_id, run_state=RunState.RUNNING)
        return verdict
```

- [ ] **Step 4: 跑测试与 lint**

Run: `cd uwork-client/backend && uv run pytest tests/turn -q && cd ../.. && make kernel-lint`
Expected: PASS

- [ ] **Step 5: 汇报后提交**

```bash
git add uwork-client/backend/uwork_kernel/turn/admission.py uwork-client/backend/tests/turn/test_chat_round.py
git commit -m "feat(kernel): 官方内部唤醒轮容量拒绝改为同轮有界等待"
```

### Task F3: 取证复跑

**Files:**
- 证据落 `tmp/sub-agent-probe-2026-12/`
- 结论回写本文「取证结论」段

**Interfaces:**
- Consumes: F1a/F1b/F2 完成后重建的账号库与重启的客户端
- Produces: 通过／不通过结论；阶段 C 的准入

- [ ] **Step 1: 重建账号库并重启客户端**（须用户授权；按红线流程：停进程→整目录备份＋SHA-256→清库重建→失败从备份恢复）
- [ ] **Step 2: 重跑 Task 0 五步**（发起最小委派、取团队详情、读成员会话、四类排除、写结论）
- [ ] **Step 3: 核验无预检风暴**（内核日志中 `POST /api/v1/billing/rounds` 无每秒多条 429；成员轮按容量排队而非失败）
- [ ] **Step 4: 回写结论并汇报**

## 阶段 A：助手 footer 与问答回执

### Task A1: 助手消息复制常显与 footer 间距 8px

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat.css:1258-1290`
- Test: `uwork-client/frontend/src/renderer/src/pages/chat/__tests__/chatFooterCss.test.ts`（新建）

**Interfaces:**
- Consumes: 现有 `.uw-chat-assistant-footer`、`.uw-chat-user-action`、`.uw-chat-user-actions` 样式
- Produces: 助手 footer 复制按钮常显；footer 与正文间距 `--uw-space-2`；用户气泡操作仍为 hover 显现

- [x] **Step 1: 写失败测试**

```ts
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(path.resolve(__dirname, "../chat.css"), "utf8");

describe("助手 footer 复制显隐与间距", () => {
  it("助手 footer 不再对复制按钮设 hover 才显", () => {
    expect(css).not.toMatch(/\.uw-chat-assistant-footer\s+\.uw-chat-user-action\s*\{[^}]*opacity:\s*0/s);
    expect(css).not.toMatch(/\.uw-chat-assistant-footer:hover\s+\.uw-chat-user-action/s);
    expect(css).not.toMatch(/\.uw-chat-assistant-footer:focus-within\s+\.uw-chat-user-action/s);
  });

  it("用户气泡操作仍为 hover 显现", () => {
    expect(css).toMatch(/\.uw-chat-user-bubble:hover\s+\.uw-chat-user-actions/s);
  });

  it("footer 与正文间距为 8px token", () => {
    expect(css).toMatch(/\.uw-chat-assistant-footer\s*\{[^}]*margin-top:\s*var\(--uw-space-2\)/s);
  });
});
```

- [x] **Step 2: 跑测试确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/chat/__tests__/chatFooterCss.test.ts`
Expected: FAIL（现有 CSS 含 `opacity: 0` 与 `--uw-space-3`）

- [x] **Step 3: 改样式**

删除 `chat.css` 中这三条助手 footer 专属规则（约 1283–1290 行）：

```css
.uw-chat-assistant-footer .uw-chat-user-action {
  opacity: 0;
  transition: opacity var(--uw-t-fast) var(--uw-ease);
}
.uw-chat-assistant-footer:hover .uw-chat-user-action,
.uw-chat-assistant-footer:focus-within .uw-chat-user-action {
  opacity: 1;
}
```

并把 `.uw-chat-assistant-footer` 的 `margin-top: var(--uw-space-3)` 改为 `margin-top: var(--uw-space-2)`。用户气泡的 `.uw-chat-user-bubble:hover .uw-chat-user-actions` 规则不动。

- [x] **Step 4: 跑测试确认通过＋组件测试不回归**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/chat/__tests__/chatFooterCss.test.ts src/renderer/src/pages/chat/__tests__/assistantFooter.test.tsx`
Expected: PASS

- [ ] **Step 5: 汇报后提交**

```bash
git add uwork-client/frontend/src/renderer/src/pages/chat.css uwork-client/frontend/src/renderer/src/pages/chat/__tests__/chatFooterCss.test.ts
git commit -m "fix(chat): 助手消息复制常显并收紧 footer 间距"
```

### Task A2: 问答回执卡片（问题＋答案）

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/blocks/stepRows.tsx:21-37`（`RowBlock` 增 `answers` 与 `question`）、`:113-133`（新增导出函数）
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/blocks/ProcessBlocks.tsx:163-182`（`HitlReceipt` 渲染卡片）
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat.css`（新增 `.uw-ask-receipt` 样式）
- Test: `uwork-client/frontend/src/renderer/src/pages/chat/__tests__/askReceipt.test.tsx`（新建）

**Interfaces:**
- Consumes: `AskBlock.questions: AskQuestion[]`（`question/header/context/options/multi_select`）、`AskBlock.answers?: AskAnswer[]`（`question/selected[]/other`）
- Produces: `askReceiptOf(block: RowBlock): AskReceiptItem[]`，`AskReceiptItem = { question: string; answers: string[] }`；`HitlReceipt` 在 `kind === "ask"` 时渲染 `.uw-ask-receipt` 卡片

- [x] **Step 1: 写失败测试**

```tsx
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { HitlReceipt } from "../blocks/ProcessBlocks";
import { askReceiptOf } from "../blocks/stepRows";

const block = {
  type: "ask",
  tool_call_id: "call-1",
  state: "answered",
  questions: [
    { question: "素材来源？", header: "素材来源", options: [], multi_select: false },
    { question: "交付方式？", header: "交付方式", options: [], multi_select: false },
  ],
  answers: [
    { question: "素材来源？", selected: ["本地上传（推荐）"], other: null },
    { question: "交付方式？", selected: [], other: "先给草稿" },
  ],
};

describe("问答回执", () => {
  it("按问题给出答案，缺答标注未作答", () => {
    expect(askReceiptOf(block)).toEqual([
      { question: "素材来源？", answers: ["本地上传（推荐）"] },
      { question: "交付方式？", answers: ["先给草稿"] },
    ]);
  });

  it("展开后渲染单张卡片，含问题与答案", async () => {
    render(<HitlReceipt kind="ask" block={block} />);
    await userEvent.click(screen.getByRole("button"));
    const card = document.querySelector(".uw-ask-receipt");
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("素材来源？");
    expect(card?.textContent).toContain("本地上传（推荐）");
    expect(card?.textContent).toContain("先给草稿");
  });
});
```

- [x] **Step 2: 跑测试确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/chat/__tests__/askReceipt.test.tsx`
Expected: FAIL（`askReceiptOf` 未导出、卡片未渲染）

- [x] **Step 3: 扩 `RowBlock` 并新增 `askReceiptOf`**

`stepRows.tsx` 的 `RowBlock` 增两个可选键（行渲染只读这些键）：

```ts
  questions?: Array<{ header?: unknown; question?: unknown }>;
  answers?: Array<{ question?: unknown; selected?: unknown; other?: unknown }>;
```

文件末尾新增：

```ts
export interface AskReceiptItem {
  question: string;
  answers: string[];
}

/** 回执按问题对齐答案：官方 answers 以题干为键，缺键时按序号兜底。 */
export function askReceiptOf(block: RowBlock): AskReceiptItem[] {
  const questions = Array.isArray(block.questions) ? block.questions : [];
  const answers = Array.isArray(block.answers) ? block.answers : [];
  return questions.map((item, index) => {
    const question = typeof item.question === "string" && item.question !== ""
      ? item.question
      : typeof item.header === "string" && item.header !== "" ? item.header : `问题 ${index + 1}`;
    const answer = answers.find((entry) => entry.question === question) ?? answers[index];
    const selected = Array.isArray(answer?.selected)
      ? answer.selected.filter((label): label is string => typeof label === "string")
      : [];
    const other = typeof answer?.other === "string" && answer.other !== "" ? [answer.other] : [];
    return { question, answers: [...selected, ...other] };
  });
}
```

- [x] **Step 4: `HitlReceipt` 渲染卡片**

`ProcessBlocks.tsx` 中 `HitlReceipt` 改为：ask 分支用 `askReceiptOf` 渲染卡片，permission 分支保持 `StepDetail`：

```tsx
export function HitlReceipt({ kind, block }: { kind: "ask" | "permission"; block: RowBlock }) {
  const [open, setOpen] = useState(false);
  const row = rowOf({ kind, block }, true);
  const receipt = kind === "ask" ? askReceiptOf(block) : [];
  return (
    <div className="uw-step-item" data-kind={kind} data-expanded={open || undefined}>
      <button type="button" className="uw-step-row" aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}>
        <span className={`uw-step-icon is-${row.tone}`}>{row.icon}</span>
        <span className="uw-step-label">{row.label}</span>
        {row.summary !== "" && (
          <>
            <span className="uw-step-sep" aria-hidden="true">·</span>
            <span className="uw-step-summary">{row.summary}</span>
          </>
        )}
      </button>
      {open && kind === "ask" && receipt.length > 0 && (
        <div className="uw-ask-receipt">
          {receipt.map((entry, index) => (
            <div key={index} className="uw-ask-receipt-item">
              <div className="uw-ask-receipt-question">{entry.question}</div>
              <div className="uw-ask-receipt-answer">
                {entry.answers.length > 0 ? entry.answers.join("、") : "未作答"}
              </div>
            </div>
          ))}
        </div>
      )}
      {open && kind !== "ask" && row.detail.length > 0 && (
        <StepDetail texts={row.detail} streaming={false} />
      )}
    </div>
  );
}
```

并在 `chat.css` 增：

```css
.uw-ask-receipt {
  display: flex;
  flex-direction: column;
  gap: var(--uw-space-2);
  margin-top: var(--uw-space-1);
  padding: var(--uw-space-2);
  border: 1px solid var(--uw-border-default);
  border-radius: 6px;
  max-height: 320px;
  overflow-y: auto;
}
.uw-ask-receipt-question { color: var(--uw-text-primary); }
.uw-ask-receipt-answer { color: var(--uw-text-secondary); }
```

- [x] **Step 5: 跑测试确认通过＋既有问答测试不回归**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/chat/__tests__/askReceipt.test.tsx src/renderer/src/pages/chat/__tests__/askuser.test.tsx src/renderer/src/pages/chat/__tests__/processTerminal.test.tsx`
Expected: PASS

- [ ] **Step 6: 汇报后提交**

```bash
git add uwork-client/frontend/src/renderer/src/pages/chat/blocks/stepRows.tsx uwork-client/frontend/src/renderer/src/pages/chat/blocks/ProcessBlocks.tsx uwork-client/frontend/src/renderer/src/pages/chat.css uwork-client/frontend/src/renderer/src/pages/chat/__tests__/askReceipt.test.tsx
git commit -m "feat(chat): 问答回执改为问题与答案卡片"
```

**阶段 A 实施记录（2026-12-17）**

- 验证：定向 vitest 5 文件 81 例通过；`pnpm typecheck` 与 preview tsc 通过；`make client-check` 退出码 0（151 文件 / 1265 例通过）；`make guardrails` 在既有基线 doc-links 红（HEAD 的 `software-design/README.md` 已链接 `observability.md`，该文件在本 worktree 基线 391594e7 树外、主仓暂存新增），terms/doc-boundary/dep-direction/kernel-budget/client-retirement 逐一通过；`make kernel-test-map` 因 uv 新建 venv 联网失败退出 2，改用现有 Python 3.12 直跑脚本通过（GUARDRAIL-22）。
- 偏差：A1 实测 AntD X Bubble footer 槽另有默认 `margin-block-start`，新增助手气泡根类 `uw-chat-assistant-bubble` 并在 `chat.css` 归零，实测正文到 footer 间距 8px；A2 不使用 `answers[index]` 序号兜底，题干精确匹配未命中即缺答案（空数组），`AskReceiptItem.answers` 为答案行数组（多选以「、」分隔、自填另起、真实空答「未作选择」），由 `rowOf` 经 `askReceiptOf` 一次生成供行模型与卡片共用；`chatFooterCss.test.ts` 以 `process.cwd()` 解析 `pages/chat.css`。
- 浏览器：preview 增 `sess-ask` / `sess-ask-long` 种子；实测明暗两态、展开/收起、长卡 318/350px 内滚且滚动条隐藏、无横向溢出、复制写入剪贴板、用户操作仍 hover 显现；控制台零 error/warn；证据在 `tmp/stage-a/`（`ask-light-expanded.png`、`ask-dark-expanded.png`、`ask-long-light.png`、`ask-long-dark.png`、`ask-long-light-scrolled.png`）。
- 汇报后提交步骤未执行（主控终审前禁止提交/push/合入）。

---

## 阶段 B：执行清单与进度胶囊（US-CLI-101）

> **实施状态（2026-12-17，分支 `feat/chat-process-stage-b`，未提交）**：
> - B1/B2/B3 数据链路与定向测试完成；B2 清单读取时序按独立审查收口：snapshot 在 history/status/停驻收尾完成后于同一产品 edit 锁内，用已定位 `agent_id` 调官方公开 `list_sessions` 单 agent 读取当前会话视图，晚于同次 history checkpoint；新增确定性时序/刷新失败/缺会话/合法空数组测试，红 `3 failed / 36 passed` → 绿 `98 passed`（含 sentinel），内核 ruff/mypy 均 0；不改 TS 安全出口/useActiveChat seq。
> - B3 旧等宽折叠胶囊已被用户最新裁定否定并移除（无旧样式双轨），重做为内容宽度悬浮胶囊＋AntD Popover 独立「执行清单」浮层（新形制见计划校准）。定向红 `7 failed / 1 passed` → 绿 `ChecklistCapsule.test.tsx` 8 passed、聊天域全量 27 files/304 passed、`tsc --noEmit` 0；preview 5298 实测 1440/720/560：胶囊 414.69/178/178px < 输入卡 860/202/202px 且居中，浮层 380px，开合前后 Composer 位置高度不变，长清单 max-height 320 内滚，状态图标语义色区分／无等待计数文案／任务标题两行溢出省略，明暗/键盘 Esc/外部点击/阻塞 Tooltip/实时更新/控制台无 error（过程证据在当前会话工作树 `tmp/`，不引用仓外路径）。
> - 计划验收门中的客户端全量 `make client-check` 未运行（仅定向 vitest/tsc）；`make guardrails` 仅 doc-links 因基线缺失 `docs/design/software-design/observability.md`（仅主仓暂存未入本树 HEAD）报红，其余六项与 `make paths-check` 通过；真机人工走查未执行，不以此自动化走查冒充。
> - **整体阶段 B 验收与后台独立复核未关闭**：UI 待主控验收，后台数据链路独立审查其余问题未交本轮，不宣称整体通过。
>
> **计划校准（实施回写）**：
> - 清单安全数据形与展示统计（`ChecklistItem`/`checklistSummaryOf`/`CHECKLIST_TOOL_NAMES`）落在共享文件 `uwork-client/frontend/src/shared/chat-checklist.ts`（main 与 renderer 共享），不新建 `pages/chat/checklist.ts`。
> - 主进程安全投影单一纯函数 `safeChecklistItems` 同时服务 live 事件与 snapshot：归一后的 `CUSTOM:state_updated` 与裸 `CUSTOM` 帧共用，绝不透传原始 `value`；无 `tasks_context` 或 `tasks` 非数组不产出事件（不清空），合法空数组产出 `tasks: []` 清空；非法项丢弃且不做 `String(object)` 强转。
> - 内核快照使用真实既有 `StubOfficial` 夹具（写入 `official.views[0]["session"]["state"]`），无虚构 `_official_with_view`；`editing` 视图保持不落地；不新调云端。
> - 快照安全出口补齐（计划遗漏）：`src/main/chat-snapshot.ts::projectSnapshotForRenderer` 显式投影 `SafeSnapshot.checklist`，否则刷新/切会话恢复胶囊会丢；renderer `SafeSnapshotLike` 按真实声明补齐。
> - 会话级清单只走 `useActiveChat` 既有唯一 `onStream` 订阅与代际门（`stream_id`＋`session_id`），不新增第二个监听；`snapshotApply` 在成功当前非编辑视图落地，切会话/放弃草稿/删除释放/切账号与 monitors 同步清空；草稿迁移按新会话快照保留。Provider/relay 所有权与重连策略未改。
> - 规划工具行过滤在 `UWorkChatProvider.ts::deriveRounds` 工具分支前按四个精确工具名过滤（计划原写 ProcessBlocks/stepRows 太晚，会残留空组与错误计数）；`executed/failed/lastKind` 一并只统计可见步骤，历史与 live 同走 deriveRounds；不改 `TOOL_TITLES` 映射，不改 ProcessBlocks 渲染结构。
> - 组件交互（2026-12-17 按用户最新裁定重做旧等宽折叠样式，旧样式双轨移除）：发送框上方居中、按内容收缩的悬浮胶囊（高度约 32px、水平内衬 12px、图标 14–16px、pill 圆角、同源实底、subtle 描边＋sm 投影；禁止等宽/页面内展开）；头部为真实进度图标（待开始时钟／进行中加载／已完成完成，语义色区分）＋「已完成 n/N」（数字分级）＋单行当前项（省略号，完整原文可达），全完成显示完成图标且无当前项；无清单/合法空清单不显示胶囊，全完成保留完成态胶囊至官方清单清空或切到无清单会话，轮终态不因轮结束隐藏。点击或键盘激活 AntD Popover 独立「执行清单」非模态浮层（`arrow={false}`、placement 优先 `top`、语义 `classNames` 定制、约 380px 且受视口约束；正文 max-height 320px 内滚且滚动条隐藏；不改输入卡/消息位置）；面板标题行「执行清单」＋完成数，任务行 16px 状态图标（不同进度以形状＋语义色区分：已完成 `--uw-status-success-icon`／进行中 `--uw-status-info-icon`／待开始 `--uw-text-tertiary`）＋原始 subject（当前项 `--uw-selected-bg`/主文字强调，已完成弱化，待开始次要；不重复打印状态文案、不加 badge/行框、不显示等待计数等冗余信息），任务标题最多两行溢出省略并保留完整原文（`title`）；有未完成阻塞的未完成项在任务标题悬停/聚焦 Tooltip 按需显示实际阻塞任务 subject，已完成依赖不伪称当前阻塞；触发器可访问名「查看执行清单」，不声明 `aria-haspopup` 或 accordion `aria-expanded`，任务项以可访问名暴露真实状态与原始标题；Esc 关闭并回触发器焦点、外部点击关闭；实时项更新在浮层内同步。
> - 测试实际落点：共享清单函数定向测试位于 `pages/chat/__tests__/checklist.test.ts`；新增 `ChecklistCapsule.test.tsx`、`activeChat.test.tsx` 清单段与 `rounds.test.ts` 过滤段；主进程事件/快照与内核快照测试在原文件追加。

### Task B1: 主进程放行执行清单事件

**Files:**
- Modify: `uwork-client/frontend/src/main/chat-event-projection.ts:303`（替换 `state_updated` 丢弃分支）
- Test: `uwork-client/frontend/src/main/__tests__/chat-event-projection.test.ts`

**Interfaces:**
- Consumes: 官方 `CUSTOM:state_updated`（`value.tasks_context.tasks[]`、`value.permission_context`）
- Produces: renderer 安全事件 `{ type: "CUSTOM:chat_checklist_updated", name: "chat_checklist_updated", tasks: Array<{ id: string; subject: string; state: string; blocks: string[]; blocked_by: string[] }> }`

- [x] **Step 1: 写失败测试**

在 `chat-event-projection.test.ts` 追加：

```ts
it("state_updated 只投影执行清单字段，权限上下文不进 renderer", () => {
  const events = projectRendererEvent({
    type: "CUSTOM:state_updated",
    value: {
      tasks_context: {
        tasks: [
          { id: "t1", subject: "整理附件", state: "in_progress", blocks: [], blocked_by: ["t0"], description: "正文", metadata: { path: "/secret" } },
        ],
      },
      permission_context: { mode: "accept_edits", allow_rules: { Bash: [] } },
    },
  } as StreamEvent, createProjectionState());
  expect(events).toHaveLength(1);
  expect(events[0].type).toBe("CUSTOM:chat_checklist_updated");
  expect((events[0] as { tasks: unknown[] }).tasks).toEqual([
    { id: "t1", subject: "整理附件", state: "in_progress", blocks: [], blocked_by: ["t0"] },
  ]);
});

it("state_updated 缺清单或形状非法时不产出事件", () => {
  expect(projectRendererEvent({ type: "CUSTOM:state_updated", value: { permission_context: {} } } as StreamEvent, createProjectionState())).toEqual([]);
  expect(projectRendererEvent({ type: "CUSTOM:state_updated", value: { tasks_context: { tasks: [{ id: "", subject: "", state: "" }] } } } as StreamEvent, createProjectionState())).toEqual([
    { type: "CUSTOM:chat_checklist_updated", name: "chat_checklist_updated", tasks: [] },
  ]);
});
```

- [x] **Step 2: 跑测试确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/chat-event-projection.test.ts`
Expected: FAIL（`state_updated` 仍返回 `[]`）

- [x] **Step 3: 实现投影**（实施校准：共享 `src/shared/chat-checklist.ts::safeChecklistItems` 并覆盖裸 `CUSTOM` 帧）

把 `chat-event-projection.ts` 的 `if (type === "CUSTOM:state_updated") return [];` 替换为：

```ts
  if (type === "CUSTOM:state_updated") {
    const value = (typeof raw.value === "object" && raw.value !== null ? raw.value : {}) as Record<string, unknown>;
    const context = (typeof value.tasks_context === "object" && value.tasks_context !== null
      ? value.tasks_context : {}) as Record<string, unknown>;
    const tasks = Array.isArray(context.tasks) ? context.tasks : [];
    const safe = tasks.flatMap((item) => {
      if (typeof item !== "object" || item === null) return [];
      const record = item as Record<string, unknown>;
      const id = typeof record.id === "string" ? record.id : "";
      const subject = typeof record.subject === "string" ? record.subject : "";
      const state = typeof record.state === "string" ? record.state : "";
      if (id === "" || subject === "" || state === "") return [];
      return [{
        id, subject, state,
        blocks: Array.isArray(record.blocks) ? record.blocks.filter((v): v is string => typeof v === "string") : [],
        blocked_by: Array.isArray(record.blocked_by) ? record.blocked_by.filter((v): v is string => typeof v === "string") : [],
      }];
    });
    return [customEvent("chat_checklist_updated", { tasks: safe })];
  }
```

- [x] **Step 4: 跑测试确认通过**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/chat-event-projection.test.ts`
Expected: PASS

- [ ] **Step 5: 汇报后提交**（本轮未提交，等待主控终审）

```bash
git add uwork-client/frontend/src/main/chat-event-projection.ts uwork-client/frontend/src/main/__tests__/chat-event-projection.test.ts
git commit -m "feat(chat): 放行官方执行清单事件并只投影清单字段"
```

### Task B2: 内核快照补执行清单

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/session/snapshot.py`（`snapshot()` 返回体新增 `checklist`）
- Test: `uwork-client/backend/tests/session/test_chat_snapshot.py`

**Interfaces:**
- Consumes: 初始 `locate_session` 定位 `agent_id`；history/status/停驻收尾后在同一 edit 锁内调官方公开 `list_sessions(agent_id)`，按 `session.id` 读取当前官方会话视图（`session.state.tasks_context.tasks`）
- Produces: 快照字段 `checklist: list[dict]`，元素形状与 Task B1 的 `tasks` 一致

**实施记录（2026-12-17，独立审查清单读取时序收口）**：
- 被证实的失败交错：快照先 `locate_session` 得到旧 state 清单，再 `await history/status`；官方 history 最新页在 `session_event_checkpoint_lock` 内读取游标与消息，checkpoint 锁内更新 `session_state` 并裁剪旧事件；若等待期间 `TaskUpdate` 后模型失败且异常跳过 `StateChangeMiddleware.on_reply` 最终补发，旧清单会搭配新 `event_cursor`，已裁事件无法 replay。此结论仅指被证实的失败交错，不声称所有正常结束必丢。
- 最小整改：`snapshot.py` 在 history/status/`repair_stale_parked` 完成后、同产品 edit 锁内，用已定位 `agent_id` 调 `OfficialClient.list_sessions(agent_id)`（单 agent 公开面）并按 `session.id` 取当前视图，`_checklist_of(fresh_view)` 作为返回清单；不跨 agent 重定位、不调用私有官方面、不加新端点/缓存/轮询/任务状态机。刷新 `list_sessions` 失败沿 `OfficialClientError`、会话缺失沿 `LookupError` 显式抛出，不回落旧视图或假空清单；不扩到标题/模型/权限档既有回写。
- 红绿：新增 `CheckpointRaceOfficial` 确定性时序测试（初始定位 pending，history await 期间官方 state 更新 completed、游标推进 13 且旧事件已裁）与刷新失败/缺会话/合法空数组测试：红 `3 failed / 36 passed` → 绿 `tests/session/test_chat_snapshot.py`＋`tests/transport/test_sentinel.py` `98 passed`，ruff/mypy 均 0；前端 `chat-snapshot.test.ts`＋`activeChat.test.tsx` `57 passed`（TS 安全出口与 seq 未改）。

- [x] **Step 1: 写失败测试**（实施校准：用既有 `StubOfficial` 夹具写 `official.views[0]["session"]["state"]`，无虚构 `_official_with_view`）

在 `tests/session/test_chat_snapshot.py` 追加（沿用该文件既有夹具构造 `official` 假上游）：

```python
async def test_snapshot_includes_checklist_from_official_state() -> None:
    official = _official_with_view({
        "agent_id": "agent-1",
        "session": {
            "id": "session-1",
            "state": {"tasks_context": {"tasks": [
                {"id": "t1", "subject": "整理附件", "state": "in_progress",
                 "blocks": [], "blocked_by": [], "description": "正文"},
            ]}},
        },
    })
    service = _service(official)
    view = await service.snapshot("session-1")
    assert view["checklist"] == [
        {"id": "t1", "subject": "整理附件", "state": "in_progress", "blocks": [], "blocked_by": []},
    ]


async def test_snapshot_checklist_empty_without_tasks_context() -> None:
    official = _official_with_view({"agent_id": "agent-1", "session": {"id": "session-1", "state": {}}})
    view = await _service(official).snapshot("session-1")
    assert view["checklist"] == []
```

（若该文件现有夹具命名不同，按现有夹具改名，断言不变。）

- [x] **Step 2: 跑测试确认失败**

Run: `cd uwork-client/backend && uv run pytest tests/session/test_chat_snapshot.py -q`
Expected: FAIL（快照无 `checklist` 键）

- [x] **Step 3: 实现**（实施校准：真实夹具 `StubOfficial`，`isinstance` 校验字符串、不做对象强转）

`snapshot.py` 新增模块级纯函数并在 `snapshot()` 返回体加字段：

```python
def _checklist_of(view: dict[str, Any]) -> list[dict[str, Any]]:
    session = view.get("session")
    state = session.get("state") if isinstance(session, dict) else None
    context = state.get("tasks_context") if isinstance(state, dict) else None
    tasks = context.get("tasks") if isinstance(context, dict) else None
    if not isinstance(tasks, list):
        return []
    safe: list[dict[str, Any]] = []
    for item in tasks:
        if not isinstance(item, dict):
            continue
        task_id = str(item.get("id") or "")
        subject = str(item.get("subject") or "")
        state_value = str(item.get("state") or "")
        if not task_id or not subject or not state_value:
            continue
        safe.append({
            "id": task_id,
            "subject": subject,
            "state": state_value,
            "blocks": [str(v) for v in item.get("blocks", []) if isinstance(v, str)],
            "blocked_by": [str(v) for v in item.get("blocked_by", []) if isinstance(v, str)],
        })
    return safe
```

在 `snapshot()` 的返回字典加一行 `"checklist": _checklist_of(view),`。

- [x] **Step 4: 跑测试确认通过**

Run: `cd uwork-client/backend && uv run pytest tests/session/test_chat_snapshot.py -q`
Expected: PASS

- [ ] **Step 5: 汇报后提交**（本轮未提交，等待主控终审）

```bash
git add uwork-client/backend/uwork_kernel/session/snapshot.py uwork-client/backend/tests/session/test_chat_snapshot.py
git commit -m "feat(chat): 会话快照补官方执行清单"
```

### Task B3: 进度胶囊与规划工具行隐藏

**Files（实施校准）:**
- Create: `uwork-client/frontend/src/shared/chat-checklist.ts`（`ChecklistItem`/`checklistSummaryOf`/`CHECKLIST_TOOL_NAMES`/`safeChecklistItems`；原计划 `pages/chat/checklist.ts` 并入共享文件）
- Create: `uwork-client/frontend/src/renderer/src/pages/chat/ChecklistCapsule.tsx`
- Modify: `uwork-client/frontend/src/main/chat-event-projection.ts`（B1 安全投影复用共享函数）
- Modify: `uwork-client/frontend/src/main/chat-snapshot.ts`（`SafeSnapshot.checklist` 安全出口）
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/useActiveChat.ts`（会话级 `checklist` 状态、既有唯一 relay 订阅内消费与清理）
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/UWorkChatProvider.ts`（`deriveRounds` 过滤规划工具与计数）
- Modify: `uwork-client/frontend/src/renderer/src/pages/Chat.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/ChatComposer.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat.css`（追加胶囊样式，不与阶段 A 改动重叠）
- Create: `uwork-client/frontend/src/renderer/src/pages/chat/__tests__/checklist.test.ts`、`ChecklistCapsule.test.tsx`
- Modify: 主进程事件/快照测试、`activeChat.test.tsx`、`rounds.test.ts`、`preview/main.tsx`（种子会话与安全事件演示）

**Interfaces:**
- Consumes: `CUSTOM:chat_checklist_updated`（Task B1）、快照 `checklist`（Task B2）
- Produces: `ChecklistItem = { id: string; subject: string; state: string; blocks: string[]; blocked_by: string[] }`；`checklistSummaryOf(items): { done: number; total: number; current: string | null }`；`CHECKLIST_TOOL_NAMES: ReadonlySet<string>`；`isChecklistToolName(name: string): boolean`；`<ChecklistCapsule items={ChecklistItem[]} />`

- [x] **Step 1: 写失败测试**

```ts
import { describe, expect, it } from "vitest";
import { CHECKLIST_TOOL_NAMES, checklistSummaryOf, isChecklistToolName } from "../checklist";

describe("执行清单", () => {
  it("统计已完成数与当前项", () => {
    expect(checklistSummaryOf([
      { id: "t1", subject: "整理附件", state: "completed", blocks: [], blocked_by: [] },
      { id: "t2", subject: "生成目录", state: "in_progress", blocks: [], blocked_by: [] },
      { id: "t3", subject: "核对引用", state: "pending", blocks: [], blocked_by: ["t2"] },
    ])).toEqual({ done: 1, total: 3, current: "生成目录" });
  });

  it("无清单时不给当前项", () => {
    expect(checklistSummaryOf([])).toEqual({ done: 0, total: 0, current: null });
  });

  it("规划工具名归入隐藏集合", () => {
    expect(isChecklistToolName("TaskCreate")).toBe(true);
    expect(isChecklistToolName("TaskUpdate")).toBe(true);
    expect(isChecklistToolName("Read")).toBe(false);
    expect([...CHECKLIST_TOOL_NAMES].sort()).toEqual(["TaskCreate", "TaskGet", "TaskList", "TaskUpdate"]);
  });
});
```

> 实施校准：断言迁至 `pages/chat/__tests__/checklist.test.ts`，导入路径为共享 `src/shared/chat-checklist.ts`。

- [x] **Step 2: 跑测试确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/chat/__tests__/checklist.test.ts`
Expected: FAIL（模块不存在）

- [x] **Step 3: 新建 `checklist.ts`**（实施校准：落在 `src/shared/chat-checklist.ts`，见「计划校准」）

```ts
export interface ChecklistItem {
  id: string;
  subject: string;
  state: string;
  blocks: string[];
  blocked_by: string[];
}

export const CHECKLIST_TOOL_NAMES: ReadonlySet<string> = new Set([
  "TaskCreate", "TaskList", "TaskGet", "TaskUpdate",
]);

export function isChecklistToolName(name: string): boolean {
  return CHECKLIST_TOOL_NAMES.has(name);
}

export function checklistSummaryOf(items: ChecklistItem[]): { done: number; total: number; current: string | null } {
  const done = items.filter((item) => item.state === "completed").length;
  const current = items.find((item) => item.state === "in_progress")?.subject
    ?? items.find((item) => item.state === "pending")?.subject
    ?? null;
  return { done, total: items.length, current };
}
```

- [x] **Step 4: 跑测试确认通过**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/chat/__tests__/checklist.test.ts`
Expected: PASS

- [x] **Step 5: 新建胶囊组件**（2026-12-17 按用户裁定重做：内容宽度悬浮胶囊＋AntD Popover 独立浮层；旧等宽展开/收起样式已移除）

实施形制：`ChecklistCapsule.tsx` 使用 AntD 6 `Popover`（controlled `open`、`trigger="click"`、`placement="top"`、`arrow={false}`、`destroyOnHidden`、`classNames` 语义 root/container/content）承载独立「执行清单」`role="region"` 可聚焦浮层；触发器原生 `<button aria-label="查看执行清单">` 无 `aria-haspopup`/`aria-expanded`/Chevron，胶囊 `inline-flex` 内容宽度（`max-width: min(420px, 100%)`）居中于与输入区对齐的外层槽；胶囊头与面板行均用 `ChecklistItem.state` 映射 16px 进度图标（待开始时钟／进行中加载／已完成完成，以形状与语义色区分，不重复打印文案、不显示等待计数等冗余信息），仅未完成且有未完成阻塞时在任务标题悬停/聚焦 Tooltip 显示 blocker subject，已完成依赖不伪称当前阻塞；任务标题最多两行溢出省略并保留完整原文（`title`）；Esc 关闭并回触发器焦点、外部点击关闭。原等宽 860 与页面内 `ul` 折叠骨架已作废。

`chat.css` 对应胶囊/浮层段（替换旧 `.uw-checklist-capsule` 等宽规则，不保留 `.is-open` 双轨）：外层槽 `width: min(860px, 100%)` 居中、内部胶囊 `display: inline-flex; max-width: min(420px, 100%); height: 32px; padding: 0 var(--uw-space-3); border: 1px solid var(--uw-border-subtle); border-radius: var(--uw-radius-pill); background: var(--uw-bg-container); box-shadow: var(--uw-shadow-sm)`；Popover 容器约 380px 受视口约束、正文列表 `max-height: 320px; overflow-y: auto; scrollbar-width: none`；行/图标/当前项/已完成/待开始/等待均为语义 token，无静态 inline style。

- [x] **Step 6: 接入会话级状态与输入区**（实施校准：不新增第二个 onStream；在既有唯一 relay 订阅代际门后消费，`snapshotApply` 成功非编辑视图落地，清理路径与 monitors 同步；下方旧骨架仅保留计划历史）

`useActiveChat.ts`：新增状态与两个写入点（不改 Provider 归并路径）：

```ts
const [checklist, setChecklist] = useState<ChecklistItem[]>([]);

// 会话级：relay 信封里拦截执行清单事件（chat:event 同一通道的第二个监听者）
useEffect(() => chatFace().onStream((envelope) => {
  if (envelope.event.type !== "CUSTOM:chat_checklist_updated") return;
  const tasks = Array.isArray(envelope.event.tasks) ? envelope.event.tasks : [];
  setChecklist(tasks as ChecklistItem[]);
}), []);
```

在 `snapshotApply` 成功分支用快照覆盖：`setChecklist(Array.isArray(body.checklist) ? body.checklist as ChecklistItem[] : [])`；在 hook 返回对象加 `checklist`。

`Chat.tsx`：把 `chat.checklist` 传给 `<ChatComposer checklist={chat.checklist} />`；`ChatComposer.tsx` 在 `.uw-composer-shell` 之前渲染 `<ChecklistCapsule items={checklist} />`（`checklist` 为新增可选 prop，缺省空数组）。

- [x] **Step 7: 隐藏四类规划工具行（实施校准：改在 deriveRounds，不在 ProcessBlocks/stepRows）**

`UWorkChatProvider.ts` 的 `deriveRounds` 在 `block.type === "tool"` 分支入组前按 `isChecklistToolName(title)`（精确匹配四名，title 来自 `ToolBlock.title`）跳过；不修改官方消息、结果或执行，被隐藏工具不产生过程组、不计 `executed/failed`、不影响 `lastKind`，历史与 live 同模型共用 `deriveRounds`。不改 `TOOL_TITLES` 映射，不改 ProcessBlocks 渲染结构（与阶段 A 解耦）。

- [x] **Step 8: 跑相关测试与类型检查**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/chat/__tests__/checklist.test.ts src/renderer/src/pages/chat/__tests__/ChecklistCapsule.test.tsx src/renderer/src/pages/chat/__tests__/activeChat.test.tsx src/renderer/src/pages/chat/__tests__/rounds.test.ts src/renderer/src/pages/chat/__tests__/ChatView.test.tsx src/renderer/src/pages/chat/__tests__/processTerminal.test.tsx && pnpm exec tsc --noEmit`
Expected: PASS

视觉验证（2026-12-17 新形制）：`ChecklistCapsule.test.tsx` 定向覆盖无清单、内容宽度非等宽 CSS、主页面不 render 列表、click/Enter/Space 独立 Popover 浮层、外部点击/Esc 关闭并回触发器焦点、状态图标而非重复状态文案/无等待计数文案/状态图标语义色区分、胶囊头进度图标随真实进度切换、实时项更新、阻塞 Tooltip 仅标题可达、已完成依赖不伪称当前阻塞、任务标题两行溢出省略且保留完整原文／全完成（显示边界：无清单隐藏，全完成保留完成态，轮终态不隐藏）；preview 5298 实测 1440 / 720 / 560：胶囊宽度小于输入卡且居中、浮层开合前后 Composer 位置/高度不变、旧等宽与 inline 列表不存在、明暗/状态色/两行截断滚动/键盘/无清单/全完成/实时更新/控制台无 error，截图落 `tmp/stage-b/visual-*`。

- [ ] **Step 9: 汇报后提交**（本轮未提交，等待主控终审）

```bash
git add uwork-client/frontend/src/shared/chat-checklist.ts uwork-client/frontend/src/renderer/src/pages/chat/ChecklistCapsule.tsx uwork-client/frontend/src/renderer/src/pages/chat/useActiveChat.ts uwork-client/frontend/src/renderer/src/pages/Chat.tsx uwork-client/frontend/src/renderer/src/components/ChatComposer.tsx uwork-client/frontend/src/renderer/src/pages/chat.css uwork-client/frontend/src/renderer/src/pages/chat/UWorkChatProvider.ts uwork-client/frontend/src/renderer/src/pages/chat/__tests__/checklist.test.ts uwork-client/frontend/src/renderer/src/pages/chat/__tests__/ChecklistCapsule.test.tsx
git commit -m "feat(chat): 发送框上方进度胶囊并隐藏规划工具行"
```

---

## 阶段 C：子 Agent（US-CLI-100，阶段 0 通过后执行）

### Task C1: 内核注册两种子 Agent 模板

**Files:**
- Create: `uwork-client/backend/uwork_kernel/expert/sub_agent_templates.py`
- Modify: `uwork-client/backend/uwork_kernel/assembly/app.py:275-288`（`create_app` 传 `custom_subagent_templates`）
- Test: `uwork-client/backend/tests/expert/test_sub_agent_templates.py`（新建）

**Interfaces:**
- Consumes: 官方 `SubAgentTemplate`、`PermissionContext`、`PermissionMode`
- Produces: `sub_agent_templates() -> list[SubAgentTemplate]`，含 `Explore`、`GeneralPurpose`、`default`（`GeneralPurpose` 别名）

- [ ] **Step 1: 写失败测试**

```python
from agentscope.permission import PermissionMode

from uwork_kernel.expert.sub_agent_templates import sub_agent_templates


def test_registers_explore_and_general_purpose() -> None:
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
    assert templates["default"].system_prompt_template == templates["GeneralPurpose"].system_prompt_template
    assert templates["default"].permission_context.mode == templates["GeneralPurpose"].permission_context.mode
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd uwork-client/backend && uv run pytest tests/expert/test_sub_agent_templates.py -q`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现模板**

`uwork_kernel/expert/sub_agent_templates.py`：

```python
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
```

- [ ] **Step 4: 接入 `create_app`**

`uwork_kernel/assembly/app.py` 的 `create_app(...)` 调用增一个关键字参数：

```python
        custom_subagent_templates=sub_agent_templates(),
```

并在文件顶部 import：`from uwork_kernel.expert.sub_agent_templates import sub_agent_templates`。

- [ ] **Step 5: 跑测试与官方符号面**

Run: `cd uwork-client/backend && uv run pytest tests/expert/test_sub_agent_templates.py tests/transport/test_sentinel.py -q`
Expected: PASS

- [ ] **Step 6: 汇报后提交**

```bash
git add uwork-client/backend/uwork_kernel/expert/sub_agent_templates.py uwork-client/backend/uwork_kernel/assembly/app.py uwork-client/backend/tests/expert/test_sub_agent_templates.py
git commit -m "feat(kernel): 注册 Explore 与 GeneralPurpose 子 Agent 模板"
```

### Task C2: 主进程放行团队与子 Agent 事件并补工具中文标题

**Files:**
- Modify: `uwork-client/frontend/src/main/chat-event-projection.ts`（`TOOL_TITLES`、`SAFE_CUSTOM_NAMES`、新增三个分支）
- Test: `uwork-client/frontend/src/main/__tests__/chat-event-projection.test.ts`

**Interfaces:**
- Consumes: 官方 `CUSTOM:team_updated`、`CUSTOM:subagent_require_user_confirm`、`CUSTOM:subagent_user_confirm_result`
- Produces: `CUSTOM:chat_team_updated`（无载荷）；`CUSTOM:chat_permission_request` 与 `CUSTOM:chat_awaiting_external` 的子 Agent 变体，附加 `subagent: { session_id, agent_id, agent_name }`；`CUSTOM:chat_subagent_hitl_cleared`（`{worker_session_id, reply_id}`）

- [ ] **Step 1: 写失败测试**

```ts
it("团队变更事件放行为无载荷通知", () => {
  expect(projectRendererEvent({ type: "CUSTOM:team_updated", value: {} } as StreamEvent, createProjectionState()))
    .toEqual([{ type: "CUSTOM:chat_team_updated", name: "chat_team_updated" }]);
});

it("子 Agent 权限请求按既有白名单投影并标注来源", () => {
  const events = projectRendererEvent({
    type: "CUSTOM:subagent_require_user_confirm",
    value: {
      worker_session_id: "s-worker",
      worker_agent_id: "a-worker",
      worker_agent_name: "检索员",
      reply_id: "r-worker",
      event_type: "require_user_confirm",
      event: { reply_id: "r-worker", tool_calls: [{ id: "c1", name: "Write", input: "{\"file_path\":\"a.txt\"}", state: "asking" }] },
    },
  } as StreamEvent, createProjectionState());
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    type: "CUSTOM:chat_permission_request",
    reply_id: "r-worker",
    tool_call_id: "c1",
    title: "写入文件",
    state: "pending",
    subagent: { session_id: "s-worker", agent_id: "a-worker", agent_name: "检索员" },
  });
  expect((events[0] as { summary: string }).summary).toContain("已脱敏");
});

it("子 Agent 问答请求投影为 asks 并标注来源", () => {
  const events = projectRendererEvent({
    type: "CUSTOM:subagent_require_user_confirm",
    value: {
      worker_session_id: "s-worker", worker_agent_id: "a-worker", worker_agent_name: "检索员",
      reply_id: "r-worker", event_type: "require_external_execution",
      event: { reply_id: "r-worker", tool_calls: [{ id: "c2", name: "AskUser", input: JSON.stringify({ questions: [{ question: "范围？", header: "范围", options: [{ label: "全部", description: "" }], multi_select: false }] }) }] },
    },
  } as StreamEvent, createProjectionState());
  expect(events[0]).toMatchObject({
    type: "CUSTOM:chat_awaiting_external",
    reply_id: "r-worker",
    subagent: { session_id: "s-worker", agent_id: "a-worker", agent_name: "检索员" },
  });
});

it("子 Agent 人机回环结果事件清除对应卡片", () => {
  expect(projectRendererEvent({
    type: "CUSTOM:subagent_user_confirm_result",
    value: { worker_session_id: "s-worker", reply_id: "r-worker" },
  } as StreamEvent, createProjectionState())).toEqual([
    { type: "CUSTOM:chat_subagent_hitl_cleared", name: "chat_subagent_hitl_cleared", worker_session_id: "s-worker", reply_id: "r-worker" },
  ]);
});

it("团队工具补中文标题", () => {
  expect(toolTitle("AgentCreate")).toBe("子 Agent");
  expect(toolTitle("TeamSay")).toBe("团队消息");
});
```

（`toolTitle` 已在该测试文件同模块导入；未导入则补 import。）

- [ ] **Step 2: 跑测试确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/chat-event-projection.test.ts`
Expected: FAIL（未知 CUSTOM 被丢弃、标题未映射）

- [ ] **Step 3: 实现**

`TOOL_TITLES` 增五项：

```ts
  AgentCreate: "子 Agent",
  AgentInvite: "邀请成员",
  TeamCreate: "组建团队",
  TeamSay: "团队消息",
  TeamDelete: "解散团队",
```

在 `projectRendererEvent` 的 `CUSTOM:state_updated` 分支之后新增：

```ts
  if (type === "CUSTOM:team_updated") {
    return [customEvent("chat_team_updated", {})];
  }
  if (type === "CUSTOM:subagent_user_confirm_result") {
    const value = (typeof raw.value === "object" && raw.value !== null ? raw.value : {}) as Record<string, unknown>;
    const workerSessionId = typeof value.worker_session_id === "string" ? value.worker_session_id : "";
    const replyId = typeof value.reply_id === "string" ? value.reply_id : "";
    if (workerSessionId === "" || replyId === "") return [];
    return [customEvent("chat_subagent_hitl_cleared", { worker_session_id: workerSessionId, reply_id: replyId })];
  }
  if (type === "CUSTOM:subagent_require_user_confirm") {
    const value = (typeof raw.value === "object" && raw.value !== null ? raw.value : {}) as Record<string, unknown>;
    const subagent = {
      session_id: typeof value.worker_session_id === "string" ? value.worker_session_id : "",
      agent_id: typeof value.worker_agent_id === "string" ? value.worker_agent_id : "",
      agent_name: typeof value.worker_agent_name === "string" ? value.worker_agent_name : "",
    };
    const event = (typeof value.event === "object" && value.event !== null ? value.event : {}) as Record<string, unknown>;
    const replyId = typeof event.reply_id === "string" ? event.reply_id
      : typeof value.reply_id === "string" ? value.reply_id : "";
    const calls = Array.isArray(event.tool_calls) ? event.tool_calls : [];
    if (subagent.session_id === "" || replyId === "") return [];
    if (value.event_type === "require_external_execution") {
      const asks = calls.flatMap((item) => {
        const call = toolCallOf(item);
        if (call === null || call.name !== "AskUser") return [];
        const questions = askQuestionsOf(call.input);
        return questions === null ? [] : [{ tool_call_id: call.id, questions }];
      });
      if (asks.length === 0) return [];
      return [customEvent("chat_awaiting_external", { reply_id: replyId, asks, subagent })];
    }
    const events: StreamEvent[] = [];
    for (const item of calls) {
      const call = toolCallOf(item);
      if (call === null) continue;
      const digest = requestDigestOf(call.input);
      events.push(customEvent("chat_permission_request", {
        reply_id: replyId,
        tool_call_id: call.id,
        permission_request_id: permissionRequestId(replyId, call.id, digest),
        title: toolTitle(call.name),
        summary: maskedToolInputSummary(call.name, call.input),
        risk: toolRisk(call.name),
        scope: toolScope(call.name),
        request_digest: digest,
        state: "pending",
        subagent,
        ...(call.suggestedRules.length > 0 ? { suggested_rules: call.suggestedRules } : {}),
      }));
    }
    return events;
  }
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/chat-event-projection.test.ts`
Expected: PASS

- [ ] **Step 5: 汇报后提交**

```bash
git add uwork-client/frontend/src/main/chat-event-projection.ts uwork-client/frontend/src/main/__tests__/chat-event-projection.test.ts
git commit -m "feat(chat): 放行团队变更与子 Agent 人机回环事件"
```

### Task C3: 内核团队详情端点与侧栏过滤

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/api/chat.py`（新增 `GET /v1/chat/{session_id}/team`）
- Modify: `uwork-client/backend/uwork_kernel/session/sidebar.py:60-80`（过滤非 Leader 会话）
- Test: `uwork-client/backend/tests/session/test_session_sidebar.py`（新建或并入既有侧栏测试）、`uwork-client/backend/tests/dispatch/test_chat_send.py`（端点形状）

**Interfaces:**
- Consumes: `OfficialClient.locate_session(session_id)` 的 `team` 字段（官方 `TeamDetailResponse`：Leader + 成员及其 `session_id`）与 `OfficialClient.status(agent_id, session_id)`
- Produces: `GET /v1/chat/{session_id}/team` → `{"team": null | {"id", "leader": {"agent_id","session_id","name"}, "members": [{"agent_id","session_id","name","status"}]}}`；侧栏不再返回非 Leader 会话

- [ ] **Step 1: 写失败测试**

```python
async def test_team_endpoint_returns_leader_and_members() -> None:
    official = _official_with_view({
        "agent_id": "a-leader",
        "session": {"id": "s-leader"},
        "team": {
            "team": {"id": "team-1"},
            "leader_agent": {"id": "a-leader", "data": {"name": "工作台"}},
            "members": [
                {"agent": {"id": "a-worker", "data": {"name": "检索员"}}, "session_id": "s-worker"},
            ],
        },
    }, status={"s-worker": "running"})
    body = await _router_client(official).get("/v1/chat/s-leader/team")
    assert body.json() == {
        "team": {
            "id": "team-1",
            "leader": {"agent_id": "a-leader", "session_id": "s-leader", "name": "工作台"},
            "members": [{"agent_id": "a-worker", "session_id": "s-worker", "name": "检索员", "status": "running"}],
        },
    }


async def test_team_endpoint_returns_null_without_team() -> None:
    official = _official_with_view({"agent_id": "a-leader", "session": {"id": "s-leader"}})
    body = await _router_client(official).get("/v1/chat/s-leader/team")
    assert body.json() == {"team": None}
```

侧栏过滤测试（`tests/session/test_session_sidebar.py`）：

```python
async def test_sidebar_hides_non_leader_sessions() -> None:
    official = _official_with_sessions([
        {"agent_id": "a-leader", "items": [
            {"session": {"id": "s-leader"}, "team": {"team": {"id": "team-1"}, "leader_agent": {"id": "a-leader"}, "members": []}},
            {"session": {"id": "s-worker"}, "team": {"team": {"id": "team-1"}, "leader_agent": {"id": "a-leader"}, "members": [{"agent": {"id": "a-worker"}, "session_id": "s-worker"}]}},
        ]},
    ])
    result = await _sidebar(official).aggregate()
    ids = [item["session"]["id"] for group in result["lists_by_agent"] for item in group["items"]]
    assert ids == ["s-leader"]
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd uwork-client/backend && uv run pytest tests/session/test_session_sidebar.py -q`
Expected: FAIL（端点不存在、侧栏仍含成员会话）

- [ ] **Step 3: 实现端点**

`api/chat.py` 在 `post_answer` 之后新增（`official` 为该路由工厂已注入的官方客户端；按现有工厂签名取用）：

```python
    @router.get("/v1/chat/{session_id}/team")
    async def get_team(session_id: str) -> dict[str, Any]:
        view = await official.locate_session(session_id)
        if view is None:
            raise _not_found()
        team = view.get("team")
        if not isinstance(team, dict):
            return {"team": None}
        record = team.get("team") if isinstance(team.get("team"), dict) else {}
        leader = team.get("leader_agent") if isinstance(team.get("leader_agent"), dict) else {}
        members = team.get("members") if isinstance(team.get("members"), list) else []
        member_views: list[dict[str, Any]] = []
        for member in members:
            if not isinstance(member, dict):
                continue
            agent = member.get("agent") if isinstance(member.get("agent"), dict) else {}
            member_agent_id = str(agent.get("id") or "")
            member_session_id = str(member.get("session_id") or "")
            if member_agent_id == "" or member_session_id == "":
                continue
            status_body = await official.status(member_agent_id, member_session_id)
            member_views.append({
                "agent_id": member_agent_id,
                "session_id": member_session_id,
                "name": str((agent.get("data") or {}).get("name") or ""),
                "status": str(status_body.get("status") or ""),
            })
        return {
            "team": {
                "id": str(record.get("id") or ""),
                "leader": {
                    "agent_id": str(leader.get("id") or ""),
                    "session_id": session_id,
                    "name": str((leader.get("data") or {}).get("name") or ""),
                },
                "members": member_views,
            },
        }
```

- [ ] **Step 4: 实现侧栏过滤**

`sidebar.py` 的 `aggregate()` 中，构造 `items` 时跳过非 Leader 会话：

```python
                if _is_non_leader(item):
                    continue
```

并新增模块级判定（官方会话视图不带 `agent_id`，只按成员 `session_id` 判定）：

```python
def _is_non_leader(item: dict[str, Any]) -> bool:
    """官方团队机制内非 Leader 会话不进侧栏（§8.18）。"""
    team = item.get("team")
    if not isinstance(team, dict):
        return False
    session = item.get("session") if isinstance(item.get("session"), dict) else item
    session_id = str(session.get("id") or "")
    members = team.get("members") if isinstance(team.get("members"), list) else []
    return any(
        str(member.get("session_id") or "") == session_id
        for member in members
        if isinstance(member, dict)
    )
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd uwork-client/backend && uv run pytest tests/session/test_session_sidebar.py tests/session -q`
Expected: PASS

- [ ] **Step 6: 汇报后提交**

```bash
git add uwork-client/backend/uwork_kernel/api/chat.py uwork-client/backend/uwork_kernel/session/sidebar.py uwork-client/backend/tests/session/test_session_sidebar.py
git commit -m "feat(kernel): 团队详情端点并从侧栏过滤非 Leader 会话"
```

### Task C4: 内核子 Agent 回投端点

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/hitl/confirm.py`（新增 `subagent_resume` / `subagent_answer`）
- Modify: `uwork-client/backend/uwork_kernel/api/chat.py`（新增 `POST /v1/chat/{session_id}/subagent-resume`）
- Test: `uwork-client/backend/tests/hitl/test_chat_hitl.py`

**Interfaces:**
- Consumes: worker 会话的官方 status/history（权威状态）、本地 `PendingReplyStore`、云端准入（`_acquire_running`）
- Produces: `subagent_resume(leader_session_id, leader_agent_id, worker_session_id, worker_agent_id, reply_id, decisions) -> HitlResumeResult`；`subagent_answer(..., results) -> HitlResumeResult`；端点 `POST /v1/chat/{session_id}/subagent-resume`，请求体 `{agent_id, worker_session_id, worker_agent_id, reply_id, decisions[] | results[]}`

- [ ] **Step 1: 写失败测试**

```python
async def test_subagent_resume_validates_worker_snapshot_and_posts_to_leader() -> None:
    official = _official(
        status={"s-worker": "awaiting_permission"},
        history={"s-worker": [_reply_with_asking("r-worker", "c1")]},
    )
    service = _service(official, pending=_pending("r-worker"))
    result = await service.subagent_resume(
        "s-leader", "a-leader", "s-worker", "a-worker", "r-worker",
        [PermissionDecisionInput(tool_call_id="c1", behavior="allow")],
    )
    assert result.status == "dispatched"
    assert official.sent == [("a-leader", "s-leader", "UserConfirmResultEvent")]


async def test_subagent_resume_rejects_unknown_worker_call() -> None:
    official = _official(status={"s-worker": "awaiting_permission"}, history={"s-worker": [_reply_with_asking("r-worker", "c1")]})
    service = _service(official, pending=_pending("r-worker"))
    result = await service.subagent_resume(
        "s-leader", "a-leader", "s-worker", "a-worker", "r-worker",
        [PermissionDecisionInput(tool_call_id="c-other", behavior="allow")],
    )
    assert result.status == "permission_conflict"


async def test_subagent_resume_without_local_round_does_not_send() -> None:
    official = _official(status={"s-worker": "awaiting_permission"}, history={"s-worker": [_reply_with_asking("r-worker", "c1")]})
    service = _service(official, pending=None)
    result = await service.subagent_resume(
        "s-leader", "a-leader", "s-worker", "a-worker", "r-worker",
        [PermissionDecisionInput(tool_call_id="c1", behavior="allow")],
    )
    assert result.status == "permission_conflict"
    assert official.sent == []
```

（按该文件既有假上游夹具命名调整；断言不变。）

- [ ] **Step 2: 跑测试确认失败**

Run: `cd uwork-client/backend && uv run pytest tests/hitl/test_chat_hitl.py -q`
Expected: FAIL（方法不存在）

- [ ] **Step 3: 实现回投方法**

`hitl/confirm.py` 的 `ChatHitlService` 新增两个方法，与 `_resume`/`_answer` 同形制，差别是**读 worker 会话做校验、下发到 Leader 会话**：

```python
    async def subagent_resume(
        self,
        leader_session_id: str,
        leader_agent_id: str,
        worker_session_id: str,
        worker_agent_id: str,
        reply_id: str,
        decisions: list[PermissionDecisionInput],
    ) -> HitlResumeResult:
        """子 Agent 权限确认回投：校验 worker 会话权威状态，下发 Leader 会话由官方路由转发。"""
        async with self._locks.for_session(leader_session_id):
            official_status = await self._official_status(worker_agent_id, worker_session_id)
            messages = await self._history_all(worker_agent_id, worker_session_id)
            reply_message = _assistant_message_of(messages, reply_id)
            asking = _asking_calls_of(reply_message)
            if official_status == "awaiting_permission":
                failure = _validate_asking_snapshot(reply_id, decisions, asking)
                if failure is not None:
                    return failure
            else:
                quick = _classify_non_asking(reply_id, decisions, reply_message)
                if quick is not None:
                    return quick
            store = self._require_store()
            record = store.get(reply_id)
            if record is None or record.run_state in (RunState.TERMINAL, RunState.ADMISSION_REJECTED):
                return _conflict(reply_id, CHAT_PERMISSION_CONFLICT)
            version: int | None = None
            if record.billable:
                kind, version = await self._acquire_running(reply_id)
                if kind == "waiting_admission":
                    store.transition(reply_id, run_state=RunState.WAITING_ADMISSION)
                    return HitlResumeResult(status="waiting_admission", reply_id=reply_id, cloud_state_version=None)
                domain = _admission_domain_result(reply_id, kind)
                if domain is not None:
                    return domain
            event = _confirm_event(reply_id, asking, {item.tool_call_id: item for item in decisions})
            try:
                await self._official.send_chat(leader_agent_id, leader_session_id, event)
            except OfficialClientError as exc:
                return HitlResumeResult(
                    status="permission_conflict", reply_id=reply_id,
                    code=_subagent_reject_code(exc), cloud_state_version=None,
                )
            store.transition(reply_id, run_state=RunState.RESUMED)
            return HitlResumeResult(status="dispatched", reply_id=reply_id, cloud_state_version=version)
```

失败分类**不用** `_classify_after_failure`（它读 Leader 会话快照，子 Agent 场景不适用）：按官方错误码映射两码——404（官方投影中已无该待决项）→ `CHAT_SUBAGENT_TARGET_LOST`，409 或其他 → `CHAT_SUBAGENT_REPLY_REJECTED`；映射函数 `_subagent_reject_code(exc)` 放在 `hitl/rules.py`，两个错误码常量同文件登记。

`subagent_answer` 同形制：校验用 `_ask_user_calls_of` + `_validate_ask_snapshot`，事件用 `_ask_answer_event`，下发到 Leader 会话。两个新错误码常量在 `hitl/rules.py` 登记并加进 `HitlResumeResult.code` 取值（`CHAT_SUBAGENT_REPLY_REJECTED`、`CHAT_SUBAGENT_TARGET_LOST`）；官方返回 404（投影中已无该待决项）映射 `CHAT_SUBAGENT_TARGET_LOST`，409 映射 `CHAT_SUBAGENT_REPLY_REJECTED`。

- [ ] **Step 4: 接入端点**

`api/chat.py` 新增：

```python
    @router.post("/v1/chat/{session_id}/subagent-resume")
    async def post_subagent_resume(session_id: str, request: Request) -> dict[str, Any]:
        command = await _parse(request, SubagentResumeCommand)
        try:
            if command.results is not None:
                result = await hitl.subagent_answer(
                    session_id, command.agent_id, command.worker_session_id,
                    command.worker_agent_id, command.reply_id, command.results,
                )
            else:
                result = await hitl.subagent_resume(
                    session_id, command.agent_id, command.worker_session_id,
                    command.worker_agent_id, command.reply_id, command.decisions,
                )
        except OfficialClientError as exc:
            raise _official_http(exc) from exc
        return result.model_dump()
```

`SubagentResumeCommand` 定义在 `hitl/rules.py`（与 `ResumeCommand`/`AnswerCommand` 同文件）：`agent_id`、`worker_session_id`、`worker_agent_id`、`reply_id` 必填，`decisions` 与 `results` 二选一（`extra="forbid"`）。

- [ ] **Step 5: 跑测试与 lint**

Run: `cd uwork-client/backend && uv run pytest tests/hitl -q && cd ../.. && make kernel-lint`
Expected: PASS

- [ ] **Step 6: 汇报后提交**

```bash
git add uwork-client/backend/uwork_kernel/hitl/confirm.py uwork-client/backend/uwork_kernel/hitl/rules.py uwork-client/backend/uwork_kernel/api/chat.py uwork-client/backend/tests/hitl/test_chat_hitl.py
git commit -m "feat(kernel): 子 Agent 人机回环回投端点"
```

### Task C5: 主进程附属订阅

**Files:**
- Create: `uwork-client/frontend/src/main/chat-attached-subscriptions.ts`
- Modify: `uwork-client/frontend/src/main/chat.ts`（接 `chat_team_updated`、注入依赖、发 `chat:subagent-event`）
- Modify: `uwork-client/frontend/src/preload/index.ts`（暴露 `onSubagentEvent`、`team`、`subagentResume`）
- Test: `uwork-client/frontend/src/main/__tests__/chat-attached-subscriptions.test.ts`（新建）

**Interfaces:**
- Consumes: `kernelFetch`、`parseEventStream`（`./chat-stream`）、`normalizeStreamEvent`（`../shared/chat-events`）、`projectRendererEvent`（`./chat-event-projection`）
- Produces: `createAttachedSubscriptions({ kernelFetch, send })` → `{ sync(team, leaderSessionId), closeAll() }`；`send` 把 `{ session_id, event }` 投到 `chat:subagent-event`

- [ ] **Step 1: 写失败测试**

```ts
import { describe, expect, it, vi } from "vitest";
import { createAttachedSubscriptions } from "../chat-attached-subscriptions";

const streamOf = (frames: string[]): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  });
};

const team = {
  id: "team-1",
  leader: { agent_id: "a-leader", session_id: "s-leader", name: "工作台" },
  members: [{ agent_id: "a-worker", session_id: "s-worker", name: "检索员", status: "running" }],
};

describe("附属订阅", () => {
  it("按成员建立订阅并把事件按会话投出", async () => {
    const sent: Array<{ session_id: string; event: { type: string } }> = [];
    const kernelFetch = vi.fn(async () => new Response(streamOf([
      'data: {"type":"TEXT_BLOCK_DELTA","reply_id":"r1","block_id":"b1","delta":"好"}\n\n',
    ])));
    const attached = createAttachedSubscriptions({ kernelFetch, send: (payload) => sent.push(payload) });
    await attached.sync(team, "s-leader");
    expect(kernelFetch).toHaveBeenCalledWith("/sessions/s-worker/stream?agent_id=a-worker", expect.anything());
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].session_id).toBe("s-worker");
    expect(sent[0].event.type).toBe("TEXT_BLOCK_DELTA");
    attached.closeAll();
  });

  it("全量撤销后上游连接被 abort", async () => {
    const signals: AbortSignal[] = [];
    const kernelFetch = vi.fn(async (_url: string, init?: { signal?: AbortSignal }) => {
      if (init?.signal !== undefined) signals.push(init.signal);
      return new Response(streamOf([]));
    });
    const attached = createAttachedSubscriptions({ kernelFetch, send: () => {} });
    await attached.sync(team, "s-leader");
    attached.closeAll();
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(true);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/chat-attached-subscriptions.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现模块**

```ts
import { parseEventStream } from "./chat-stream";
import { normalizeStreamEvent } from "../shared/chat-events";
import { createProjectionState, projectRendererEvent, type ProjectionState } from "./chat-event-projection";

export interface TeamMember {
  agent_id: string;
  session_id: string;
  name: string;
  status: string;
}

export interface TeamDetail {
  id: string;
  leader: { agent_id: string; session_id: string; name: string };
  members: TeamMember[];
}

interface AttachedEntry {
  controller: AbortController;
  projection: ProjectionState;
}

export function createAttachedSubscriptions(deps: {
  kernelFetch: (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;
  send: (payload: { session_id: string; event: Record<string, unknown> }) => void;
}): { sync: (team: TeamDetail | null, leaderSessionId: string) => Promise<void>; closeAll: () => void } {
  const entries = new Map<string, AttachedEntry>();

  const closeAll = (): void => {
    for (const entry of entries.values()) entry.controller.abort();
    entries.clear();
  };

  const open = async (member: TeamMember): Promise<void> => {
    if (entries.has(member.session_id)) return;
    const controller = new AbortController();
    const projection = createProjectionState();
    entries.set(member.session_id, { controller, projection });
    const response = await deps.kernelFetch(
      `/sessions/${encodeURIComponent(member.session_id)}/stream?agent_id=${encodeURIComponent(member.agent_id)}`,
      { signal: controller.signal },
    );
    if (response.body === null) return;
    // 流长驻：建立后后台消费，sync 只等连接建立，不等流结束。
    void parseEventStream(response.body, {
      onEvent: (frame) => {
        const event = normalizeStreamEvent(frame);
        if (event === null) return;
        for (const safe of projectRendererEvent(event, projection)) {
          deps.send({ session_id: member.session_id, event: safe as Record<string, unknown> });
        }
      },
    });
  };

  const sync = async (team: TeamDetail | null, leaderSessionId: string): Promise<void> => {
    if (team === null) {
      closeAll();
      return;
    }
    const wanted = new Set(team.members.map((member) => member.session_id));
    for (const [sessionId, entry] of entries) {
      if (!wanted.has(sessionId)) {
        entry.controller.abort();
        entries.delete(sessionId);
      }
    }
    await Promise.all(team.members
      .filter((member) => member.session_id !== leaderSessionId)
      .map((member) => open(member).catch(() => {
        entries.delete(member.session_id);
      })));
  };

  return { sync, closeAll };
}
```

- [ ] **Step 4: 接入 chat.ts 与 preload**

`chat.ts`：在 `registerChatIpc` 内用既有 `kernelFetch` 构造实例；焦点会话的 `chat_team_updated` 事件到达时读团队详情并 `sync`；登出、窗口销毁、焦点切换时 `closeAll()`；附属事件经 `win.webContents.send("chat:subagent-event", payload)` 投出。

`preload/index.ts` 的 `chat` 桥新增三个成员：

```ts
    team: (sessionId: string) => ipcRenderer.invoke("chat:team", sessionId),
    subagentResume: (input: unknown) => ipcRenderer.invoke("chat:subagentResume", input),
    onSubagentEvent: (listener: (payload: { session_id: string; event: Record<string, unknown> }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: { session_id: string; event: Record<string, unknown> }) => listener(payload);
      ipcRenderer.on("chat:subagent-event", handler);
      return () => ipcRenderer.removeListener("chat:subagent-event", handler);
    },
```

`chat.ts` 新增两个 `ipcMain.handle`：`chat:team`（内核 `GET /v1/chat/{session_id}/team`）与 `chat:subagentResume`（内核 `POST /v1/chat/{session_id}/subagent-resume`）。

- [ ] **Step 5: 跑测试与类型检查**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/chat-attached-subscriptions.test.ts src/main/__tests__/chat-transport.test.ts && pnpm exec tsc --noEmit`
Expected: PASS

- [ ] **Step 6: 汇报后提交**

```bash
git add uwork-client/frontend/src/main/chat-attached-subscriptions.ts uwork-client/frontend/src/main/chat.ts uwork-client/frontend/src/preload/index.ts uwork-client/frontend/src/main/__tests__/chat-attached-subscriptions.test.ts
git commit -m "feat(chat): 主进程附属订阅读取子 Agent 会话事件流"
```

### Task C6: 右栏「子 Agent」标签、过程区行与来源标注

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/components/attachmentPanelStore.tsx`（`subAgentOpen`、`activeKey` 支持 `"subagents"`、`openSubAgentTab`）
- Modify: `uwork-client/frontend/src/renderer/src/components/WorkspacePanel.tsx`（顶层 tab 与面板挂载）
- Create: `uwork-client/frontend/src/renderer/src/components/SubAgentPanel.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/blocks/stepRows.tsx`（子 Agent 行摘要）
- Modify: `uwork-client/frontend/src/renderer/src/pages/chat/UWorkChatProvider.ts`（`source_subagent` 字段与三个新事件归并）
- Modify: `uwork-client/frontend/src/renderer/src/pages/Chat.tsx`（带来源的卡走 `subagentResume`）
- Test: `uwork-client/frontend/src/renderer/src/pages/chat/__tests__/subAgent.test.tsx`（新建）

**Interfaces:**
- Consumes: `chat.team`（成员 `agent_id/session_id/name/status`，Task C3）、`chat.onSubagentEvent`（Task C5）、`chat.subagentResume`（Task C5）；`CUSTOM:chat_permission_request` / `CUSTOM:chat_awaiting_external` 的 `subagent` 字段（Task C2）
- Produces: `SubAgentPanel`（成员列表＋按会话分桶的过程流）；`PermissionBlock.source_subagent` / `AskBlock.source_subagent`；子 Agent 行摘要「名称 · 角色 · 状态」
- 成员 `role` 取创建该成员的 `AgentCreate` 行的 `subagent_type`（缺省按 `GeneralPurpose`）；`status` 取 `chat.team` 返回的官方会话状态

- [ ] **Step 1: 写失败测试**

```tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SubAgentPanel } from "../../components/SubAgentPanel";
import { rowOf } from "../blocks/stepRows";

describe("子 Agent 面板与过程区行", () => {
  it("面板列出成员与状态", () => {
    render(<SubAgentPanel members={[{
      agent_id: "a-worker", session_id: "s-worker", name: "检索员", role: "Explore", status: "运行中",
      events: [{ type: "TEXT_BLOCK_DELTA", delta: "已检索 3 份" }],
    }]} />);
    expect(screen.getByText("检索员")).toBeInTheDocument();
    expect(screen.getByText("Explore")).toBeInTheDocument();
    expect(screen.getByText("已检索 3 份")).toBeInTheDocument();
  });

  it("AgentCreate 行用中文标题与成员摘要，不裸露任务原文", () => {
    const row = rowOf({ kind: "tool", block: {
      type: "tool", state: "success", title: "子 Agent",
      summary: "子 Agent · 检索员 · Explore",
      result_text: "你要完成一个真实用户的日报请求……",
    } }, true);
    expect(row.label).toBe("子 Agent");
    expect(row.summary).toBe("检索员 · Explore");
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/chat/__tests__/subAgent.test.tsx`
Expected: FAIL（组件与摘要口径不存在）

- [ ] **Step 3: 过程区行摘要**

`stepRows.tsx` 工具分支：摘要去掉「标题 · 」前缀后，若标题为「子 Agent」则只保留「名称 · 角色 · 状态」部分（主进程摘要已按 `INPUT_BODY_HINTS` 取 `prompt`，需在 Task C2 的 `summarizeToolInput` 之前补一条：名称与角色优先）。具体做法：`summarizeToolInput` 对 `AgentCreate` 改为优先取 `name` 与 `subagent_type`：

```ts
  if (name === "AgentCreate") {
    const memberName = typeof record.name === "string" ? record.name : "";
    const role = typeof record.subagent_type === "string" ? record.subagent_type : "";
    if (memberName !== "") return `${title} · ${memberName}${role !== "" ? ` · ${role}` : ""}`;
  }
```

（该改动落在 `chat-event-projection.ts`，随本任务一并提交。）

- [ ] **Step 4: 面板与标签**

`SubAgentPanel.tsx`：

```tsx
export interface SubAgentMemberView {
  agent_id: string;
  session_id: string;
  name: string;
  role: string;
  status: string;
  events: Array<{ type: string; delta?: string }>;
}

export function SubAgentPanel({ members }: { members: SubAgentMemberView[] }) {
  if (members.length === 0) return <div className="uw-subagent-empty">当前会话没有子 Agent</div>;
  return (
    <div className="uw-subagent-panel">
      {members.map((member) => (
        <section key={member.session_id} className="uw-subagent-card">
          <header className="uw-subagent-head">
            <span className="uw-subagent-name">{member.name}</span>
            <span className="uw-subagent-role">{member.role}</span>
            <span className="uw-subagent-status">{member.status}</span>
          </header>
          <div className="uw-subagent-stream">
            {member.events.map((event, index) => (
              <p key={index} className="uw-subagent-line">{event.delta ?? event.type}</p>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
```

`attachmentPanelStore.tsx`：新增 `subAgentOpen: boolean`（缺省 `false`）、`openSubAgentTab: () => void`，`activateTab`/`closeTab` 接受 `"subagents"`；`WorkspacePanel.tsx` 在顶层 tab 栏渲染「子 Agent」tab（有团队时），面板体渲染 `<SubAgentPanel />`；tab 不进「+」菜单。

- [ ] **Step 5: 卡片来源标注与回投路由**

`UWorkChatProvider.ts`：`PermissionBlock`/`AskBlock` 增可选 `source_subagent?: { session_id: string; agent_id: string; agent_name: string }`；`CUSTOM:chat_permission_request` 与 `CUSTOM:chat_awaiting_external` 分支在 `event.subagent` 形状合法时写入该字段；新增 `CUSTOM:chat_subagent_hitl_cleared` 分支，按 `worker_session_id + reply_id` 移除对应待决块。

`Chat.tsx`：`resume`/`answer` 调用前判断块是否带 `source_subagent`，带则改调 `chat.subagentResume({ agent_id, worker_session_id, worker_agent_id, reply_id, decisions | results })`；卡片标题旁显示来源子 Agent 名称。

- [ ] **Step 6: 跑测试与类型检查**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/chat/__tests__/subAgent.test.tsx src/renderer/src/pages/chat/__tests__/permission.test.tsx src/renderer/src/pages/chat/__tests__/askuser.test.tsx && pnpm exec tsc --noEmit`
Expected: PASS

- [ ] **Step 7: 汇报后提交**

```bash
git add uwork-client/frontend/src/renderer/src/components/SubAgentPanel.tsx uwork-client/frontend/src/renderer/src/components/attachmentPanelStore.tsx uwork-client/frontend/src/renderer/src/components/WorkspacePanel.tsx uwork-client/frontend/src/renderer/src/pages/chat/blocks/stepRows.tsx uwork-client/frontend/src/renderer/src/pages/chat/UWorkChatProvider.ts uwork-client/frontend/src/renderer/src/pages/Chat.tsx uwork-client/frontend/src/main/chat-event-projection.ts uwork-client/frontend/src/renderer/src/pages/chat/__tests__/subAgent.test.tsx
git commit -m "feat(chat): 右栏子 Agent 标签与来源标注回投"
```

---

## 验收门

| 阶段 | 门 | 命令 |
|---|---|---|
| 0 | 取证结论已写、失败环节已定位（已完成） | — |
| B0 | 内核定向＋内核两门＋护栏 | `make kernel-test && make kernel-lint && make guardrails` |
| B0 复跑 | Task F3 取证通过（成员轮有模型调用与 TeamSay、无预检风暴） | — |
| A | 定向测试＋类型检查 | `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/chat/__tests__/chatFooterCss.test.ts src/renderer/src/pages/chat/__tests__/askReceipt.test.tsx && pnpm exec tsc --noEmit` |
| B | 定向测试＋客户端全量 | `make client-check` |
| C | 内核定向＋内核两门＋客户端全量＋护栏 | `make kernel-test && make kernel-lint && make client-check && make guardrails` |

真机走查（人工）：子 Agent 创建行与右栏标签、成员过程流、成员权限卡原位确认与回投、执行清单胶囊、助手复制常显、问答回执卡片。

## 风险与未决

- 阶段 0 未通过时阶段 C 全部任务暂停；修复范围另立计划。
- 附属订阅与焦点订阅的边界由 §11.17.12 约束，实现不得触碰 `activeGlobal`、attach 缓冲与重连语义。
- 子 Agent 回投的权威状态在 worker 会话；Leader 会话只作投递入口，官方路由负责转发。
- 内核 `locate_session` 为跨 agent 全量列举，成本随会话数增长；本计划不新增调用路径（团队详情与清单复用既有快照读取）。
- **B-1 容量占用与封账竞态（已修复并端到端复验，2026-12-15；终审补漏洞 2026-12-17）**：恢复扫描与本进程在途轮竞争准入，造成云端已建批次而本地已拒绝；outbox 又把同会话后轮占锁当作前轮未结束。修复为在途轮由执行者登记、恢复不得接管；容量等待检查本地终态；后轮已开始时前轮可封账。第六轮复验两个成员与 Leader 完整收尾，5 个云端批次均 closed/terminal、running 占用与 outbox pending 均为 0；短暂容量等待后同轮继续，无失败回流。终审补：删除容量等待直接 close；accepted 回执（含恢复补预检）遇本地已收口或条件写因新收口失败统一经 coordinator 标 batch yes 并入 outbox 由 worker 退避投递/ack；睡眠期间本地终态不再预检；恢复所有异步读取后按在途+local_version 复核、条件写 CAS。本次补丁实跑：pytest tests/turn tests/space 231 passed（recovery 65 passed）、make kernel-lint 退出 0、护栏分项退出 0（make guardrails 仅既有基线 doc-links 断链退出 2）、auth 定向 27 passed、client-check 149 files/1256 tests。
- **B-2 内核令牌过期（已修复并运行时复验，2026-12-15；终审补漏洞 2026-12-17）**：主进程原先只按需触发续期，内核自行执行时令牌无人更新。修复为主进程到期前 60 秒复用单飞刷新并推送内核，退出与切账号回收定时器。16:55:10 初始推送、17:09:07 主动推送均 HTTP 200；17:05 起观察窗口内 401 为 0。终审补：主动任务异常显式告警退避重试不 unhandled；推送后复核 generation/账号才重排定时器；落盘抛错按 memory_only 保留真新 refresh_token 于内存，不重放旧令牌。同批 auth 所有权/单飞/持久提交收口（2026-12-17 终审补）：单一账号＋epoch 所有权贯穿续期单飞/推送/定时器，单飞覆盖读源→旋转→落盘→推送；持久 save/clear 有序提交边界＋唯一临时文件，失效写不重建凭据/不覆盖新登录，stale 401 不 clearSession 误删；登录/续期/恢复重试共用当前内存 refresh 来源（冷启动无内存才读密文盘）。退出单飞/清理收口（2026-12-17 终审补）：logout 捕获自身生命周期身份，旧 logout 在 owner 为空/restore 读盘/clear 挂起/remote 等待期间不作用于新登录 B（不清盘/内存、不重启、不返回 logged_out:true），同会话重复退出共享、新会话退出独立且旧 finally 不清新 flight。实跑：auth 定向 vitest 44 passed、logout/identity 相关 18 passed、pnpm typecheck 退出 0、client-check 149 files/1264 tests 退出 0（上一轮）、make kernel-lint 退出 0。

## 自审记录

- 需求覆盖：US-CLI-100 七条验收标准对应 C1–C6，另两条（执行根继承、容量等待）对应 F1a/F1b/F2；US-CLI-101 六条对应 B1–B3；W7b/W3 界面细化对应 A1–A2；§8.18 与 §11.17.12 的契约逐条落到任务。
- 占位符扫描：无 TBD/TODO；阶段 0 经第六次端到端复验最终通过，阶段 C 满足准入。
- 类型一致性：`ChecklistItem` 在 B1 投影、B2 快照、B3 组件三处同形；`TeamDetail`/`TeamMember` 在 C3 端点、C5 订阅、C6 面板三处同名同形；B0 的 `resolve_execution_root(workspace_id) -> Path | None` 在 F1a 定义、F1b 与 F2 不改其签名。
- 编号：新增故事 US-CLI-100/101，未与既有 US-CLI-90~99 冲突；新增 ADR-025、OFFICIAL-35。
