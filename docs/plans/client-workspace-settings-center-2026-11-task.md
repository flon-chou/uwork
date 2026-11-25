# 新会话实施任务指令：客户端工作空间与设置中心修订

> 用途：复制下方“任务指令”正文到新会话。新会话**不要使用子代理**，在主会话内按计划逐项实施。

## 任务指令（复制正文）

你在 `/Users/flonchou/Code/GitCode/uwork` 仓库实施已批准的「客户端工作空间与设置中心修订」。今天是 2026-11-25。

### 1. 先读这些文件

1. `AGENTS.md`：仓库纪律、命令、文档与提交规则。
2. `docs/plans/client-workspace-settings-center-2026-11.md`：**实施真源**，按 T0→T13 顺序执行，不要跳任务或反向消费接口。
3. `docs/design/client-ui.md` v1.7：视觉与交互真源。
4. `docs/design/client.md`：重点读 US-CLI-11/12/16/21/22/29/70/72/86。
5. `docs/design/software-design.md`：重点读 §2.7.2、§8.2、§8.6、§8.13、§9.2、§9.7、§11.15。
6. `docs/design/architecture.md` §9 与 ADR-004：内核预算 9,650、单文件 400。

### 2. 当前工作区状态与安全边界

- 当前分支 `main`；有 4 份未提交文档改动：
  - `docs/design/client-ui.md`
  - `docs/design/client.md`
  - `docs/design/software-design.md`
  - `docs/plans/client-workspace-settings-center-2026-11.md`（未跟踪）
- 先跑 `git status --short` 并记录；**不得丢弃、覆盖或清理这些改动**。
- 开始改代码前，询问用户是否允许在 `main` 当前工作区原位实施。
  - 若允许：原位实施，保护上述文档改动。
  - 若要求 worktree：创建隔离 worktree 后，必须用 `git diff` 把这 3 份已修改文档应用到 worktree，并复制未跟踪的计划文件；不得让 worktree 从旧 HEAD 开始而丢掉设计真源。
- **不要使用子代理**；不要并行派发实施或审查。W/S 两条泳道也按顺序串行执行。
- **不要 commit、push、merge**，除非用户在实施过程中明确授权。未授权时只保留工作区改动。
- 不触碰 `connector_directory.py`：它未接线的问题已核实并单列，本次只记录，不接线、不删除。

### 3. 执行方式

- 使用 `superpowers:executing-plans` 与 `superpowers:test-driven-development`。
- 为 T0～T13 建任务清单；每个任务按“失败测试→确认失败→最小实现→测试通过→自检”执行。
- 严格按计划依赖：
  - T1→T2/T3→T4 是阶段 A。
  - T5→T6→T7 是契约层。
  - T8→T9→T10 是输入卡工作空间泳道。
  - T11→T12 是设置中心泳道。
  - T13 收尾。
- 每完成一个任务，更新计划对应复选框与任务状态，记录实际命令、输出、偏差和裁定。
- 计划与 spec 冲突时，以 spec 为准；能做小裁定就记录后继续。遇到以下情况必须停下问用户：破坏性操作、敏感安全动作、超出 worktree 的外部副作用、所有路径都只能靠猜。
- gate 红先归因本次/既有问题；禁止 `--no-verify` 或绕过测试。

### 4. 关键实施约束

- 内核产品层总量 ≤9,650、单文件 ≤400；T1 先把预算上限同步到 architecture.md 与 GUARDRAIL-16。超出即停并上报，不删有效代码凑数。
- 渲染层禁导入 electron；目录选择只经 `workspace:pickFolder` 白名单 IPC。
- 组件层零色值字面量；工作空间颜色存编号，色值只在 `theme/tokens.css`。
- 界面术语沿用「工作空间」；文档与代码注释中文。
- 模型/工作空间/文件夹查询的加载中、失败、真实空态必须分开；失败不能伪装成“暂无”。
- 输入卡只保留一个发送或停止按钮；工作空间弹层的行内菜单不要嵌套 portal Dropdown，避免 Popover 误关闭。
- 新建工作空间必须“建空间＋绑首文件夹”同事务；文件夹校验失败不落空间行。
- `platform.db` 是既有用户数据：DDL 改动不会自动应用到已有库。真实验收前必须由用户确认备份并重建对应账号库；未确认不删库、不偷偷改库，并暂停依赖新列的真实验收。

### 5. 每阶段必跑验证

- T1/T5：`make kernel-test`、`make kernel-lint`、`make guardrails`。
- T2/T3/T6～T12：对应 vitest 文件＋`make client-check`。
- T4/T13：`make check`＋`node scripts/client-retirement-check.mjs`。
- T13：`pnpm smoke:kernel`；真实 Electron 走查计划七步；亮暗截图入 `docs/reports/assets/client-workspace-settings-center-2026-11/`。
- 未执行的验收不得写成通过；截图需视觉核对后再下结论。

### 6. 完成标准

- 八项反馈全部闭环，US-CLI-11/12/16/21/22/29/70/72/86 有测试与验收落点。
- `/workspace`、`workspace:rename`、手输路径绑定、账户菜单外观入口、旧输入卡圆角变量与双发送控件全部退役。
- 设置中心为三组六页，外观入口唯一，记忆与工作空间维护页可操作。
- 工作空间弹层支持搜索、不指定、失效置灰、重命名、管理；新建支持系统目录、名称、图标、颜色与内联确认。
- `make check`、零双轨门、内核预算门全绿；真实应用七步有证据。
- 收尾写 `docs/reports/verify-client-workspace-settings-center-2026-11.md` 并更新 `docs/README.md` 索引；最终向用户报告改动文件、验证输出、截图、遗留阻断与所有裁定。
