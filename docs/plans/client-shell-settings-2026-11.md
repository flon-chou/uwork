# 客户端外壳与设置中心 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 客户端外壳改为「底层主窗口＋上层内容卡」两层模型，设置中心靠左通栏并重排导航（「我的能力」「专家」入设置、「工作空间」页换成「归档」页），账户浮窗只留用户名、外观快捷与退出，侧栏与输入区按量测值对齐收紧。

**Architecture:** 纯界面与本地内核的小改动：外壳与对齐全部走既有 `--uw-*` 令牌与样式表；设置导航由 `SettingsNav` 单源驱动路由；会话归档在内核补三个本地接口；能力启停沿用既有云端偏好机制，只在列表补启用态与桥接。

**Tech Stack:** TypeScript + Electron + React + Ant Design + AntD X + vitest（客户端）；Python 3.12 + FastAPI + sqlite3（内核，仅会话归档与能力启用态）。

**Spec:** [../design/byok-and-experience-redesign-2026-11.md](../design/byok-and-experience-redesign-2026-11.md)（§6、§7、§9、§10、§12、§13）

## Global Constraints

- 设计文档 §2 裁定 7～15 条与 §3 非目标生效；本计划覆盖子项目 C、D、G、H。模型触发器样式与设置模型页由 [byok-custom-model-2026-11.md](byok-custom-model-2026-11.md) 负责，本计划不碰。
- 文档与代码注释一律中文；注释不写任务编号与过程叙事。
- 渲染层禁止导入 electron；间距、色彩只用 `--uw-*` 令牌，不新增硬编码色值（除 `client-ui.md` 已登记的令牌）。
- 内核：ruff（行宽 100）、mypy strict、单文件 ≤400 行；禁止导入官方私有模块。
- 提交信息 Conventional Commits，作用域小写，首行 ≤100 字符；禁止 `--no-verify`。
- 每个界面任务在浏览器（`pnpm dev`）里按「量测」步骤核对可视间隙，量测值以设计文档 §9、§10 为准。
- 文档禁用词零命中（`make guardrails`）。

---

## 文件结构

| 文件 | 职责 |
|---|---|
| `renderer/src/theme/recipes.css`、`components/shell.css` | 两层模型的底色与主卡（缝隙、描边、投影、圆角）；侧栏两条对齐线；设置容器靠左通栏 |
| `renderer/src/components/chat-composer.css`、`ChatComposer.tsx`、`WorkspacePicker.tsx`、`workspace.css` | 输入区内边距、工作空间选择器外置、发送钮正圆 |
| `renderer/src/components/AccountMenu.tsx`、`AppShell.tsx`、`authStore.ts`、`main/auth.ts`；云端 `auth` 登录响应 | 浮窗改版与用户名显示 |
| `renderer/src/components/SettingsNav.tsx`、`routes.ts`、`App.tsx`、`pages/Settings.tsx` | 设置导航重排与页面骨架 |
| `renderer/src/pages/settings/CapabilitiesPage.tsx`、`ExpertsPage.tsx`、`components/InstalledList.tsx` | 「我的能力」「专家」页与共用单列列表 |
| `renderer/src/pages/settings/MemoryPage.tsx`、`ArchivePage.tsx` | 记忆页空态；归档页 |
| `uwork_kernel/spaces_router.py`、`installer_api.py`；`main/workspace.ts`、`capabilities.ts`、`preload/index.ts` | 会话归档接口；能力启用态 |
| `renderer/src/components/SessionTree.tsx`、`components/SpaceMetaDialog.tsx` | 侧栏空间节点操作 |

---

## 泳道顺序

T0 → T1 → T2 可并行于 T3 → T4；T5 之后依次 T6、T7、T8、T9。T1 是全局令牌改动，先于其它界面任务合入。与 [byok-custom-model-2026-11.md](byok-custom-model-2026-11.md) 同文件的改动有先后：T4（`chat-composer.css`、`ChatComposer.tsx`）在该计划 T20 合入后再做；T5（`SettingsNav.tsx` 模型页描述）在该计划 T18 合入后再做。

### Task 0: 登记回写

**Files:**
- Modify: `docs/design/client.md`（新增 US-CLI-94～99）
- Modify: `docs/design/client-ui.md`（§2、§5、§7、§10）
- Modify: `docs/design/software-design.md`（内核端点登记处）
- Modify: `docs/design/README.md`（故事数）

- [ ] **Step 1: 写故事**

`client.md` 新增 §3.17「设置中心与外壳（US-CLI-94～99，2026-11-28）」：
   - US-CLI-94 设置中心导航与版式：Given 打开设置，When 浏览导航，Then 分组为 偏好（外观、模型）｜集成（我的能力、专家）｜工作空间（记忆、归档）｜应用（数据与迁移、关于与更新），内容靠左通栏；「我的能力」「专家」各自成页，行尾开关启停下一轮生效。
   - US-CLI-95 归档页：Given 存在已归档的工作空间或任务，When 打开「归档」，Then 两组分别列出并可「恢复」；恢复后侧栏重新出现。
   - US-CLI-96 侧栏空间操作：Given 侧栏有空间节点，When 点「…」，Then 可重命名、改图标与颜色、管理文件夹、归档（默认空间可转普通空间）；分组标题行「+」新建；会话行「…」可归档。
   - US-CLI-97 账户浮窗与侧栏对齐：Given 点击侧栏底部账户，When 浮窗展开，Then 显示用户名、邮箱、外观三档与退出登录，不含账号 ID 与数据根；侧栏所有行的图标左缘与文字左缘分别对齐于两条线。
   - US-CLI-98 对话输入区：Given 对话页，When 查看输入卡，Then 顶边到首行文字 ≤12、左边到首字 ≤10、工具条到底边 ≤8、发送钮到右边 ≤8；工作空间选择器位于输入卡下方外侧；发送钮为 32 正圆。
   - US-CLI-99 外壳分层：Given 任意页面，When 查看侧栏与内容区，Then 主卡四周缝隙一致为 8 且露出的是侧栏底色，主卡有柔和投影；暗色主题同样成立。

- [ ] **Step 2: 回写 UI 设计**

`client-ui.md`：§2 应用外壳改写为两层模型（底色、缝隙 8、主卡圆角 16、投影 `--uw-shadow-md`、卡内卡片同底色靠描边与投影、凹陷元素用中间色）；§5 输入区规格改写（内边距上下 8 左右 10、Sender 内层归零、工作空间选择器外置、发送钮 32 正圆禁用灰启用主色）；§5 增补设置中心版式与导航；§7 圆角单源改为「控件 6／面 10／窗口主卡与悬浮输入卡 16／胶囊 999」；§10 验收判据增补对应条目。

- [ ] **Step 3: 登记内核接口**

`software-design.md` 内核端点登记处：`GET /v1/sessions/archived`、`POST /v1/sessions/{session_id}/archive`、`POST /v1/sessions/{session_id}/unarchive`（软标记 `archived_at`，置空即恢复）；`GET /v1/capabilities` 行新增 `enabled` 字段（来源：云端偏好 `enabled_capability_ids` 的本地缓存）。

- [ ] **Step 4: 护栏与提交**

Run: `make guardrails`
Expected: 全部通过。

```bash
git add docs/design
git commit -m "docs(design): 登记设置中心与外壳整改口径"
```

### Task 1: 外壳两层模型

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/theme/recipes.css:6-16`
- Modify: `uwork-client/frontend/src/renderer/src/components/shell.css:621-646`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/AppShell.test.tsx`（追加一个样式断言用例）

- [ ] **Step 1: 写失败测试**

```tsx
it("主卡带分层类，底色与主卡底色来自两个不同令牌", () => {
  const { container } = renderShell();
  const main = container.querySelector(".uw-main");
  expect(main).not.toBeNull();
  const shell = getComputedStyle(container.querySelector(".uw-shell") as HTMLElement);
  const card = getComputedStyle(main as HTMLElement);
  expect(shell.backgroundColor).not.toBe(card.backgroundColor);
});
```

`renderShell` 为该文件既有的渲染辅助（含路由与状态夹具）。vitest＋jsdom 能解析 `getComputedStyle` 的内联与样式表色值；若该文件既有用例未加载样式表，改为断言类名存在（`.uw-recipe-shell` 与 `.uw-main.uw-recipe-canvas`）并在浏览器量测步骤里核对色值。

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/AppShell.test.tsx`
Expected: FAIL，底色相同。

- [ ] **Step 3: 实现**

`recipes.css`：

```css
.uw-recipe-shell {
  background: var(--uw-bg-sidebar);
}

.uw-recipe-nav {
  background: var(--uw-bg-sidebar);
}

.uw-recipe-canvas {
  background: var(--uw-ambient-field) var(--uw-bg-container) fixed;
}
```

`shell.css` 的 `.uw-main`：

```css
.uw-main {
  flex: 1;
  min-width: 0;
  margin: 8px;
  border: 1px solid var(--uw-border-subtle);
  border-radius: var(--uw-radius-xl);
  box-shadow: var(--uw-shadow-md);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
```

`.uw-page-inner-narrow` 改为靠左通栏（设置页使用）：

```css
.uw-page-inner-narrow {
  max-width: 1080px;
  margin: 0;
}
```

注释同步：文件首行「锚色侧栏＋环露主卡」改为「两层模型：底层主窗口铺侧栏底色，上层内容卡浮于其上」。

- [ ] **Step 4: 浏览器量测**

Run: `cd uwork-client/frontend && pnpm dev`
逐项核对（浅色与深色各一遍）：主卡四边到窗口内缘均为 8；缝隙色等于侧栏底色（浅色 `#e7e2d8`，深色 `#1d231c`）；主卡底色为容器色（浅色 `#f8f6ef`，深色 `#2b332a`）；输入卡与内容卡同底色且可见 1px 描边；设置页、对话页、知识库页无底色断层。

- [ ] **Step 5: 确认通过并提交**

Run: 同 Step 2
Expected: PASS

```bash
git add uwork-client/frontend/src/renderer/src/theme/recipes.css uwork-client/frontend/src/renderer/src/components/shell.css uwork-client/frontend/src/renderer/src/components/__tests__/AppShell.test.tsx
git commit -m "feat(client-ui): 外壳改为底层主窗口与上层内容卡两层模型"
```

### Task 2: 侧栏两条对齐线

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/components/shell.css:53-156,372-445`
- Modify: `uwork-client/frontend/src/renderer/src/components/SessionTree.tsx:104-121,209-227`
- Modify: `uwork-client/frontend/src/renderer/src/components/AppShell.tsx:119-127`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/SessionTree.test.tsx`（追加一个用例）

- [ ] **Step 1: 写失败测试**

```tsx
it("会话行预留图标位使标题落在文字线", () => {
  renderTree([{ session_id: "s1", name: "会话一", status: "idle", agent_id: "a1" }]);
  const slot = document.querySelector(".ant-conversations-item .uw-row-icon-slot");
  expect(slot).not.toBeNull();
});
```

`renderTree` 为该文件既有的渲染辅助；若会话行的 fixture 字段不同，以其为准。

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/SessionTree.test.tsx`
Expected: FAIL，没有图标位。

- [ ] **Step 3: 实现**

`shell.css` 改为统一两条线（图标线距侧栏左缘 12、文字线再进 24）：

```css
.uw-brand {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 12px 8px;
}
.uw-brand-mark {
  width: 16px;
  height: 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  background: var(--uw-gradient-avatar-seal);
  color: var(--uw-text-on-primary);
  font-size: 10px;
  font-weight: 700;
}
.uw-newchat {
  margin: 0 4px 8px;
  padding: 0 8px;
}
.uw-tree {
  padding: 0 4px 4px;
}
.uw-nav {
  padding: 8px 4px 0;
}
.uw-nav-item {
  padding: 7px 8px;
}
.uw-side-foot {
  padding: 10px 4px;
}
.uw-account-trigger {
  padding: 4px 8px;
}
```

`.uw-settings-nav` 与 `.uw-settings-nav-group-label` 同步：`padding: 0 4px 8px` 与 `padding: 0 8px 4px`。`.uw-nav-icon` 固定 `width: 16px; justify-content: center;`。

`AppShell.tsx`：标题行加品牌图标 `<span className="uw-brand-mark" aria-hidden="true">U</span><span className="uw-brand-name">UWork</span>`。

`SessionTree.tsx`：会话行加图标位 `icon: <span className="uw-row-icon-slot" aria-hidden="true" />`（`.uw-row-icon-slot { width: 16px; height: 16px; display: inline-flex; }` 放进 `shell.css`）；`Conversations` 的 `styles.item.paddingInlineStart` 改为 8；分组标题样式 `.ant-conversations-group-title` 的左右内边距改为 8。折叠箭头改为共享细箭头：`groupable.label` 渲染 `<button type="button" aria-expanded=...><IconChevronDown /> 或 <IconChevronRight />{name}</button>`（箭头取自仓库现有的共享细箭头组件；`AppShell` 的折叠按钮仍用原箭头），并用样式隐藏组件自带的展开图标（类名在浏览器检视后写入 `shell.css`，选择器以 `.ant-conversations-group` 前缀）。

- [ ] **Step 4: 浏览器量测**

Run: `pnpm dev`。用元素检视核对：标题图标、新会话加号、分组标题箭头、空间图标、底部导航图标、头像的左缘同为距侧栏左缘 12；新会话文字、空间名、会话标题、导航文字左缘同为 36；设置导航同理。

- [ ] **Step 5: 确认通过并提交**

Run: 同 Step 2
Expected: PASS

```bash
git add uwork-client/frontend/src/renderer/src/components
git commit -m "feat(client-ui): 侧栏统一图标线与文字线对齐"
```

### Task 3: 账户浮窗与用户名

**Files:**
- Modify: `uwork-server/src/main/java/com/uwork/server/auth/`（登录与会话恢复响应 DTO 及其装配处）
- Modify: `uwork-client/frontend/src/main/auth.ts`、`main/auth-session-store.ts`、`renderer/src/authStore.ts:5-10`
- Modify: `uwork-client/frontend/src/renderer/src/components/AccountMenu.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/shell.css:482-515`
- Test: `renderer/src/components/__tests__/AccountMenu.test.tsx`（改写）、`main/__tests__/auth-session.test.ts`（追加）

- [ ] **Step 1: 写失败测试**

`AccountMenu.test.tsx` 改写为：

```tsx
it("浮窗只显示用户名、邮箱、外观三档、我的组织与退出登录", async () => {
  renderMenu({ email: "flonchou@163.com", accountId: "t35mr2rnnqxc", displayName: "冯工", hasOrg: true });
  await userEvent.click(screen.getByRole("button", { name: "账户菜单" }));
  expect(screen.getByText("冯工")).toBeInTheDocument();
  expect(screen.getByText("flonchou@163.com")).toBeInTheDocument();
  expect(screen.queryByText(/账号 ID/)).toBeNull();
  expect(screen.queryByText(/数据根/)).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "我的能力" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "设置" })).toBeNull();
  expect(screen.getByRole("menuitem", { name: "我的组织" })).toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "退出登录" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("radio", { name: "深色" }));
  expect(appearanceStore.get()).toBe("dark");
});

it("触发行显示用户名，缺省回落邮箱", () => {
  const { container } = renderMenu({ email: "a@b.c", accountId: "x", displayName: "冯工", hasOrg: false });
  expect(container.querySelector(".uw-account-name")).toHaveTextContent("冯工");
});
```

`renderMenu` 为该文件既有的渲染辅助，新增 `displayName` 入参并包 `MemoryRouter`。

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/AccountMenu.test.tsx`
Expected: FAIL，浮窗仍含账号 ID。

- [ ] **Step 3: 登录态补 `display_name`**

云端：登录响应与会话恢复响应的 DTO 增 `display_name`（取 `AccountRepository.AccountRow.displayName`），接口登记回写 `software-design.md` §6 对应行。客户端主进程 `auth.ts`／`auth-session-store.ts`：会话对象增 `display_name?: string` 并随安全存储持久化；`authStore.ts` 的会话类型增 `displayName?: string`，`App.tsx:75` 恢复登录时写入。

- [ ] **Step 4: 实现浮窗**

`AccountMenu.tsx` 的 props 增 `displayName?: string`，`items` 改为：

```tsx
  const items = [
    {
      key: "account", type: "group" as const, label: (
        <div className="uw-account-info">
          <Typography.Text strong>{displayName || email}</Typography.Text>
          {displayName && <Typography.Text type="secondary">{email}</Typography.Text>}
          <Segmented size="small" block aria-label="外观" value={appearance}
            onChange={(next) => appearanceStore.set(next as AppearanceMode)}
            options={[{ label: "浅色", value: "light" }, { label: "深色", value: "dark" }, { label: "跟随系统", value: "system" }]} />
          {memoryOnly && <Typography.Text type="warning">仅本次登录有效，退出后需重新登录。</Typography.Text>}
        </div>
      ),
    },
    ...(hasOrg ? [{ key: "org", icon: <BankOutlined />, label: "我的组织", onClick: () => navigate("/organization") }] : []),
    { key: "logout", icon: <LogoutOutlined />, danger: true, label: "退出登录", onClick: () => setLogoutOpen(true) },
  ];
```

`const appearance = useAppearanceMode();` 触发行：`<span className="uw-account-name">{displayName || email}</span>`（样式类沿用 `.uw-account-email` 的字号与省略规则，类名改为 `.uw-account-name`）。移除 `useDataRoot`、`accountId`、`AppstoreOutlined`、`SettingOutlined` 的使用。`AppShell.tsx` 传入 `displayName`。`.uw-account-info` 增 `gap: 8px`，分段控件上下各留 4。

- [ ] **Step 5: 确认通过并提交**

Run: `make client-check && make cloud-test`
Expected: PASS

```bash
git add uwork-server/src/main/java/com/uwork/server/auth uwork-client/frontend/src docs/design/software-design.md
git commit -m "feat(client): 账户浮窗改为用户名、外观快捷与退出登录"
```

### Task 4: 对话输入区

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/components/chat-composer.css`
- Modify: `uwork-client/frontend/src/renderer/src/components/ChatComposer.tsx:53-103`
- Modify: `uwork-client/frontend/src/renderer/src/components/WorkspacePicker.tsx:113-116,252-268`
- Modify: `uwork-client/frontend/src/renderer/src/components/workspace.css`（`.uw-ws-chip`）
- Test: `renderer/src/components/__tests__/ChatComposer.test.tsx`（追加）

- [ ] **Step 1: 写失败测试**

```tsx
it("工作空间选择器在输入卡外侧下方，发送钮为正圆类", () => {
  const { container } = renderComposer();
  const shell = container.querySelector(".uw-composer-shell") as HTMLElement;
  const below = container.querySelector(".uw-composer-below") as HTMLElement;
  expect(below).not.toBeNull();
  expect(shell.contains(below.querySelector(".uw-ws-chip"))).toBe(false);
  expect(container.querySelector(".uw-composer-send.is-round")).not.toBeNull();
  expect(screen.getByText("选择工作空间")).toBeInTheDocument();
});
```

`renderComposer` 为该文件既有的渲染辅助。

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/ChatComposer.test.tsx`
Expected: FAIL，选择器仍在卡内。

- [ ] **Step 3: 实现**

`ChatComposer.tsx`：`uw-composer-toolbar` 里移除 `WorkspacePicker`，在 `uw-composer-shell` 之后、`uw-chat-composer` 内加：

```tsx
      <div className="uw-composer-below">
        <WorkspacePicker spaces={spaces} value={spaceId} onChange={onSpaceChange}
          onRenamed={onSpacesChanged} onCreated={onSpacesChanged} disabled={spaceLocked}
          loading={spacesLoading} loadError={spacesLoadError} onRetry={onSpacesRetry} />
      </div>
```

发送钮类名加 `is-round`：`className="uw-composer-send is-round"`（两处：发送与停止）。`WorkspacePicker.tsx`：未选择文案「不指定工作空间」改为「选择工作空间」；删除 `manage` 函数与「在设置中管理」菜单项。

`chat-composer.css`：

```css
.uw-composer-shell {
  width: min(860px, 100%);
  margin: 0 auto;
  padding: 8px 10px;
  border: 1px solid var(--uw-border-subtle);
  border-radius: var(--uw-radius-xl);
  background: var(--uw-bg-container);
  box-shadow: var(--uw-shadow-sm);
}
.uw-composer-shell .ant-sender-content,
.uw-composer-shell .ant-sender-content textarea {
  padding: 0;
}
.uw-composer-toolbar {
  margin-top: 4px;
}
.uw-composer-send.is-round {
  width: 32px;
  height: 32px;
  padding: 0;
  border-radius: 50%;
}
.uw-composer-send.is-round:disabled {
  background: var(--uw-text-quaternary);
  color: var(--uw-text-on-primary);
  opacity: 1;
}
.uw-composer-below {
  width: min(860px, 100%);
  margin: 6px auto 0;
  display: flex;
  align-items: center;
  gap: 8px;
}
```

`workspace.css` 的 `.uw-ws-chip` 改为裸样式：

```css
.uw-ws-chip {
  height: 28px;
  padding: 0 6px;
  border: none;
  background: transparent;
  color: var(--uw-text-secondary);
  font-size: var(--uw-text-sm);
}
.uw-ws-chip:hover {
  color: var(--uw-text-primary);
}
```

- [ ] **Step 4: 浏览器量测**

Run: `pnpm dev`。对话页量测：输入卡顶边到首行文字 ≤12、左边到首字 ≤10、工具条到底边 ≤8、发送钮到右边 ≤8；发送钮 32 正圆，禁用灰、可发送主色；「选择工作空间」在卡下方外侧靠左。达不到则继续压缩 `Sender` 内容区与文本域的内边距（在元素检视里定位实际生效的规则）。

- [ ] **Step 5: 确认通过并提交**

Run: 同 Step 2
Expected: PASS

```bash
git add uwork-client/frontend/src/renderer/src/components
git commit -m "feat(client-ui): 输入区内边距收紧并外置工作空间选择器"
```

### Task 5: 设置中心导航与版式

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/components/SettingsNav.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/routes.ts:20-26`
- Modify: `uwork-client/frontend/src/renderer/src/App.tsx:110-131`
- Modify: `uwork-client/frontend/src/renderer/src/pages/Settings.tsx`
- Delete: `renderer/src/pages/settings/WorkspacesPage.tsx`、`pages/MyCapabilities.tsx`、`components/__tests__/MyCapabilities.test.tsx`
- Test: `renderer/src/components/__tests__/SettingsNav.test.tsx`（改写）、`pages/__tests__/Settings.test.tsx`

- [ ] **Step 1: 写失败测试**

```tsx
it("设置导航四组九项且不含工作空间页", () => {
  renderNav();
  const groups = screen.getAllByTestId("settings-group-label").map((node) => node.textContent);
  expect(groups).toEqual(["偏好", "集成", "工作空间", "应用"]);
  expect(screen.getByRole("link", { name: "我的能力" })).toHaveAttribute("href", "/settings/capabilities");
  expect(screen.getByRole("link", { name: "专家" })).toHaveAttribute("href", "/settings/experts");
  expect(screen.getByRole("link", { name: "归档" })).toHaveAttribute("href", "/settings/archive");
  expect(screen.queryByRole("link", { name: "工作空间" })).toBeNull();
});
```

`renderNav` 为该文件既有的渲染辅助（包 `MemoryRouter`）；分组标题元素加 `data-testid="settings-group-label"`。

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/SettingsNav.test.tsx`
Expected: FAIL，分组仍为三组。

- [ ] **Step 3: 实现**

`SettingsNav.tsx`：

```tsx
export type SettingsIcon = "skin" | "robot" | "database" | "inbox" | "appstore" | "team" | "cloud" | "info";
export type SettingsGroup = "偏好" | "集成" | "工作空间" | "应用";
export type SettingsSectionId =
  | "appearance" | "models" | "capabilities" | "experts" | "memory" | "archive" | "data" | "about";

export const settingsSections = [
  { id: "appearance", label: "外观", icon: "skin", group: "偏好", description: "明度与界面外观，仅对本设备生效" },
  { id: "models", label: "模型", icon: "robot", group: "偏好", description: "平台模型与自定义模型；偏好在模型管理里调整" },
  { id: "capabilities", label: "我的能力", icon: "appstore", group: "集成", description: "管理本机已安装的插件、技能与连接器" },
  { id: "experts", label: "专家", icon: "team", group: "集成", description: "管理本机已安装的专家" },
  { id: "memory", label: "记忆", icon: "database", group: "工作空间", description: "按空间查看、删除与整理记忆" },
  { id: "archive", label: "归档", icon: "inbox", group: "工作空间", description: "查看与恢复已归档的工作空间和任务" },
  { id: "data", label: "数据与迁移", icon: "cloud", group: "应用", description: "导入旧版本能力" },
  { id: "about", label: "关于与更新", icon: "info", group: "应用", description: "版本与更新通道" },
] as const;
```

`ICONS` 增 `appstore: <AppstoreOutlined />`、`team: <TeamOutlined />`、`inbox: <InboxOutlined />`；`groups` 数组改为 `["偏好", "集成", "工作空间", "应用"]`；分组标题加 `data-testid="settings-group-label"`。

`routes.ts`：删 `/library`、`/settings/workspaces`，加 `/settings/capabilities`「我的能力」、`/settings/experts`「专家」、`/settings/archive`「归档」。`App.tsx` 路由映射同步。`Settings.tsx`：`section` 分支加三个页面；页头支持右侧动作区（`<div className="uw-page-head-actions">`，「我的能力」「专家」页放「市场」按钮跳 `/capabilities`、`/experts`）。`CapabilitiesPage`、`ExpertsPage`、`ArchivePage` 分别由 T6、T6、T8 创建；本任务先建三个最小页面组件（页内只有对应标题），并删除 `WorkspacesPage.tsx`、`MyCapabilities.tsx` 与其测试。`Capabilities` 相关旧入口（`Capabilities.tsx` 页头「我的能力」链接 `/library?type=capability`、`AccountMenu` 的 `/library`）改指 `/settings/capabilities`。

- [ ] **Step 4: 浏览器量测并确认通过**

Run: `pnpm dev`。设置各页：内容靠左，容器最宽 1080；页头标题与正文左缘对齐；分组标题与导航图标左缘对齐。
Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-client/frontend/src/renderer/src
git rm uwork-client/frontend/src/renderer/src/pages/settings/WorkspacesPage.tsx uwork-client/frontend/src/renderer/src/pages/MyCapabilities.tsx uwork-client/frontend/src/renderer/src/components/__tests__/MyCapabilities.test.tsx
git commit -m "feat(client-ui): 设置中心靠左通栏并重排导航"
```

### Task 6: 「我的能力」与「专家」页

**Files:**
- Create: `uwork-client/frontend/src/renderer/src/components/InstalledList.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/settings/CapabilitiesPage.tsx`、`ExpertsPage.tsx`（替换占位）
- Modify: `uwork-client/backend/uwork_kernel/installer_api.py:186-189`、`uwork_kernel/app.py:283-290`
- Modify: `uwork-client/frontend/src/main/capabilities.ts`、`preload/index.ts`
- Delete: `renderer/src/components/InstalledCapabilitiesPanel.tsx`、`InstalledExpertsPanel.tsx`
- Test: `renderer/src/pages/__tests__/Settings.test.tsx`（追加）、`uwork-client/backend/tests/test_capability_assembly.py`（追加）

- [ ] **Step 1: 写失败测试（内核）**

```python
def test_capabilities_list_carries_enabled_flag(tmp_path, monkeypatch) -> None:
    """列表行的 enabled 取自本地偏好缓存（云端不可达时仍可读）。"""
```

用例正文照 `test_capability_assembly.py` 既有的运行时夹具：先经 `POST /v1/capabilities/{id}/disable`（请求头带 `x-uwork-cloud-token`，`pref_put` 用该文件的假函数）停用一个已安装能力，再 `GET /v1/capabilities` 断言该行 `"enabled" is False`，其余行 `True`。

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/backend && uv run pytest -q tests/test_capability_assembly.py -k enabled`
Expected: FAIL，行里没有 `enabled`。

- [ ] **Step 3: 内核列表补启用态与桥接**

`installer_api.py` 的列表端点：`build_installer_router` 增参 `enabled_ids: Callable[[], list[str]]`，每行加 `"enabled": row["capability_id"] in set(enabled_ids())`。`app.py` 把现有 `AssemblyInput(data_root, account_dir)`（`skill_paths` 装配处已构造一次）提升为局部变量 `assembly_input`，两处复用：`skill_paths = [...AssemblyInput...]` 改用 `assembly_input.build()`，`build_installer_router(..., enabled_ids=assembly_input.enabled_ids)`。

主进程 `capabilities.ts` 增加 `setEnabled(id: string, enabled: boolean)`：向内核 `POST /v1/capabilities/{id}/enable|disable` 发空体，并带 `x-uwork-cloud-token: <当前登录令牌>`（取法照 `settings-ipc.ts` 的 `currentBearerToken()`）。`preload/index.ts` 的 `capabilities` 增 `setEnabled`；`api.ts` 的 `window.uwork` 类型同步。

- [ ] **Step 4: 写失败测试（界面）并实现**

`Settings.test.tsx` 追加：

```tsx
it("我的能力页按类型分段，行尾开关调用启停", async () => {
  stubCapabilities([{ capability_id: "c1", kind: "skill", display_name: "技能一", version: "1.0.0", enabled: true, origin: "marketplace" }]);
  renderSettings("capabilities");
  expect(await screen.findByText("技能一")).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: /技能/ })).toHaveTextContent("技能 1");
  await userEvent.click(screen.getByRole("switch", { name: "启用 技能一" }));
  expect(capabilitiesStub.setEnabled).toHaveBeenCalledWith("c1", false);
});

it("专家页行尾开关停用后保留条目", async () => {
  stubExperts([{ expert_id: "e1", name: "专家一", status: "enabled" }]);
  renderSettings("experts");
  await userEvent.click(await screen.findByRole("switch", { name: "启用 专家一" }));
  expect(expertsStub.uninstall).toHaveBeenCalledWith("e1", false);
});
```

`InstalledList.tsx`：

```tsx
export interface InstalledListItem {
  key: string;
  title: string;
  description?: string;
  enabled?: boolean;
  icon?: ReactNode;
}

export function InstalledList({ items, onToggle, actionsFor }: {
  items: InstalledListItem[];
  onToggle?: (item: InstalledListItem, enabled: boolean) => void;
  actionsFor: (item: InstalledListItem) => MenuProps["items"];
}) {
  return (
    <div className="uw-installed-list" role="list">
      {items.map((item) => (
        <div key={item.key} role="listitem" className="uw-model-row">
          <span className="uw-model-row-icon" aria-hidden="true">{item.icon ?? <AppstoreOutlined />}</span>
          <div className="uw-model-row-main">
            <span className="uw-model-row-name">{item.title}</span>
            {item.description && <Typography.Text type="secondary" ellipsis>{item.description}</Typography.Text>}
          </div>
          {onToggle && item.enabled !== undefined && (
            <Switch size="small" aria-label={`启用 ${item.title}`} checked={item.enabled}
              onChange={(enabled) => onToggle(item, enabled)} />
          )}
          <Dropdown trigger={["click"]} menu={{ items: actionsFor(item) }}>
            <Button size="small" type="text" icon={<EllipsisOutlined />} aria-label={`操作 ${item.title}`} />
          </Dropdown>
        </div>
      ))}
      {items.length === 0 && <Empty description="暂无内容" />}
    </div>
  );
}
```

`CapabilitiesPage.tsx`：`Segmented`「插件 N｜技能 N｜连接器 N」＋搜索框＋「+ 添加」（跳 `/capabilities`）＋页头「能力市场」；列表项来自 `useInstalledCapabilities`，`enabled` 取列表行的 `enabled`；开关调用 `window.uwork.capabilities.setEnabled` 后失效查询；「…」菜单＝详情（`DetailDrawer`）／卸载。`ExpertsPage.tsx`：同版式不分段；开关：开＝`window.uwork.experts.install(id)`，关＝`window.uwork.experts.uninstall(id, false)`；「…」＝详情／移除（`uninstall(id, true)`）。

- [ ] **Step 5: 确认通过并提交**

Run: `cd uwork-client/backend && uv run pytest -q tests/test_capability_assembly.py && make -C ../.. client-check`
Expected: PASS

```bash
git add uwork-client/frontend/src uwork-client/backend/uwork_kernel uwork-client/backend/tests
git rm uwork-client/frontend/src/renderer/src/components/InstalledCapabilitiesPanel.tsx uwork-client/frontend/src/renderer/src/components/InstalledExpertsPanel.tsx
git commit -m "feat(client): 我的能力与专家页改单列列表并接启停"
```

### Task 7: 记忆页空态与版式

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/pages/settings/MemoryPage.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/settings.css:40-62`
- Test: `renderer/src/pages/__tests__/Settings.test.tsx`（追加）

- [ ] **Step 1: 写失败测试**

```tsx
it("记忆页无空间时整页一个空态并可新建", async () => {
  stubWorkspaces([]);
  renderSettings("memory");
  expect(await screen.findByText("还没有工作空间")).toBeInTheDocument();
  expect(screen.queryByText("选择左侧空间，查看记忆")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "新建工作空间" }));
  expect(screen.getByText("新建工作空间", { selector: ".ant-modal-title" })).toBeInTheDocument();
});
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/__tests__/Settings.test.tsx -k 记忆页`
Expected: FAIL。

- [ ] **Step 3: 实现**

`MemoryPage.tsx`：`spaces.length === 0 && !isPending && error === null` 时返回 `<div className="uw-settings-empty"><Empty description="还没有工作空间"><Button type="primary" onClick={() => setCreateOpen(true)}>新建工作空间</Button></Empty><CreateWorkspaceModal open={createOpen} onCancel={() => setCreateOpen(false)} onCreated={() => { setCreateOpen(false); refetch(); }} /></div>`；右栏空态文案改为「该空间暂无记忆」（仅在已选中空间但无记忆时出现）；未选中且左栏有空间时自动选第一个（沿用现有逻辑）。

`settings.css`：`.uw-settings-split-side` 的底色改为 `var(--uw-bg-container)`（两栏同底色），分隔保留 1px `--uw-border-divider`；`.uw-settings-empty { display: grid; place-items: center; min-height: 320px; }`。

- [ ] **Step 4: 确认通过并提交**

Run: 同 Step 2
Expected: PASS

```bash
git add uwork-client/frontend/src/renderer/src/pages
git commit -m "fix(client-ui): 记忆页空态与两栏同底色"
```

### Task 8: 归档页与会话归档接口

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/spaces_router.py:95-135`
- Modify: `uwork-client/frontend/src/main/workspace.ts:100-110`
- Modify: `uwork-client/frontend/src/preload/index.ts`、`renderer/src/api.ts`
- Modify: `uwork-client/frontend/src/renderer/src/pages/settings/ArchivePage.tsx`（替换占位）
- Test: `uwork-client/backend/tests/test_session_archive.py`、`renderer/src/pages/__tests__/Settings.test.tsx`（追加）

**Interfaces:**
- Produces（内核）：`GET /v1/sessions/archived → {"archived": [{session_id, space_id, archived_at}]}`；`POST /v1/sessions/{session_id}/archive → 204`；`POST /v1/sessions/{session_id}/unarchive → 204`；`GET /v1/sessions/bindings` 不再返回已归档会话。
- Produces（preload）：`workspace.listArchived()`、`workspace.restore(id)`、`workspace.listArchivedSessions()`、`workspace.archiveSession(sessionId)`、`workspace.restoreSession(sessionId)`。

- [ ] **Step 1: 写失败测试（内核）**

```python
def test_session_archive_and_restore(tmp_path, monkeypatch) -> None:
    """归档置 archived_at、bindings 过滤、恢复置空。"""
```

用例正文照 `tests/test_spaces_router.py`（或同目录既有的空间路由测试）的夹具：建空间、建会话并绑定后，`POST /v1/sessions/{id}/archive` 得 204；`GET /v1/sessions/bindings` 不含该会话；`GET /v1/sessions/archived` 含该会话且带 `archived_at`；`POST .../unarchive` 得 204 后两处恢复原状。

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/backend && uv run pytest -q tests/test_session_archive.py`
Expected: FAIL，404。

- [ ] **Step 3: 内核实现**

`spaces_router.py` 在 `build_spaces_router` 内追加三个路由（`manager` 为该构造函数既有的空间管理器，给它的类补三个方法：`archive_session(session_id)`、`unarchive_session(session_id)`、`list_archived_sessions()`，SQL 为 `UPDATE business_space_session SET archived_at=? WHERE session_id=? AND archived_at IS NULL`、`UPDATE ... SET archived_at=NULL WHERE session_id=?`、`SELECT session_id, space_id, archived_at FROM business_space_session WHERE archived_at IS NOT NULL ORDER BY archived_at DESC`）；`bindings` 查询加 `AND archived_at IS NULL`。时间戳用 `datetime.now(timezone.utc).isoformat(timespec="seconds")`。

- [ ] **Step 4: 桥接与归档页**

`main/workspace.ts` 增加 IPC：`workspace:listArchived`（`GET /v1/spaces?archived=true`）、`workspace:restore`（`PATCH /v1/spaces/{id}`，体 `{archived: false}`）、`workspace:listArchivedSessions`、`workspace:archiveSession`、`workspace:restoreSession`；preload 与 `api.ts` 类型同步。

`ArchivePage.tsx`：

```tsx
export function ArchivePage() {
  const queryClient = useQueryClient();
  const archivedSpaces = useQuery({ queryKey: ["workspace", "archived"], queryFn: () => window.uwork.workspace.listArchived() });
  const archivedSessions = useQuery({ queryKey: ["workspace", "archived-sessions"], queryFn: () => window.uwork.workspace.listArchivedSessions() });
  const restoreSpace = useMutation({ mutationFn: (id: string) => window.uwork.workspace.restore(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["workspace"] }) });
  const restoreSession = useMutation({ mutationFn: (id: string) => window.uwork.workspace.restoreSession(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["workspace"] }) });
  return (
    <div className="uw-archive">
      <Section title="已归档的工作空间" empty="暂无已归档的工作空间">
        {archivedSpaces.data?.map((space) => (
          <div key={space.id} role="listitem" className="uw-model-row">
            <WorkspaceIcon icon={space.icon} color={space.color} />
            <div className="uw-model-row-main"><span className="uw-model-row-name">{space.name}</span></div>
            <Button size="small" onClick={() => restoreSpace.mutate(space.id)}>恢复</Button>
          </div>
        ))}
      </Section>
      <Section title="已归档的任务" empty="暂无已归档的任务">
        {archivedSessions.data?.map((row) => (
          <div key={row.session_id} role="listitem" className="uw-model-row">
            <div className="uw-model-row-main"><span className="uw-model-row-name">{row.name ?? row.session_id}</span>
              <Typography.Text type="secondary">{row.archived_at}</Typography.Text></div>
            <Button size="small" onClick={() => restoreSession.mutate(row.session_id)}>恢复</Button>
          </div>
        ))}
      </Section>
    </div>
  );
}
```

`Section` 为页内小组件（标题＋`role="list"` 容器＋空态文案）。归档任务行需要会话名：内核 `list_archived_sessions` 关联官方会话名不可行时，`GET /v1/sessions/archived` 返回 `session_id`，主进程用现有 `listSessions` 的官方会话列表补 `name`（照 `chat.ts` 的 `listSessions` 写法）。

侧栏排除已归档会话：`chat.ts` 的 `listSessions` 在合成前并行请求 `/v1/sessions/archived`，`composeSidebar` 入参增加 `archivedSessionIds: Set<string>`，按会话与空间两个分组过滤（「按会话」分组里的未绑定会话也要过滤）。`chat-sidebar.test.tsx` 的 `sp-arch` 夹具旁追加一个用例：已归档会话不出现在 `by_session` 与任何 `spaces[].sessions` 里。

会话归档是产品在本地绑定表上的软标记（官方会话接口只有创建与删除，没有归档）；官方若提供会话归档元数据，把 `archived_at` 的读写迁到官方字段即可，页面与桥接不变。

- [ ] **Step 5: 写界面用例、确认通过并提交**

`Settings.test.tsx` 追加「归档页两组各有恢复按钮，点击调用恢复」用例（`stubWorkspace({ listArchived: ..., restore: vi.fn() })`）。

Run: `cd uwork-client/backend && uv run pytest -q tests/test_session_archive.py && make -C ../.. kernel-lint client-check`
Expected: PASS

```bash
git add uwork-client/frontend/src uwork-client/backend/uwork_kernel uwork-client/backend/tests
git commit -m "feat(client): 归档页与会话归档接口"
```

### Task 9: 侧栏空间节点操作

**Files:**
- Create: `uwork-client/frontend/src/renderer/src/components/SpaceMetaDialog.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/SessionTree.tsx:123-207`
- Modify: `uwork-client/frontend/src/renderer/src/pages/settings/FolderPanel.tsx`（改为可嵌入抽屉的导出）
- Test: `renderer/src/components/__tests__/SessionTree.test.tsx`（追加）

- [ ] **Step 1: 写失败测试**

```tsx
it("空间节点菜单含图标与颜色、文件夹、归档，不含在设置中管理", async () => {
  renderTreeWithSpace({ space_id: "sp1", name: "空间一", sessions: [] });
  await userEvent.click(screen.getByRole("button", { name: "空间操作 空间一" }));
  expect(screen.getByRole("menuitem", { name: "重命名" })).toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "图标与颜色" })).toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "文件夹" })).toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "归档" })).toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: "在设置中管理" })).toBeNull();
});
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/SessionTree.test.tsx -k 空间节点`
Expected: FAIL。

- [ ] **Step 3: 实现**

`SpaceMetaDialog.tsx`：`Modal` 内复用 `WorkspaceMetaFields`（图标、颜色）与名称输入，保存调 `window.uwork.workspace.update(id, { name, icon, color })`。

`SessionTree.tsx`：把现在 `menu()` 里对空间返回的两项改为 `重命名`、`图标与颜色`（打开 `SpaceMetaDialog`）、`文件夹`（打开右侧 `Drawer`，内嵌 `FolderPanel`，`FolderPanel` 导出改为不依赖设置页路由参数、以 `space` prop 取数）、`归档`（`window.uwork.workspace.archive(id)`，二次确认文案「只归档空间，不删除磁盘文件。」）、默认空间加 `转为普通空间`（`window.uwork.workspace.convertDefault(id)`）。会话行的迁移菜单前加「归档」（`window.uwork.workspace.archiveSession(session_id)`）。分组标题行：`groupable.label` 渲染的按钮右侧加「+」（仅「自定义空间」组显示），点击打开 `CreateWorkspaceModal`。操作后统一 `invalidateSidebar(queryClient)`。

- [ ] **Step 4: 浏览器走查并确认通过**

Run: `pnpm dev`。侧栏：「自定义空间」标题行右侧「+」可新建；空间「…」四项均可用；归档后节点消失，设置 → 归档页出现且可恢复。
Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-client/frontend/src/renderer/src/components uwork-client/frontend/src/renderer/src/pages/settings/FolderPanel.tsx
git commit -m "feat(client): 侧栏空间节点承接图标颜色、文件夹与归档"
```

---

## 自检（规格覆盖）

| 设计文档条目 | 任务 |
|---|---|
| §6 设置布局靠左通栏、导航重排、删工作空间页与 `/library` | T1（容器）、T5 |
| §6 我的能力页、专家页与开关 | T6 |
| §6 记忆页 | T7 |
| §6 归档页与内核接口 | T8 |
| §6 侧栏空间操作 | T9 |
| §7 账户浮窗、用户名、两条对齐线 | T2、T3 |
| §9 输入区内边距、选择器外置、发送钮 | T4（触发器样式见计划 1 T20） |
| §10 外壳两层模型 | T1 |
| §12 登记回写 | T0 |

## 收口门

Run: `make check`
Expected: 退出码 0（本计划含内核改动，须过内核测试与静态检查；客户端类型检查与组件测试全绿）。

## 人工验收

1. 真实 Electron：浅色与深色主题下逐页走查（对话、设置八页、知识库、能力市场、专家、组织），无底色断层、无对比度不足。
2. 归档一个含会话的空间与一个单独会话，重启客户端后归档页仍可恢复。
3. 「我的能力」停用一个技能后发一轮对话，确认该技能未装配；再启用恢复。
