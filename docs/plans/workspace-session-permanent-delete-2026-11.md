# 工作空间与任务永久删除 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: 使用 superpowers:executing-plans 在主会话逐任务执行；不使用子代理。本计划**未获用户批准前不得开工**。步骤使用 checkbox（`- [ ]`）跟踪；提交必须另获授权。

**Goal:** 在“归档（可恢复）”之外，提供工作空间与任务的**永久删除**（不可恢复）：只清平台数据（会话记录、空间配置与关联、空间记忆），永不删除用户磁盘文件；删除后释放被执行根占用的文件夹。

**Architecture:** 会话记录与消息经官方能力删除（AgentScope 2.0.12 `DELETE /sessions/{session_id}?agent_id=` → `SessionService.delete_session`），产品层只做前置校验、关联清理与级联。工作空间级删除在内核按“逐会话官方删除 → 清文件夹绑定与关联行 → 删空间行 → 清空间记忆目录”执行。界面沿用危险项与危险确认弹窗，工作空间删除加输名确认。回收站（30 天软删）口径作废。

**Tech Stack:** Python 3.12 · FastAPI · SQLite（platform.db）· AgentScope 2.0.12（钉版）· Electron · React · Ant Design 6 · Vitest · pytest。

**Spec:** [client.md](../design/client.md) US-CLI-15/16/19/54、[software-design.md](../design/software-design.md) §8.3/§8.6/§8.13、[client-ui.md](../design/client-ui.md)、2026-11-29 用户裁定（“除了归档，还要支持删除工作空间和任务，这个删除是永久删除”）。

## Global Constraints

- 官方能力优先：会话与消息的删除只走官方 `delete_session`，不自研删除官方存储。
- 永不删除用户磁盘文件：执行根（用户绑定的文件夹）只作为工具工作目录，删除操作不得触碰。
- 账本只追加：计费流水与结算批次不随会话删除；有未结清记录的会话不可删除。
- 在途会话不可删除（运行中、等待工具确认）。
- 删除幂等：重复删除返回 204。
- 库结构不改：`business_space_session` 等表不加列（本地库只有整库结构校验、没有增量迁移机制）。
- 内核新逻辑落新模块（`spaces.py` 已到单文件 400 行上限，GUARDRAIL-16）。
- 不新增 CSS 文件、不写色值字面量、不用 `!important`；文案中文。

---

## 0. 现状与官方能力核实（2026-11-29 只读调研）

| 事实 | 证据 |
|---|---|
| 同一文件夹可绑定多个工作空间 | `business_space_folder` 唯一索引 `uq_space_folder (space_id, device_id, real_path)`；`spaces_folders.py` 判重仅限同空间同设备 |
| 内核无任何路径删除会话关联行 | 全内核仅两处 `DELETE FROM`（文件夹、自定义模型） |
| 关联行随空间行级联删除，文件夹绑定行不级联 | `business_space_session.space_id … ON DELETE CASCADE`；`business_space_folder.space_id` 无级联（`PRAGMA foreign_keys=ON`） |
| 被执行根引用的目录不可解绑 | `spaces_folders.py` 解绑前查 `business_space_session.execution_root` |
| 现有“删除空间”是未完成的 30 天软删 | `spaces_crud.delete_space` 写 `deleted_at`/`purge_after`，无路由暴露，全内核无到期清理任务 |
| 官方会话删除可用 | `agentscope/app/_router/_session.py` `DELETE /{session_id}`；`SessionService.delete_session`：取消在途轮 → 删会话记录与消息 → 清总线状态 → 尽力清该会话的官方工作区状态；不存在或非本人返回 404 |
| 官方删除不碰用户文件夹 | 官方工作区基于 `LocalWorkspaceManager(basedir=account_dir)`，在内核账号目录下 |
| 官方接口必须带 `agent_id` | `StorageBase.get_session/list_sessions(user_id, agent_id, …)`；本地关联行未存 `agent_id` |
| 计费表引用会话但无外键 | `business_pending_reply(session_id, space_id, status)`、`business_settle_outbox(reply_id, status)` |
| 空间记忆可定位 | `MemoryRegistry.memory_root(space_id)`；实例按空间引用计数（`acquire/release/refcount`） |
| 组织空间在内核无同步实现 | 内核仅测试里种过组织空间缓存行；`business_space_member` 为 P2 模型位 |
| 既有口径与本需求冲突 | US-CLI-19（P1，30 天回收站、默认空间不可删）、US-CLI-54（P1，被删会话的默认空间转归档） |
| 前端已有危险确认弹窗 | `ui/DangerButton.tsx`；无“输名确认”先例 |

## 1. 待裁定清单（每项附推荐）

| 编号 | 待裁定 | 推荐 | 不采纳时的差别 |
|---|---|---|---|
| D1 | US-CLI-19 的 30 天回收站是否作废 | **作废**：只保留“归档（可恢复）”与“删除（不可恢复）” | 保留回收站则需补做到期清理任务与恢复入口，工作量约翻倍 |
| D2 | 删除工作空间时其下任务如何处理 | **级联永久删除**，确认文案写明任务数 | 要求先删空任务，否则有任务的空间永远删不掉（迁移已下线） |
| D3 | 删除任务时它的“按会话默认空间”如何处理 | **随任务一并永久删除**（已“转为普通空间”的除外） | 维持原口径转归档，则每删一个任务留下一个空的已归档默认空间 |
| D4 | 组织归属的空间 | **不提供删除，只可归档**；其下任务可删 | 允许删除则只清本机缓存行，云端空间仍在，语义含糊 |
| D5 | 在途会话 | **拒绝删除**（409），菜单项置灰并说明 | 依赖官方删除自动取消在途轮，但计费收尾不可控 |
| D6 | 有未结清计费的会话 | **拒绝删除**（409），提示稍后再试 | 强行删除会留下无法归属的待结算记录 |
| D7 | 入口 | 侧栏任务行、工作空间行「···」菜单加“删除”（红色，排在“归档”后）；设置“归档”页对已归档项加“永久删除” | 只做侧栏入口，已归档项无法彻底删除 |
| D8 | 确认方式 | 任务：危险确认弹窗；工作空间：**输名确认**（沿用 US-CLI-19 界面规范） | 工作空间也用普通确认，误删风险更高 |
| D9 | 优先级 | US-CLI-19、US-CLI-54 由 P1 提前到 **P0 当前交付** | 文档规定“不擅自升降”，需你明确同意 |
| D10 | 是否写端侧审计事件 | **写** `session.deleted` / `space.deleted`（元数据级：标识、数量，无正文） | 不写则永久删除无任何本地留痕 |
| D11 | 落在哪条分支 | 先提交当前补充计划成果，再在**本分支**作为独立提交实现 | 新开 worktree 则要等前序成果先合并 |

## 2. 文件结构

### 新增

- `uwork-client/backend/uwork_kernel/spaces_delete.py`：任务与工作空间的永久删除端点与级联逻辑
- `uwork-client/backend/tests/test_spaces_delete.py`
- `uwork-client/frontend/src/renderer/src/components/ui/ConfirmNameModal.tsx`：输名确认弹窗（D8）
- `uwork-client/frontend/src/renderer/src/components/ui/__tests__/ConfirmNameModal.test.tsx`

### 修改

- 内核：`spaces_crud.py`（移除软删实现、登记新错误码）、`spaces.py`（导出）、`spaces_folders.py`（解绑提示）、`app.py`（装配）、`schema` 不动
- 主进程 / preload：`src/main/workspace.ts`、`src/preload/index.ts`
- 渲染层：`api.ts`、`copy/errors.ts`、`SessionTree.tsx`、`pages/settings/ArchivePage.tsx`、`pages/Chat.tsx`（删除当前会话后回到草稿）
- 测试：`SessionList.test.tsx`、`ArchivePage.test.tsx`、`App.test.tsx`、`preview/main.tsx`
- 审计：`scripts/dom-audit.js`
- 文档：`client.md`、`software-design.md`、`client-ui.md`、`glossary.md`、`README.md`

---

### Task T0: 冻结口径与回写需求判据

**Files:** `docs/design/client.md`、`software-design.md`、`glossary.md`、`README.md`

- [ ] **Step 1:** 按裁定结果改写 US-CLI-19（回收站作废、永久删除、级联、输名确认）、US-CLI-54（增加“删除”菜单项与默认空间级联）、US-CLI-15（解绑提示指向删除任务）、优先级（D9）。
- [ ] **Step 2:** software-design §8.6 删除段、§8.13 端点表两行、错误码段两个新码、审计事件登记；glossary 登记“永久删除”；README 需求索引同步。
- [ ] **Step 3:** `make guardrails` 退出码 0。

### Task T1: 内核——删除任务

**Interfaces:**
- Produces: `DELETE /v1/sessions/{session_id}?agent_id=`（204）
  - 无 `agent_id` 时由内核经官方 `list_agents` → `list_sessions` 反查归属
  - 前置：在途 409 `SPACE_DELETE_BLOCKED{reason: running|awaiting_confirmation}`；未结清 409 `SPACE_DELETE_BLOCKED{reason: settling}`；记忆仍被占用 409 `{reason: memory_in_use}`
  - 流程：官方 `delete_session`（返回 False 视为已删）→ 同事务删关联行 → 若所属空间是该会话的默认空间且无其它会话：删其文件夹绑定行与空间行 → 提交后清空间记忆目录
  - 幂等：关联行与官方会话都不存在时仍返回 204

- [ ] **Step 1: 写失败测试**（空闲任务删除、官方会话与消息消失、关联行消失、默认空间级联、普通空间与记忆不动、磁盘文件保留、在途拒绝、未结清拒绝、幂等、反查 agent_id）
- [ ] **Step 2: 跑红** — `uv run --offline pytest tests/test_spaces_delete.py`
- [ ] **Step 3: 最小实现** — 新模块；装配进 `build_spaces_router`
- [ ] **Step 4: 跑绿** — 同上；`uv run --offline ruff check . && uv run --offline mypy`

### Task T2: 内核——删除工作空间

**Interfaces:**
- Produces: `DELETE /v1/spaces/{space_id}`，请求体 `{"confirm": true}`（缺省 422 `SPACE_DELETE_CONFIRM_REQUIRED`，形制同 `DELETE /v1/kb/{kb_id}`）
  - 前置：组织归属 409 `{reason: organization_owned}`；任一会话在途或未结清即整体拒绝（不做部分删除）
  - 流程：逐会话官方删除 → 删文件夹绑定行 → 删关联行（级联兜底）→ 删空间行 → 提交后清记忆目录
  - 幂等：空间不存在返回 204

- [ ] **Step 1: 写失败测试**（级联删任务、记忆目录清除、磁盘文件保留、文件夹可再次绑定到其它空间、组织归属拒绝、缺 confirm 422、在途/未结清整体拒绝且零改动、幂等）
- [ ] **Step 2: 跑红**
- [ ] **Step 3: 最小实现**；移除 `delete_space` 软删与 `_SPACE_PURGE_DAYS`；解绑提示改为“可删除相关任务后再解绑”
- [ ] **Step 4: 跑绿**；内核全量 pytest 与 main 基线失败清单做差集，确认无新增

### Task T3: Electron 桥接

**Interfaces:** IPC `workspace:deleteSession(sessionId, agentId)`、`workspace:deleteSpace(spaceId)`；preload 与 `api.ts` 类型；`copy/errors.ts` 新码文案。

- [ ] **Step 1: 写失败测试**（主进程 IPC 转发到正确端点与方法；preload 白名单）
- [ ] **Step 2: 跑红**
- [ ] **Step 3: 实现**
- [ ] **Step 4: 跑绿** — `pnpm exec vitest run <相关文件> && pnpm typecheck`

### Task T4: 界面——菜单、确认与善后

**Interfaces:**
- 任务行菜单：“删除”（危险项，排在“归档”后；在途时置灰并说明）；危险确认弹窗，文案区分“所属工作空间不受影响”与“默认工作空间一并删除”
- 工作空间行菜单：“删除”（危险项）；输名确认弹窗，文案写明任务数、记忆与“磁盘文件夹内的文件不会被删除”
- 设置“归档”页：已归档任务与空间加“永久删除”
- 善后：删除当前打开的任务后回到新会话草稿；删除草稿所在工作空间后清草稿；失效查询全部刷新

- [ ] **Step 1: 写失败测试**（菜单项与危险样式、置灰与原因、两类弹窗文案与确认门控、归档页入口、善后导航、查询失效）
- [ ] **Step 2: 跑红**
- [ ] **Step 3: 实现** — `make client-check` 退出码 0
- [ ] **Step 4: 浏览器量测** — 1280/1024 × 浅/深：菜单、两类弹窗、删除后侧栏与输入卡状态；`dom-audit.js` 加危险项与弹窗断言，控制台 0、溢出 0

### Task T5: 回归、文档与交接

- [ ] **Step 1:** `make client-ui-audit`、`pnpm build`、`make guardrails`、`git diff --check` 全部退出码 0；内核 ruff＋mypy 通过
- [ ] **Step 2:** `client-ui.md` 回写菜单分级与确认规范；补充计划与本计划的复选框闭环
- [ ] **Step 3:** 报告：修改文件、各门退出码、浏览器 JSON、遗留问题；不提交、不推送

---

## 3. 风险与对策

| 风险 | 对策 |
|---|---|
| 官方删除成功但本地事务失败，留下孤儿关联行 | 顺序固定为“先官方、后本地”；孤儿关联行在侧栏聚合时不可见，且重复删除会清掉 |
| 级联删除做到一半失败 | 工作空间删除先做完全部前置校验再动手；官方删除幂等，重试可续 |
| 记忆目录删除失败 | 事务提交后尽力删除并记日志；目录残留不影响功能，重试幂等 |
| 误删 | 工作空间输名确认；在途与未结清双重拦截；菜单危险项红色 |
| 旧库字段 `deleted_at/purge_after` 留存 | 表结构不改，字段闲置；设计文档注明 |

## 4. 评审记录

本会话约定不使用子代理，未做独立评审子代理复核，改为自评（见第 3 节）。如需独立评审，可在批准前另起评审会话。

## 5. 验收矩阵

| 类别 | 验收线 | 证据 |
|---|---|---|
| 任务删除 | 官方会话与消息、关联行消失；默认空间级联；磁盘文件保留 | pytest |
| 工作空间删除 | 任务、绑定、记忆级联清除；磁盘文件保留；文件夹可再绑定 | pytest |
| 拦截 | 在途、未结清、组织归属、缺 confirm 均拒绝且零改动 | pytest |
| 幂等 | 重复删除 204 | pytest |
| 界面 | 危险项、置灰原因、两类确认弹窗、善后导航 | 组件测试＋DOM 审计 |
| 回归 | 归档/恢复、解绑、记忆写入门禁无回归 | pytest＋client-check |
