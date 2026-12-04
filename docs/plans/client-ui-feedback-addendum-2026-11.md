# 客户端侧栏、输入框与分组交互补充 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: 使用 superpowers:executing-plans 在主会话逐任务执行；不使用子代理。本补充不修改主计划 `client-console-ui-systematic-remediation-2026-11.md`，不勾选主计划任务。每个任务结束等待用户复核，提交必须另获授权。

**Goal:** 修复客户端侧栏边距与排版、分组展示名与折叠图标交互、未聚焦输入框描边；工具确认的允许/拒绝能力移出本补充，另立 HITL 设计。

**Architecture:** 侧栏分组使用稳定内部 ID（`recent_tasks`、`workspaces`），展示名集中在 `copy/labels.ts`，避免中文文案承担状态 key。侧栏几何使用 token 化 20px 图标线、44px 文字线；折叠图标放在文字后，默认透明，hover/focus-within 显示。输入框继续使用 AntD X Sender，只加强外层 resting border token。工具确认不在本补充改交互，只保留现状与停止入口。

**Tech Stack:** Electron 45、React 19、TypeScript 7、Ant Design 6.7.1、Ant Design X 2.10.0、Vitest 5、Chrome DevTools Protocol。

**Spec:** [主计划](client-console-ui-systematic-remediation-2026-11.md)、[client-ui.md](../design/client-ui.md)、[client.md](../specs/client/README.md)、[glossary.md](../specs/glossary.md)、2026-11-29 用户截图与追加裁定。

## Global Constraints

- 主计划冻结，不修改其文件、任务编号、复选框或验收矩阵。
- 本补充只能在主计划对应任务完成后应用：S0 等待 T0；S1 等待 T12；S2 等待 S1；S3 可在 T12A 后独立执行；S5 等待 S1～S2；S4 等待 T17 与 S1～S3、S5（审计断言以 S5 落地后的几何为准，执行顺序 S2 → S3 → S5 → S4）。
- 不使用全局字符串替换处理“按会话/自定义空间”；不得修改 API 字段、数据库值、路由、查询键、事件名或 `kind=default|normal`。
- 侧栏内部 group key 改为稳定英文 ID；展示名只来自 `copy/labels.ts`。
- 侧栏图标线 20px、文字线 44px；无前导图标的分组标题左缘 20px；行高 32、图标 16、图标与文字间距 8。
- 侧栏各类可选行（新会话、会话、工作空间、底部导航、账户行）的高亮统一内缩 `--uw-sidebar-gutter`，不再贴满侧栏全宽（2026-11-29 追加）。
- 折叠图标在标签后方，默认 `opacity:0`；hover、focus-within、键盘聚焦时可见；`aria-expanded` 与键盘行为保留。同一规则覆盖分组「+」、工作空间箭头与「···」菜单钮。
- 行尾状态点与「···」菜单钮共用同一 24×24 槽位、互斥显示：未悬停且未选中显示状态点，悬停/聚焦/选中时让位给「···」（2026-11-29 追加）。
- 输入框未聚焦必须有可见灰色 1px 描边；聚焦为主色描边＋现有 ring。
- 工具确认不新增允许/拒绝，不改计费轮生命周期；该能力另立 HITL 设计。
- 不新增 CSS 文件，不写色值字面量；所有颜色、间距、圆角走 token。
- 不提交、不推送、不合并，除非用户另行明确授权。

---

## 0. 反馈覆盖与主计划关系

| 编号 | 用户反馈 | 主计划覆盖 | 补充任务 |
|---|---|---|---|
| F1 | 导航信息太靠左、窗口左侧间距太小 | T12 仍要求 12/36，不满足新反馈 | S1 |
| F2 | 侧栏样式排版错乱 | T12 只修标题竖排与热区 | S1 |
| F3 | “按会话”改“最近任务” | 未覆盖 | S0、S2 |
| F4 | “自定义空间”改“工作空间” | 未覆盖 | S0、S2 |
| F5 | 展开/收起图标放后面，默认隐藏、hover/focus 显示 | 未覆盖 | S2 |
| F6 | 输入框未聚焦也有灰色边框 | 未覆盖；当前已有 border，但 token 太淡 | S3 |
| F7 | 等待工具确认样式与任务列表呈现 | 主计划只保留暂停态，不覆盖 HITL | 本补充不改，另立 HITL 设计 |
| F8 | 状态点在“鼠标未悬停”或“未选中”时显示，位置在「···」钮处，两类图标切换显示 | 未覆盖；S1 仍把状态点放在菜单钮左侧 | S5 |
| F9 | 分组/工作空间的按钮、展开收起图标不应常显 | S2 只覆盖分组箭头 | S5 |
| F10 | 底部菜单太紧凑 | 未覆盖 | S5 |
| F11 | 任务/菜单/工作空间选中样式未对齐，当前贴满侧栏全宽 | S1 把行改为贴满全宽，与 S1 新会话行的内缩高亮不一致 | S5 |
| F12 | 每个工作空间也要可以展开和收起 | 未覆盖（官方 Conversations 不支持嵌套分组） | S5 |
| F13 | 侧栏菜单、分组、工作空间的样式与文字权重需优化 | 未覆盖 | S5 |
| F14 | 添加「自定义空间」按钮也不应常显 | S5 已默认隐藏；本轮复核静止态 `opacity=0` | S6（复核） |
| F15 | 「最近任务」的会话与分组左对齐；工作空间下的会话与工作空间左对齐 | S1/S5 让最近任务落 44、子会话落 60 | S6 |
| F16 | 工作空间图标不应超过名称字高 | 图标板 16px，名称 14px（中文墨迹高 13px） | S6 |
| F17 | 「最近任务」「工作空间」文字不应太小，用颜色降低权重 | S5 取 12px/tertiary | S6 |
| F18 | 工作空间行不要任务计数 | S5 保留计数 | S7 |
| F19 | 工作空间行不要展开/收起图标，点击整行切换 | S5 用行内箭头钮 | S7 |
| F20 | 工作空间行加新建会话图标钮，点击＝选中该空间并新建会话 | 未覆盖（原为点击行进入草稿） | S7 |
| F21 | 底部导航与个人信息太近；导航上方缺分割线 | S5 把线画在导航与账户行之间 | S7 |
| F22 | 未选图标用默认文件夹图标；图标与标题间距不要太大 | 图标板居中于 16px 槽，视觉间距偏大 | S7 |
| F23 | 「最近任务」「工作空间」分组顺序调换 | S0 定为最近任务在上 | S7 |
| F24 | 更多菜单操作分级：归档/删除用红色；移除任务“迁移到工作空间” | 未覆盖 | S7 |
| F25 | 侧栏整体离窗口左缘再小一点 | S1/S6 取 20 | S7 |
| F26 | （S7 报告后裁定）下线会话迁移接口 | S7 仅删界面入口，接口/IPC/内核未动 | S8 |

## 1. 改名方案分析

### 1.1 不能全局替换的原因

- “按会话”在数据层表示 `kind=default` 的默认空间，不等于“最近”这一时间语义。
- “自定义空间”在 API、内核、数据库和测试中表示 `kind=normal`，全局替换会破坏内部契约。
- “按会话默认空间”是聊天标题与会话详情中的技术回退名，直接改成“最近任务默认空间”会产生病句。
- 记忆页左列是空间清单，不是任务列表，侧栏“最近任务”不能原样搬过去。

### 1.2 采用方案

| 层 | 内部 ID/字段 | 展示名 |
|---|---|---|
| 侧栏默认会话组 | `recent_tasks` | 最近任务 |
| 侧栏用户空间组 | `workspaces` | 工作空间 |
| 记忆页默认空间组 | `kind=default` | 任务默认空间 |
| 记忆页用户空间组 | `kind=normal` | 工作空间 |
| 聊天标题/详情回退 | 无 spaceName | 任务默认工作空间 |
| API/DB/内核 | `by_session`、`kind=default|normal`、`workspace` | 不变 |

### 1.3 防再次漂移

- `copy/labels.ts` 新增 `SPACE_GROUP_LABELS` 与 `DEFAULT_SPACE_LABEL`。
- `SessionTree` 只使用内部 ID 做 `expandedKeys`、分组、新建按钮条件判断。
- 测试分别断言内部 group ID 与可见文案，禁止用中文可见名做状态 key。
- `glossary.md` 记录旧词归一：“按会话/自定义空间”只保留为历史技术描述；界面标准词为“最近任务/工作空间”。

---

## 2. 文件结构

### 新增

- Create: `uwork-client/frontend/src/renderer/src/components/__tests__/SidebarLayout.test.tsx`：侧栏文案、图标位置、hover/focus 与几何契约。

后续另行创建，不属于本补充：

- `docs/plans/hitl-tool-confirmation-2026-11.md`：待用户批准 HITL 设计时另立。

### 修改

- `uwork-client/frontend/src/renderer/src/copy/labels.ts`
- `uwork-client/frontend/src/renderer/src/components/SessionTree.tsx`
- `uwork-client/frontend/src/renderer/src/components/shell.css`
- `uwork-client/frontend/src/renderer/src/pages/settings/MemoryPage.tsx`
- `uwork-client/frontend/src/renderer/src/pages/Chat.tsx`
- `uwork-client/frontend/src/renderer/src/components/SessionDetails.tsx`
- `uwork-client/frontend/src/renderer/src/components/chat-composer.css`
- `uwork-client/frontend/src/renderer/src/theme/tokens.css`
- `uwork-client/frontend/src/renderer/src/components/__tests__/SessionList.test.tsx`
- `uwork-client/frontend/src/renderer/src/components/__tests__/ChatComposer.test.tsx`
- `uwork-client/frontend/src/renderer/src/pages/__tests__/MemoryPage.test.tsx`
- `uwork-client/frontend/src/renderer/src/pages/__tests__/Chat.test.tsx`
- `scripts/dom-audit.js`
- `docs/design/client-ui.md`
- `docs/design/client.md`
- `docs/design/glossary.md`

---

### Task S0: 展示名与内部 ID 解耦

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/copy/labels.ts`
- Modify: `uwork-client/frontend/src/renderer/src/components/SessionTree.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/settings/MemoryPage.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/Chat.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/SessionDetails.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/SessionList.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/MemoryPage.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/Chat.test.tsx`
- Modify: `docs/design/client-ui.md`
- Modify: `docs/design/client.md`
- Modify: `docs/design/glossary.md`

**Interfaces:**
- Produces:
  - `SPACE_GROUP_IDS = {recentTasks: 'recent_tasks', workspaces: 'workspaces'}`
  - `SPACE_GROUP_LABELS: Record<string, string>`
  - `DEFAULT_SPACE_LABEL = '任务默认工作空间'`

- [x] **Step 1: 写失败测试**

```tsx
it('侧栏用稳定 group ID，展示名单独映射', async () => {
  renderList();
  expect(await screen.findByText('最近任务')).toBeInTheDocument();
  expect(screen.getByText('工作空间')).toBeInTheDocument();
  expect(screen.queryByText('按会话', {selector: '.uw-conversation-group-head button span'})).toBeNull();
  expect(screen.queryByText('自定义空间', {selector: '.uw-conversation-group-head button span'})).toBeNull();
});

it('记忆页默认空间使用任务默认空间，不使用最近任务', async () => {
  setup();
  expect(await screen.findByText('任务默认空间')).toBeInTheDocument();
  expect(screen.getByText('工作空间')).toBeInTheDocument();
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/SessionList.test.tsx src/renderer/src/pages/__tests__/MemoryPage.test.tsx`
Expected: FAIL。

- [x] **Step 3: 新增文案单源**

```ts
export const SPACE_GROUP_IDS = {
  recentTasks: 'recent_tasks',
  workspaces: 'workspaces',
} as const;

export const SPACE_GROUP_LABELS: Record<string, string> = {
  [SPACE_GROUP_IDS.recentTasks]: '最近任务',
  [SPACE_GROUP_IDS.workspaces]: '工作空间',
};

export const DEFAULT_SPACE_LABEL = '任务默认工作空间';
```

- [x] **Step 4: 改 SessionTree**

- `expandedKeys` 初值改 `[SPACE_GROUP_IDS.recentTasks, SPACE_GROUP_IDS.workspaces]`。
- `sessionItem(..., SPACE_GROUP_IDS.recentTasks)`。
- 空间与空间会话 group 改 `SPACE_GROUP_IDS.workspaces`。
- 新建按钮条件改 `name === SPACE_GROUP_IDS.workspaces`。
- 分组显示名 `SPACE_GROUP_LABELS[name] ?? name`。

- [x] **Step 5: 改其它展示面**

- `MemoryPage`：默认组标题“任务默认空间”，空态“暂无任务默认空间”；normal 组标题“工作空间”，空态“暂无工作空间”。
- `Chat.tsx` 与 `SessionDetails.tsx` 回退名改 `DEFAULT_SPACE_LABEL`。
- 不改 `by_session`、`kind=default|normal`、API、数据库、路由、查询键。

- [x] **Step 6: 回写设计**

- `client-ui.md`：侧栏展示名改“最近任务/工作空间”；保留“最近任务对应按会话默认空间”的技术说明。
- `client.md` US-CLI-16：界面组名改新词，数据语义仍写 `kind=default|normal`。
- `glossary.md` A.4 增加旧词归一，不把旧词当新术语使用。

- [x] **Step 7: 跑绿**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/SessionList.test.tsx src/renderer/src/pages/__tests__/MemoryPage.test.tsx src/renderer/src/pages/__tests__/Chat.test.tsx && pnpm typecheck`
Expected: PASS。

---

### Task S1: 侧栏边距、对齐与排版

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/components/shell.css`
- Modify: `uwork-client/frontend/src/renderer/src/theme/tokens.css`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/SidebarLayout.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/SessionList.test.tsx`

**Interfaces:**
- Consumes: S0 的稳定 group ID。
- Produces: 侧栏图标线 20px、文字线 44px；分组、会话、空间、底部导航与账户行共用节奏。

- [x] **Step 1: 写失败样式契约**

```ts
import {readFileSync} from 'node:fs';

it('侧栏使用 20/44 对齐线且分组标题不换行', () => {
  const css = readFileSync('src/renderer/src/components/shell.css', 'utf8');
  const tokens = readFileSync('src/renderer/src/theme/tokens.css', 'utf8');
  expect(tokens).toContain('--uw-sidebar-icon-line: 20px');
  expect(tokens).toContain('--uw-sidebar-text-line: 44px');
  expect(css).toContain('var(--uw-sidebar-icon-line)');
  expect(css).toContain('var(--uw-sidebar-text-line)');
  expect(css).toMatch(/\.uw-conversation-group-head > button:first-child span\s*\{[^}]*white-space:\s*nowrap/s);
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/SidebarLayout.test.tsx`
Expected: FAIL。

- [x] **Step 3: 新增几何 token**

```css
:root {
  --uw-sidebar-icon-line: 20px;
  --uw-sidebar-text-line: 44px;
}
```

- [x] **Step 4: 改侧栏几何**

- 品牌行、新会话、分组标题、会话行、空间行、底部导航、账户行统一使用 `--uw-sidebar-icon-line`。
- 会话/空间文字线统一 `--uw-sidebar-text-line`；无前导图标的分组标题左缘保持 20px。
- 新会话 margin-inline 12、padding-inline 8，使图标落 20px 线。
- 会话行 `padding-inline-start: var(--uw-sidebar-icon-line)`；右侧状态点距右缘 16px（2026-11-29 S5 废止：与 T12A 悬停菜单钮位置冲突，改为状态点与「···」共用行尾槽位、互斥显示；行内缩改引用 `--uw-sidebar-row-inline`，图标线仍为 20px）。
- 空间行图标 16、间距 8、名称可省略、数量右对齐。
- 分组行高 32，hover 背景覆盖整行（2026-11-29 S5 修订：高亮随统一内缩 `--uw-sidebar-gutter`，不再贴满侧栏全宽）；分组标题左缘 20px，会话/空间文字线 44px。
- 保留 T12 的 24×24 新建空间热区，不恢复 16px。

- [x] **Step 5: 跑绿与浏览器量测**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/SidebarLayout.test.tsx src/renderer/src/components/__tests__/SessionList.test.tsx && pnpm typecheck`
Expected: PASS。

浏览器 1280/1024 × 浅/深：图标线 x=20、会话/空间文字线 x=44、分组标题左缘 x=20；分组标题单行；空间名称/数量/状态点不重叠；底部导航与账户行同线。

---

### Task S2: 分组折叠图标后置与 hover/focus 显示

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/components/SessionTree.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/shell.css`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/SidebarLayout.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/SessionList.test.tsx`

**Interfaces:**
- Consumes: S0 的稳定 group ID、S1 的分组行几何。
- Produces: 图标在文字后；默认隐藏；hover/focus-within 显示；键盘可达。

- [x] **Step 1: 写失败交互测试**

```tsx
it('分组toggle在文字后且默认隐藏，hover后显示', async () => {
  renderList();
  const group = await screen.findByRole('button', {name: '最近任务'});
  const toggle = group.querySelector('.uw-group-toggle');
  expect(group.lastElementChild).toBe(toggle);
  expect(toggle).toHaveClass('uw-group-toggle');
  const css = readFileSync('src/renderer/src/components/shell.css', 'utf8');
  expect(css).toMatch(/\.uw-group-toggle\s*\{[^}]*opacity:\s*0/s);
  expect(css).toMatch(/\.uw-conversation-group-head:hover \.uw-group-toggle[^}]*opacity:\s*1/s);
});

it('分组toggle保留aria-expanded与键盘切换', async () => {
  renderList();
  const group = await screen.findByRole('button', {name: '最近任务'});
  expect(group).toHaveAttribute('aria-expanded', 'true');
  await userEvent.click(group);
  expect(group).toHaveAttribute('aria-expanded', 'false');
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/SidebarLayout.test.tsx`
Expected: FAIL。

- [x] **Step 3: 改结构**

```tsx
<div className="uw-conversation-group-head">
  <button type="button" aria-expanded={expandedKeys.includes(name)}>
    <span>{SPACE_GROUP_LABELS[name] ?? name}</span>
    {expandedKeys.includes(name) ? <IconChevronDown className="uw-group-toggle" /> : <IconChevronRight className="uw-group-toggle" />}
  </button>
  {name === SPACE_GROUP_IDS.workspaces && (
    <button type="button" className="uw-conversation-group-add" aria-label="新建工作空间">
      <PlusOutlined aria-hidden />
    </button>
  )}
</div>
```

- [x] **Step 4: 改样式**

```css
.uw-group-toggle {
  flex: none;
  opacity: 0;
  transition: opacity var(--uw-t-fast) var(--uw-ease);
}
.uw-conversation-group-head:hover .uw-group-toggle,
.uw-conversation-group-head:focus-within .uw-group-toggle {
  opacity: 1;
}
```

- [x] **Step 5: 跑绿**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/SidebarLayout.test.tsx src/renderer/src/components/__tests__/SessionList.test.tsx && pnpm typecheck`
Expected: PASS。

---

### Task S3: 输入框未聚焦描边

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/theme/tokens.css`
- Modify: `uwork-client/frontend/src/renderer/src/components/chat-composer.css`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/ChatComposer.test.tsx`

**Interfaces:**
- Produces: `--uw-composer-border`；未聚焦 1px 实线灰边，聚焦主色＋ring。

- [x] **Step 1: 写失败样式测试**

```ts
it('输入卡未聚焦使用可见实线描边', () => {
  const css = readFileSync('src/renderer/src/components/chat-composer.css', 'utf8');
  expect(css).toMatch(/\.uw-composer-shell\s*\{[^}]*border:\s*1px solid var\(--uw-composer-border\)/s);
  expect(css).not.toMatch(/\.uw-composer-shell\s*\{[^}]*border:\s*1px solid var\(--uw-border-subtle\)/s);
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/ChatComposer.test.tsx`
Expected: FAIL。

- [x] **Step 3: 新增 token 并替换**

```css
:root {
  --uw-composer-border: var(--uw-border-default);
}
```

`.uw-composer-shell` resting border 改 `1px solid var(--uw-composer-border)`；`:focus-within` 保持主色与 ring，不改输入区内边距与四向验收值。

- [x] **Step 4: 跑绿与浏览器确认**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/ChatComposer.test.tsx && pnpm typecheck`
Expected: PASS。

浏览器浅/深各确认：未聚焦可见灰色边；聚焦主色边＋ring；输入卡四向间隙仍满足主计划。

---

### Task S5: 侧栏交互与视觉权重（2026-11-29 用户追加 F8～F13）

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/theme/tokens.css`
- Modify: `uwork-client/frontend/src/renderer/src/components/shell.css`
- Modify: `uwork-client/frontend/src/renderer/src/components/SessionTree.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/SidebarLayout.test.tsx`
- Modify: `docs/design/client-ui.md`、`docs/design/client.md`（随 S4 一并回写）

**Interfaces:**
- Consumes: S0 的稳定 group ID、S1 的 20/44 对齐线、S2 的箭头隐藏机制。
- Produces:
  - `--uw-sidebar-gutter: 8px`；`--uw-sidebar-row-inline: calc(var(--uw-sidebar-icon-line) - var(--uw-sidebar-gutter))`
  - 行尾槽位 `.uw-row-affordance`（状态点容器）与 `.uw-row-menu` 同位互斥
  - 工作空间行 `.uw-space-node-toggle`（`aria-expanded`，沿用了 `.uw-group-toggle` 箭头）；子会话行 `.uw-row-icon-slot-nested`

**机制说明（官方能力核实）**：已装 Ant Design X 2.10.0 的 `Conversations.groupable` 只支持单层分组（`group` 字段＋`expandedKeys`），没有嵌套分组。因此“工作空间可折叠”用官方列表作平面清单＋产品层按展开状态过滤条目实现：分组级折叠仍走官方 `groupable`，工作空间级折叠是单一的产品层状态，不碰组件私有结构。

- [x] **Step 1: 写失败测试**

```tsx
it("行尾槽位：状态点与「···」同位，悬停/聚焦/选中时让位", async () => {
  renderTree();
  const running = (await screen.findByRole("button", { name: "运行中任务" })).closest("li")!;
  const idle = screen.getByRole("button", { name: "空闲任务" }).closest("li")!;
  expect(running.querySelector(".uw-row-affordance .uw-session-status-running")).not.toBeNull();
  expect(idle.querySelector(".uw-row-affordance")).not.toBeNull();
  expect(idle.querySelector(".uw-row-affordance .uw-session-status")).toBeNull();
  const css = shellCss();
  expect(css).toMatch(/\.uw-tree \.uw-row-affordance,\s*\.uw-tree \.uw-row-menu\s*\{[^}]*right:\s*var\(--uw-sidebar-row-inline\)/s);
  expect(css).toMatch(/\.uw-tree \.ant-conversations-item-active \.uw-row-affordance\s*\{[^}]*opacity:\s*0/s);
  expect(css).toMatch(/\.ant-conversations-item-active \.uw-row-menu\s*\{[^}]*opacity:\s*1/s);
});

it("分组「+」与工作空间箭头默认隐藏，hover/focus-within 显示", () => {
  const css = shellCss();
  expect(css).toMatch(/\.uw-tree \.uw-conversation-group-add\s*\{[^}]*opacity:\s*0/s);
  expect(css).toMatch(/\.uw-conversation-group-head:focus-within \.uw-conversation-group-add[^}]*opacity:\s*1/s);
  expect(css).toMatch(/\.ant-conversations-item:is\(:hover, :focus-within\)[^{]*\.uw-group-toggle\s*\{[^}]*opacity:\s*1/s);
});

it("工作空间可折叠：箭头切换 aria-expanded，收起后不渲染其会话且不触发进入", async () => {
  const { prepareDraft } = renderTree();
  const collapse = await screen.findByRole("button", { name: "收起工作空间 公文整理" });
  expect(screen.getByText("等待工具确认").closest("li")!.querySelector(".uw-row-icon-slot-nested")).not.toBeNull();
  await userEvent.click(collapse);
  expect(screen.queryByText("等待工具确认")).toBeNull();
  expect(screen.getByRole("button", { name: "展开工作空间 公文整理" })).toHaveAttribute("aria-expanded", "false");
  expect(prepareDraft).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "展开工作空间 公文整理" }));
  expect(screen.getByText("等待工具确认")).toBeInTheDocument();
});

it("可选行高亮统一内缩，图标线与文字线不变", () => {
  const tokens = tokensCss();
  expect(tokens).toContain("--uw-sidebar-gutter: 8px");
  expect(tokens).toContain("--uw-sidebar-row-inline: calc(var(--uw-sidebar-icon-line) - var(--uw-sidebar-gutter))");
  const css = shellCss();
  for (const selector of ["\\.uw-newchat", "\\.uw-tree", "\\.uw-nav", "\\.uw-side-foot", "\\.uw-settings-nav"]) {
    expect(css).toMatch(new RegExp(`${selector}\\s*\\{[^}]*var\\(--uw-sidebar-gutter\\)`, "s"));
  }
  expect(css).not.toMatch(/\.uw-foot-settings\s*\{[^}]*margin-inline-end/s);
});

it("底部导航行高 32、字号 14；分组与工作空间名不加粗", () => {
  const css = shellCss();
  expect(css).toMatch(/\.uw-nav-item\s*\{[^}]*min-height:\s*32px/s);
  expect(css).toMatch(/\.uw-nav-item\s*\{[^}]*font-size:\s*var\(--uw-text-base\)/s);
  expect(css).toMatch(/\.uw-tree \.ant-conversations-group-title\s*\{[^}]*font-weight:\s*400/s);
  expect(css).not.toMatch(/\.uw-space-node-label\s*\{[^}]*font-weight/s);
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/SidebarLayout.test.tsx`
Expected: FAIL。

- [x] **Step 3: 新增 token 并统一内缩**

- `tokens.css` 新增 gutter 与 row-inline。
- 新会话、列表、分组标题、会话/空间行、底部导航、账户行、设置导航统一落在 gutter 内；行内缩引用 `--uw-sidebar-row-inline`。

- [x] **Step 4: 行尾槽位与控件隐藏**

- 会话行新增 `.uw-row-affordance`（`aria-hidden`）承载状态点；与 `.uw-row-menu` 共用 24×24 槽位。
- 未悬停且未选中显示状态点；`:hover`、`:focus-within`、`.ant-conversations-item-active` 时状态点让位给「···」。
- `.uw-conversation-group-add`、工作空间行 `.uw-group-toggle` 纳入 S2 的隐藏机制。

- [x] **Step 5: 工作空间折叠**

- `SessionTree` 新增 `collapsedSpaceIds` 状态（默认全部展开）；收起的工作空间不渲染其会话。
- 工作空间行名称后放 `.uw-space-node-toggle`（仅有会话时渲染），`aria-expanded`＋“收起/展开工作空间 X”，点击不触发进入草稿。
- 子会话行图标盒加 `.uw-row-icon-slot-nested`（再缩进 `--uw-space-4`，文字线 60px）。（2026-11-29 S6 废止：改为子会话标题与工作空间名同线落 44，该类已删除）

- [x] **Step 6: 底部导航密度与字重层级**

- `.uw-nav-item`：`min-height: 32px`、`font-size: var(--uw-text-base)`；`.uw-nav` 上留白 `--uw-space-3`；账户行 `padding-block: --uw-space-3`，账户名 13px。
- 分组标题字重 400；工作空间名与数量去 500；选中态才使用 `--uw-selected-weight`。

- [x] **Step 7: 跑绿与浏览器量测**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/SidebarLayout.test.tsx src/renderer/src/components/__tests__/SessionList.test.tsx && pnpm typecheck`
Expected: PASS。

浏览器 1280/1024 × 浅/深：各高亮左缘 x=8、右缘 x=224；图标线 20、文字线 44 不变；状态点与「···」同一中心；悬停分组行显示箭头与「+」；悬停工作空间行显示箭头与「···」；工作空间收起/展开；底部导航行高 32。

---

### Task S6: 对齐线、图标字高与分组名（2026-11-29 用户第二轮追加 F14～F17）

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/components/shell.css`
- Modify: `uwork-client/frontend/src/renderer/src/components/SessionTree.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/SidebarLayout.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/SessionList.test.tsx`
- Modify: `scripts/dom-audit.js`、`docs/design/client-ui.md`、`docs/design/client.md`

**Interfaces:**
- Consumes: S1 的 20/44 对齐线、S5 的图标槽与折叠机制。
- Produces: `sessionItem(session, group, withIconSlot)`；`.ant-conversations-icon` 作为 16px 图标槽；审计新增 `workspace-icon` 几何与 `rowKind` 分类。

- [x] **Step 1: 写失败测试**：「最近任务」会话行无 `.ant-conversations-icon`、子会话保留 `.uw-row-icon-slot`；图标槽宽由文字线推导且居中；`.uw-ws-icon` 高 `--uw-text-sm`、名称字号 `--uw-text-base`（13 < 14）；分组名 `--uw-text-sm` / 400 / `--uw-text-quaternary`；无 `uw-row-icon-slot-nested`。
- [x] **Step 2: 跑红**：4 条失败，均为待实现项。
- [x] **Step 3: 实现**：
  - 「最近任务」会话不传 `icon`（官方 `Conversations` 不传即不渲染图标容器），标题与分组名同线落 20；工作空间子会话保留 16px 图标位，标题与工作空间名同线落 44；删除 `.uw-row-icon-slot-nested`。
  - `.ant-conversations-icon` 定为图标槽（宽＝文字线－图标线－间距，内容居中），名称仍落 44。
  - 工作空间图标板与图标取 `--uw-text-sm`（13px）；名称字号显式绑定 `--uw-text-base`（14px，中文墨迹高 13px）。
  - 分组名 13px / 400 / `--uw-text-quaternary`；设置导航分组名同步。
- [x] **Step 4: 跑绿与浏览器量测**：37/37、tsc 0；实测最近任务 x=20、子会话 x=44、图标板 13px ≤ 名称墨迹 13px、分组名 13px/400、`+` 静止 `opacity=0`。
- [x] **Step 5: 审计与回写**：`dom-audit.js` 按 `rowKind`（recent / child / workspace）断言 20 或 44，新增图标板不超字高与分组名 13px 两条；client-ui.md §2/§7/§10 与 client.md 同步。

---

### Task S7: 工作空间行、分组顺序、底部分割线与迁移入口移除（2026-11-29 用户第三轮追加 F18～F25）

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/theme/tokens.css`
- Modify: `uwork-client/frontend/src/renderer/src/components/shell.css`
- Modify: `uwork-client/frontend/src/renderer/src/components/SessionTree.tsx`
- Create: `uwork-client/frontend/src/renderer/src/components/ui/NewTaskIcon.tsx`（对话气泡＋加号，与 ChevronIcon 同一套细线风格）
- Test: `SidebarLayout.test.tsx`、`SessionList.test.tsx`
- Modify: `scripts/dom-audit.js`、`docs/design/client-ui.md`、`docs/design/client.md`

**Interfaces:**
- Consumes: S1 对齐线 token、S2/S5 隐藏机制、S6 图标槽。
- Produces: 对齐线 16/40；工作空间行逐项 `className="uw-workspace-row"`（官方条目能力）；`.uw-space-new` 新建会话钮；`activeKey` 始终受控（无选中项传空串）；草稿 `state.spaceId` 驱动工作空间行选中态。

**官方能力核实**：`ConversationItemType` 继承 `HTMLAttributes<HTMLLIElement>`，逐项 `className` 为官方能力，用来替代 CSS `:has()`；`onActiveChange` 只在点击与 Alt+数字快捷键时触发，没有方向键导航路径，整行切换挂在它上面是安全的；`useControlledState` 以 `value !== undefined` 判断受控，无选中项时必须传空串，否则点击工作空间行会残留选中态。

- [x] **Step 1: 写失败测试**：工作空间行无计数无箭头、点击整行切换且不残留选中态、新建会话钮进入草稿、草稿空间行选中、分组顺序、导航分割线位置、16/40、图标板靠右、菜单归档为危险项、会话菜单无迁移项、归档弹窗确认钮为危险色。
- [x] **Step 2: 跑红**：13 条失败，均为待实现项。
- [x] **Step 3: 实现**：见 Files；迁移入口移除只动界面（`migrate` mutation 与菜单项），IPC 与接口保留。
- [x] **Step 4: 跑绿与浏览器量测**：类型检查与测试通过；实测分组顺序、16/40、图标间距 8、导航上方 1px 线且与账户行留白 21px、菜单归档 `rgb(179,38,30)`、点击整行/图标区域/键盘 Enter 各切换一次、新建会话后该行选中并常显行尾钮。
- [x] **Step 5: 审计与回写**：审计按 16/40 断言，新增分组顺序、底部分割线与留白、图标间距、整行切换不残留选中态、新建会话选中态；client-ui.md 与 client.md（含 US-CLI-17 入口移除记录）同步。

---

### Task S8: 下线会话迁移接口（2026-11-29 用户裁定 F26）

**范围**：US-CLI-17 / REQ-WORKSPACE-07 整链下线——内核端点、服务方法、专属错误码、路由工厂参数、客户端 IPC、preload、API 类型与文案；按层 TDD（先写下线守护跑红，再移除，再跑绿）。数据库表结构与审计链登记不动；历史计划文档不改。

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/spaces_router.py`、`spaces.py`、`spaces_crud.py`、`app.py`、`spaces_folders.py`
- Test: `uwork-client/backend/tests/test_spaces.py`（原 T-a05 四个迁移测试替换为两条下线守护）
- Modify: `uwork-client/frontend/src/main/workspace.ts`、`src/preload/index.ts`、`src/renderer/src/api.ts`、`src/renderer/src/copy/errors.ts`
- Modify: `scripts/client-retirement-check.mjs`（新增“旧会话迁移入口”退役项）
- Modify: `docs/design/software-design.md`、`client.md`、`enterprise.md`、`README.md`、`client-ui.md`

- [x] **Step 1: 内核守护跑红**：`POST /v1/sessions/{id}/migrate` 应 404；`migrate_session`、`SPACE_MIGRATE_FORBIDDEN`、`SPACE_SESSION_BUSY`、路由工厂的 `is_session_running`/`evict_session_workspace` 均不得残留。
- [x] **Step 2: 移除内核实现**：路由与请求体、`migrate_session` 与只被它调用的 `_append_audit`、两个错误码、`app.py` 的会话锁探测装配；解绑文件夹的占用提示改为“不能解绑：会话仍以该目录为执行根”。ruff 清理 6 个随之未用的导入。
- [x] **Step 3: 内核跑绿**：`tests/test_spaces.py` 18 通过；ruff、mypy strict 通过；全量 pytest 327 通过、10 项失败与 main 基线逐条一致（既有：云端模型元数据、哨兵本地库结构、运行时鉴权、官方骨架生命周期），无新增。
- [x] **Step 4: 前端退役门先红后绿**：零双轨门新增“旧会话迁移入口”（IPC 名、端点路径、API 类型、专属错误码）→ 拦下 3 个文件 → 移除后通过；`make client-check` 522 通过、`pnpm build` 通过。
- [x] **Step 5: 文档回写**：软件设计端点表删行、错误码段标注移除、§8.3 迁移段改为换机＋解绑说明、§8.6 迁移段改为下线记录；client.md US-CLI-17 改为已下线；README 需求索引、enterprise.md 故事与分场景表、client-ui.md 同步。

**遗留提示**：被执行根引用的目录不可解绑（US-CLI-15 安全规则，保持不变）；迁移下线后归档或删除会话都不清除关联行，该目录将无法解绑。是否给归档会话释放占用，待用户裁定。

---

### Task S4: 审计断言、回归与交接

**Files:**
- Modify: `scripts/dom-audit.js`
- Modify: `docs/plans/client-ui-feedback-addendum-2026-11.md`

**Interfaces:**
- Consumes: 主计划 T17、S0～S3。
- Produces: 侧栏新验收断言与补充计划闭环记录。

- [x] **Step 1: 增加审计断言**

在 `scripts/dom-audit.js` 的侧栏审计中增加（均以侧栏左缘为原点量测）：

- 可见文案“最近任务/工作空间”存在，“按会话/自定义空间”不作为分组标题出现。
- 图标线 x=20、工作空间行与子会话文字线 x=44、「最近任务」会话不留图标位且标题 x=20（S6 口径）、分组标题左缘 x=20、分组行高 32、分组名 13px。
- 工作空间图标板高 ≤ 名称中文墨迹高（页面内 canvas 量测）。
- 导航行高 32、图标线/文字线 20/44；各可选行高亮左右内缩 8（账户行只校验左缘，其右侧还有用量钮与设置钮）。
- `.uw-group-toggle`、分组「+」、行尾「···」默认 `opacity=0`；真实指针悬停（CDP `mouseMoved`）后为 1。
- 状态点容器与「···」同位（中心偏差 ≤1px）、静止态互斥；名称/数量/状态点无重叠。
- 工作空间折叠：收起后子会话数 0、`aria-expanded=false`、路由不变；再展开子会话数复原。
- `.uw-composer-shell` 未聚焦 `borderWidth=1px`、`borderStyle=solid`、`borderColor` 不等于背景色。

实施说明：

- 旧断言 `会话行左内边距 ≠ 12` 已删除。因 S5 引入统一内缩，行自身内缩回到 12px（＝图标线 20 − 内缩 8），故改为直接断言图标线 x=20 这一不变量，不再断言 padding 数值。
- 修复脚本既有隐患：`failures` 原在首次使用之后才声明，前段断言一旦失败会抛 ReferenceError 而非报失败；声明已上移。
- 审计证据输出到 `docs/reports/assets/client-ui-feedback-addendum-2026-11/`（`CLIENT_UI_AUDIT_OUT`），不覆盖主计划证据目录。
- 审计的悬停量测前先把挂起的 CSS 过渡推进到终态（`settleTransitions`）：无头页不可见时过渡停在起点，之前的通过依赖页面恰好可见，属偶发；连跑两次确认稳定。

- [x] **Step 2: 跑客户端门**

```bash
set -euo pipefail
make client-check
make client-ui-audit
(cd uwork-client/frontend && pnpm build)
git diff --check
```

Expected: 全部退出码 0。

- [x] **Step 3: 浏览器矩阵**

1280/1024 × 浅/深，逐项记录：

- 侧栏左边距、图标线、文字线。
- 分组标题、toggle 位置与 hover/focus。
- 会话/空间/状态点对齐。
- 输入框未聚焦/聚焦描边。
- 控制台 error/warning/exception=0。

- [x] **Step 4: 交接**

- 更新本补充复选框。
- 输出简短报告：修改文件、测试退出码、浏览器 JSON、剩余问题。
- 记录执行前后主计划哈希；如有变化，必须归因为主计划实施会话的任务复选框更新，补充任务不得改写主计划内容。
- 不提交、不推送。

---

## 3. 工具确认后续设计边界

本补充明确**不实施**以下内容：

- 不在侧栏新增“等待工具确认”独立任务项。
- 不把 `REQUIRE_USER_CONFIRM` 改成允许/拒绝按钮。
- 不修改计费轮封账或恢复逻辑。
- 不把 AntD X `ThoughtChain` 当通用 HITL 确认组件使用。

后续 HITL 设计必须单独回答：

1. 确认请求的业务载荷与审计格式。
2. 计费轮在挂起期间如何保持可恢复。
3. 允许/拒绝后走哪个官方恢复端点，如何避免 409。
4. 确认卡与工具节点、侧栏状态、输入框停止键的职责边界。
5. 超时、断线、重启、重复确认与幂等。
6. 与现有 ` ThoughtChain.footer`、停止入口和产品文案如何配合。

在主设计批准前，维持当前“暂停态＋停止”能力，不在本补充中假装修复 HITL。

---

## 4. 验收矩阵

| 类别 | 验收线 | 证据 |
|---|---|---|
| 内部 ID | group key 为 `recent_tasks/workspaces`，不再用中文做状态 key | 组件测试 |
| 展示名 | 侧栏“最近任务/工作空间”；记忆页“任务默认空间/工作空间” | 组件测试＋截图 |
| 侧栏几何 | 图标线 20、文字线 44；标题单行；无重叠 | DOM 审计 |
| 内缩对齐 | 新会话、会话、工作空间、分组、导航、账户行高亮左右各内缩 8 | DOM 审计 |
| 行尾槽位 | 状态点与「···」同位互斥：静止显示点，悬停/聚焦/选中显示「···」 | 组件测试＋DOM 审计（CDP 悬停） |
| 控件显隐 | 分组箭头、「+」、工作空间箭头、行尾「···」默认隐藏，hover/focus-within 显示 | 组件测试＋DOM 审计 |
| 工作空间折叠 | 箭头切换 `aria-expanded`；收起不渲染子会话、不进入草稿；子会话标题与工作空间名同线 | 组件测试＋DOM 审计 |
| 密度与字重 | 导航行高 32、字号 14；分组名 13/400 靠颜色降权；工作空间名 14/400 | 样式契约＋浏览器量测 |
| 对齐线 | 「最近任务」会话 x=16 与分组名同线；工作空间行与子会话 16/40 | DOM 审计 |
| 工作空间行 | 无计数无箭头；点击整行切换且不残留选中态；新建会话钮进入草稿并使该行选中 | 组件测试＋DOM 审计 |
| 分组与底部 | 「工作空间」在上；分割线在导航上方，导航与账户行之间留白且无线 | DOM 审计 |
| 菜单分级 | 归档为危险项；会话菜单无「迁移到工作空间」；归档弹窗确认钮为危险色 | 组件测试 |
| 迁移下线 | 内核端点 404、专属符号零残留；前端 IPC/preload/类型/文案零残留 | 内核守护测试＋零双轨门 |
| 图标字高 | 工作空间图标板高 ≤ 名称中文墨迹高 | 样式契约＋DOM 审计（canvas 量测） |
| toggle | 文字后方；默认 opacity 0；hover/focus 为 1；aria-expanded 正确 | 组件测试＋浏览器 |
| 输入框 | 未聚焦 1px 实线灰边；聚焦主色＋ring | 样式测试＋计算样式 |
| 回归 | 主计划输入区间隙、侧栏键盘、模型选择无回归 | client-check/client-ui-audit |
| 主计划 | 补充任务不改写主计划；哈希变化可归因为实施会话复选框更新 | shasum/git diff |

---

## 5. 官方依据

- [Ant Design X Conversations](https://x.ant.design/components/conversations-cn/)：`groupable.label` 支持自定义分组标题，`expandedKeys` 使用分组 key。
- [Ant Design X ThoughtChain](https://x.ant.design/components/thought-chain-cn/)：用于 Actions/Tools 调用链；支持 `content/footer/status/collapsible`，状态仅 `loading/success/error/abort`，不是通用 HITL 确认组件。
- [Ant Design X Sender](https://x.ant.design/components/sender-cn/)：提供 `colorBorderInput` 与语义化样式入口，未聚焦态应有输入边界。
