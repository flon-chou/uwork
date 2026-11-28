# 控制台菜单与系统设置页 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 平台运营端侧栏菜单改为「运营概览」顶级项加供给／模型／运营／系统四个短组，分组标题与菜单项左对齐不再缩进；「系统配置」改名「系统设置」，单入口、页内左侧分节、每节三段式版式（状态摘要、设置卡片、底部操作条）。

**Architecture:** 纯 `uwork-console` 前端改动：菜单结构由 `AdminLayout.tsx` 的 `PLATFORM_NAV` 单源驱动，对齐用一处样式覆盖 AntD Menu 的分组标题与项内边距；系统设置页换成「壳＋两个分节」三路由，接口与数据模型不变。

**Tech Stack:** TypeScript + React + Vite + Ant Design 6 + vitest（uwork-console）。

**Spec:** [../design/byok-and-experience-redesign-2026-11.md](../design/byok-and-experience-redesign-2026-11.md)（§8、§11、§12）

## Global Constraints

- 设计文档 §2 裁定 11、12 生效；本计划覆盖子项目 E、F，不碰企业端菜单分组与任何后端接口。
- 文档与代码注释一律中文；注释不写任务编号与过程叙事。
- 视觉只走现有主题令牌（`theme.useToken()` 与 antd cssVar），不新增 CSS 变量文件；浅色与深色主题同时校验。
- 旧路由 `/ops/collaboration*` 直接删除，不保留跳转兼容。
- 提交信息 Conventional Commits，作用域小写，首行 ≤100 字符；禁止 `--no-verify`。
- 门禁：`make console-check`；提交前以 `pnpm build` 复核产物不入库。

---

## 文件结构

| 文件 | 职责 |
|---|---|
| `uwork-console/src/layout/AdminLayout.tsx` | 菜单结构、对齐（Menu 官方 `styles`）、面包屑 |
| `uwork-console/src/App.tsx` | 路由改名与新增子路由 |
| `uwork-console/src/domains/platform/settings/SystemSettingsPage.tsx`（由 `collaboration/CollaborationConfigPage.tsx` 改名迁移） | 系统设置壳：左侧分节（AntD `Menu`）＋内容 |
| `uwork-console/src/domains/platform/authconfig/AuthConfigPage.tsx`、`platform/EmailConfigPage.tsx` | 两个分节的三段式版式（摘要＋`Card` 设置卡片＋底部操作条） |
| `uwork-console/src/domains/platform/settings/SaveBar.tsx`（新建） | 分节底部固定操作条（两页共用） |

---

## 泳道顺序

T0 → T1 → T2 → T3 → T4 → T5（线性；T3 与 T4 可并行）。

### Task 0: 登记回写

**Files:**
- Modify: `docs/design/console-ui.md`（§5.2、§5.5、§5.7、§7）
- Modify: `docs/design/platform.md`（登录配置与邮件服务故事里的页面名称）

- [ ] **Step 1: 回写 console-ui.md**

§5.2 标题改为「菜单信息架构（平台运营域：1 个顶级项＋4 组）」，平台运营域表改为：

| 分组 | 菜单项 → 路由 |
|---|---|
| （顶级项） | 运营概览 `/ops/overview`（域首页，`/ops` 重定向至此） |
| 供给 | 制品目录 `/ops/catalog`、专家定义 `/ops/experts` |
| 模型 | 模型渠道 `/ops/model/channels`、模型配置 `/ops/models`、套餐管理 `/ops/plan` |
| 运营 | 运营账号 `/ops/accounts`、对账看板 `/ops/reconcile`、模型不生效率 `/ops/ineffectiveness` |
| 系统 | 系统设置 `/ops/settings`（左侧分节：登录与注册 `/ops/settings/auth`、邮件服务 `/ops/settings/mail`）、智能体定义导入 `/ops/migration/experts`、组织迁入 `/ops/orgs/migration` |

并补一句对齐规则：「分组标题与菜单项图标共用同一条左线（内边距 12），分组内条目不再额外缩进；企业端菜单套用同一规则」。§5.7 标题改「系统设置域」，路由与页面名同步，并写入三段式版式（状态摘要、设置卡片两列栅格、分节底部固定操作条）。§5.5「配置」形态行同步为「左侧分节＋三段式」。

- [ ] **Step 2: 同步 platform.md**

把 US-PLT 登录配置与邮件服务故事正文里的「系统配置」「/ops/collaboration」改为「系统设置」「/ops/settings」。

- [ ] **Step 3: 护栏与提交**

Run: `make guardrails`
Expected: 全部通过。

```bash
git add docs/design
git commit -m "docs(design): 登记控制台菜单与系统设置口径"
```

### Task 1: 菜单重排与对齐

**Files:**
- Modify: `uwork-console/src/layout/AdminLayout.tsx:85-170,271-287`
- Modify: `uwork-console/src/App.tsx:68-88`
- Test: `uwork-console/src/__tests__/routing.test.tsx`（追加两个用例）

**Interfaces:**
- Produces: `export type NavNode = { group: string | null; icon: ReactElement; children: Array<{ label: string; path: string; icon: ReactElement }> }`；`PLATFORM_NAV: NavNode[]`；`export function flatMenuItems(nav: readonly NavNode[]): ItemType[]`（`group === null` 的节点不产生分组标题）；`export function breadcrumbTrail(pathname: string, nav: readonly NavNode[], domain: string): Array<{ title: string }>`。

- [ ] **Step 1: 写失败测试**

```tsx
import { PLATFORM_NAV, breadcrumbTrail, flatMenuItems } from "../layout/AdminLayout";

it("平台运营菜单为 1 个顶级项加 4 组，顺序固定", () => {
  expect(PLATFORM_NAV.map((node) => node.group)).toEqual([null, "供给", "模型", "运营", "系统"]);
  expect(PLATFORM_NAV[4].children.map((item) => item.label)).toEqual(["系统设置", "智能体定义导入", "组织迁入"]);
  const keys = flatMenuItems(PLATFORM_NAV).map((item) => (item && "key" in item ? String(item.key) : ""));
  expect(keys.slice(0, 4)).toEqual(["/ops/overview", "group-供给", "/ops/catalog", "/ops/experts"]);
});

it("面包屑对顶级项不输出分组层", () => {
  expect(breadcrumbTrail("/ops/overview", PLATFORM_NAV, "平台运营")).toEqual([
    { title: "平台运营" }, { title: "运营概览" },
  ]);
  expect(breadcrumbTrail("/ops/settings/mail", PLATFORM_NAV, "平台运营")).toEqual([
    { title: "平台运营" }, { title: "系统" }, { title: "邮件服务" },
  ]);
});
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-console && pnpm exec vitest run src/__tests__/routing.test.tsx`
Expected: FAIL，分组仍为 7 组。

- [ ] **Step 3: 实现**

`AdminLayout.tsx`：

```tsx
export type NavNode = {
  group: string | null;
  icon: ReactElement;
  children: Array<{ label: string; path: string; icon: ReactElement }>;
};

/** 平台运营域菜单 IA（console-ui §5.2）：运营概览为顶级项，其余按 供给／模型／运营／系统 四组。 */
export const PLATFORM_NAV: NavNode[] = [
  {
    group: null,
    icon: <DashboardOutlined />,
    children: [{ label: "运营概览", path: "/ops/overview", icon: <DashboardOutlined /> }],
  },
  {
    group: "供给",
    icon: <AppstoreOutlined />,
    children: [
      { label: "制品目录", path: "/ops/catalog", icon: <InboxOutlined /> },
      { label: "专家定义", path: "/ops/experts", icon: <BookOutlined /> },
    ],
  },
  {
    group: "模型",
    icon: <ApiOutlined />,
    children: [
      { label: "模型渠道", path: "/ops/model/channels", icon: <ApiOutlined /> },
      { label: "模型配置", path: "/ops/models", icon: <StarOutlined /> },
      { label: "套餐管理", path: "/ops/plan", icon: <BankOutlined /> },
    ],
  },
  {
    group: "运营",
    icon: <AuditOutlined />,
    children: [
      { label: "运营账号", path: "/ops/accounts", icon: <UserOutlined /> },
      { label: "对账看板", path: "/ops/reconcile", icon: <ReconciliationOutlined /> },
      { label: "模型不生效率", path: "/ops/ineffectiveness", icon: <ApiOutlined /> },
    ],
  },
  {
    group: "系统",
    icon: <SafetyOutlined />,
    children: [
      { label: "系统设置", path: "/ops/settings", icon: <SettingOutlined /> },
      { label: "智能体定义导入", path: "/ops/migration/experts", icon: <ImportOutlined /> },
      { label: "组织迁入", path: "/ops/orgs/migration", icon: <TeamOutlined /> },
    ],
  },
];
```

`ENTERPRISE_NAV` 的类型改为 `NavNode[]`（每个节点补 `group` 字段，值等于原 `group`），`enterpriseNavForRole` 逻辑不变。`flatMenuItems`：

```tsx
export function flatMenuItems(nav: readonly NavNode[]): ItemType[] {
  return nav.flatMap<ItemType>(node => [
    ...(node.group === null ? [] : [{ key: `group-${node.group}`, type: 'group' as const, label: node.group }]),
    ...node.children.map(item => ({ key: item.path, icon: item.icon, label: item.label })),
  ]);
}
```

`breadcrumbTrail`：

```tsx
function breadcrumbTrail(pathname: string, nav: readonly NavNode[], domain: string): Array<{ title: string }> {
  const hit = matchNavPath(pathname, nav);
  if (!hit) {
    return [{ title: domain }];
  }
  const normalizedPath = pathname.replace(/\/+$/, '');
  const pageTitle =
    normalizedPath === '/ops/settings/auth'
      ? '登录与注册'
      : normalizedPath === '/ops/settings/mail'
        ? '邮件服务'
        : hit.item.label;
  return [{ title: domain}, ...(hit.group.group ? [{ title: hit.group.group }] : []), { title: pageTitle }];
}
```

`matchNavPath` 的参数类型同步为 `readonly NavNode[]`。对齐用 Menu 的官方语义化样式（antd 6.7.1 源码里 `styles.itemTitle` 映射到分组标题元素），不新建样式文件、不覆盖 `.ant-menu-*` 内部类名：

```tsx
<Menu
  mode="inline"
  items={siderCollapsed ? flatMenuItems(nav).filter(item => item !== null && item.type !== 'group') : flatMenuItems(nav)}
  selectedKeys={selectedKeys}
  onClick={({ key }) => navigate(key)}
  style={{ borderInlineEnd: 'none' }}
  styles={{
    item: { paddingInline: 12, width: 'calc(100% - 8px)', marginInline: 4 },
    itemIcon: { minWidth: 16, fontSize: 16, marginInlineEnd: 8 },
    itemTitle: { paddingInline: 12, paddingBlock: '10px 4px', fontSize: 12, color: token.colorTextTertiary },
  }}
/>
```

分组内条目不再额外缩进由 `item.paddingInline` 统一承担（覆盖默认 `inlineIndent` 带来的 24）；分组标题与条目图标左缘同线。

`App.tsx`：`/ops/collaboration/*` 改为 `/ops/settings/*`，元素改为 `SystemSettingsPage`（T2 建好后替换；本任务先把路由指向现有 `CollaborationConfigPage` 并改路径）。

- [ ] **Step 4: 浏览器核对**

Run: `cd uwork-console && pnpm dev`。平台运营入口（按仓内 README 的运营账号登录方式）：菜单顺序为 运营概览、供给（2）、模型（3）、运营（3）、系统（3）；分组标题文字左缘与各项图标左缘同线，项之间无额外缩进；折叠态只留图标；浅色与深色各看一遍。

- [ ] **Step 5: 确认通过并提交**

Run: `make console-check`
Expected: PASS

```bash
git add uwork-console/src/layout uwork-console/src/App.tsx uwork-console/src/__tests__/routing.test.tsx
git commit -m "feat(console): 运营端菜单改为顶级项加四组并统一左对齐"
```

### Task 2: 系统设置壳

**Files:**
- Create: `uwork-console/src/domains/platform/settings/SystemSettingsPage.tsx`
- Create: `uwork-console/src/domains/platform/settings/SaveBar.tsx`
- Delete: `uwork-console/src/domains/platform/collaboration/CollaborationConfigPage.tsx`
- Modify: `uwork-console/src/App.tsx`
- Test: `uwork-console/src/__tests__/routing.test.tsx`（追加一个用例）

**Interfaces:**
- Produces: `SaveBar({ dirty, saving, onSave, onReset })`（分节底部固定操作条：左侧未保存提示，右侧「重置」「保存」）。分节设置卡片直接用 AntD `Card`，不自造容器。

- [ ] **Step 1: 写失败测试**

```tsx
it("系统设置页有左侧分节，默认进入登录与注册", async () => {
  renderOpsAt("/ops/settings");
  expect(await screen.findByRole("heading", { name: "系统设置" })).toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "登录与注册" })).toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "邮件服务" })).toBeInTheDocument();
  expect(window.location.pathname).toBe("/ops/settings/auth");
});

it("保存条在无改动时禁用保存", () => {
  render(<SaveBar dirty={false} saving={false} onSave={() => {}} onReset={() => {}} />);
  expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  expect(screen.getByText("所有更改已保存")).toBeInTheDocument();
});
```

`renderOpsAt` 为该测试文件既有的运营入口渲染辅助（带令牌与路由）。

- [ ] **Step 2: 确认失败**

Run: `cd uwork-console && pnpm exec vitest run src/__tests__/routing.test.tsx`
Expected: FAIL，找不到「系统设置」标题。

- [ ] **Step 3: 实现**

`SaveBar.tsx`：

```tsx
export function SaveBar({ dirty, saving, onSave, onReset }: {
  dirty: boolean; saving: boolean; onSave: () => void; onReset: () => void;
}) {
  const { token } = theme.useToken();
  return (
    <div style={{
      position: "sticky", bottom: 0, display: "flex", alignItems: "center",
      justifyContent: "space-between", gap: token.margin, marginTop: token.marginMD,
      padding: `${token.paddingSM}px ${token.paddingLG}px`,
      background: token.colorBgElevated, borderRadius: token.borderRadiusLG,
      boxShadow: token.boxShadowSecondary,
    }}>
      <Typography.Text type="secondary">
        {dirty ? "有未保存的更改" : "所有更改已保存"}
      </Typography.Text>
      <Space>
        <Button onClick={onReset} disabled={!dirty || saving}>重置</Button>
        <Button type="primary" onClick={onSave} disabled={!dirty} loading={saving}>保存</Button>
      </Space>
    </div>
  );
}
```

`SystemSettingsPage.tsx`（替代 `CollaborationConfigPage.tsx`，文件迁移后删除旧文件）：

```tsx
export default function SystemSettingsPage() {
  const { token } = theme.useToken();
  const location = useLocation();
  const navigate = useNavigate();
  const sections = [
    { label: "登录与注册", path: "/ops/settings/auth" },
    { label: "邮件服务", path: "/ops/settings/mail" },
  ];
  return (
    <div>
      <PageHeader title="系统设置" description="登录注册与平台服务的配置" />
      <Row gutter={[token.marginLG, 0]} wrap={false}>
        <Col flex="0 0 200px">
          <nav aria-label="系统设置分节" style={{ position: "sticky", top: 0 }}>
            <Menu
              mode="inline"
              selectedKeys={[location.pathname]}
              onClick={({ key }) => navigate(key)}
              style={{ background: "transparent" }}
              items={sections.map((section) => ({ key: section.path, label: section.label }))}
            />
          </nav>
        </Col>
        <Col flex="auto" style={{ minWidth: 0 }}>
          <Outlet />
        </Col>
      </Row>
    </div>
  );
}
```

分节导航用 AntD `Menu`（纵向单层，选中态随 URL），不自造导航样式。窄屏（`max-width: 900px`）降级：`Row` 改为纵向，分节导航改用 `Segmented`（与改造前的窄屏做法一致）。

`App.tsx` 路由：

```tsx
<Route path="/ops/settings" element={<SystemSettingsPage />}>
  <Route index element={<Navigate to="/ops/settings/auth" replace />} />
  <Route path="auth" element={<AuthConfigPage />} />
  <Route path="mail" element={<EmailConfigPage />} />
</Route>
```

- [ ] **Step 4: 确认通过并提交**

Run: 同 Step 2
Expected: PASS

```bash
git add uwork-console/src
git rm uwork-console/src/domains/platform/collaboration/CollaborationConfigPage.tsx
git commit -m "feat(console): 系统设置单入口与左侧分节"
```

### Task 3: 登录与注册分节三段式

**Files:**
- Modify: `uwork-console/src/domains/platform/authconfig/AuthConfigPage.tsx`
- Test: `uwork-console/src/__tests__/authconfig.test.tsx`（若无同名测试则新建，夹具照既有页面测试）

- [ ] **Step 1: 写失败测试**

```tsx
it("登录与注册页由摘要、三张设置卡片与保存条组成", async () => {
  renderOpsAt("/ops/settings/auth");
  for (const title of ["登录方式", "注册规则", "登录页"]) {
    expect(await screen.findByText(title)).toBeInTheDocument();
  }
  expect(screen.getByText("所有更改已保存")).toBeInTheDocument();
});
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-console && pnpm exec vitest run src/__tests__/authconfig.test.tsx`
Expected: FAIL，仍是 h2＋分区＋分隔线结构。

- [ ] **Step 3: 实现**

`AuthConfigPage.tsx` 改为：

```tsx
export default function AuthConfigPage() {
  const { token } = theme.useToken();
  const { form, summary, dirty, saving, save, reset } = useAuthConfigForm();
  return (
    <Form form={form} layout="vertical" onValuesChange={markDirty}>
      <Row gutter={[token.marginMD, token.marginMD]}>
        <Col xs={24} sm={8}><MetricCard title="已开启登录方式" value={summary.enabledMethods} suffix={`/ ${summary.totalMethods}`} /></Col>
        <Col xs={24} sm={8}><MetricCard title="注册" value={summary.registrationOpen ? "开放" : "关闭"} /></Col>
        <Col xs={24} sm={8}><MetricCard title="强制下线" value={summary.forceLogout ? "已配置" : "未启用"} /></Col>
      </Row>
      <Space orientation="vertical" size={token.marginLG} style={{ display: "flex", marginTop: token.marginLG }}>
        <Card title={sectionTitle("登录方式", "用户可用的登录方式；关闭后立即对未登录用户生效")}>
          <Row gutter={[token.marginLG, token.marginSM]}>
            {methodFields.map((field) => (
              <Col xs={24} md={12} key={field.key}>
                <Form.Item name={field.key} label={field.label} valuePropName="checked" extra={field.extra}>
                  <Switch />
                </Form.Item>
              </Col>
            ))}
          </Row>
        </Card>
        <Card title={sectionTitle("注册规则", "谁可以注册、以何种方式加入")}>
          <Row gutter={[token.marginLG, token.marginSM]}>
            {/* 字段与校验沿用现状：Switch／Select tags／Select 各占一列 */}
          </Row>
        </Card>
        <Card title={sectionTitle("登录页", "登录页展示与强制下线")}>
          <Row gutter={[token.marginLG, token.marginSM]}>
            {/* 字段沿用现状：两个 Select、强制下线 Switch 与影响预览 */}
          </Row>
        </Card>
      </Space>
      <SaveBar dirty={dirty} saving={saving} onSave={save} onReset={reset} />
    </Form>
  );
}

function sectionTitle(title: string, description: string) {
  return (
    <>
      <div>{title}</div>
      <Typography.Text type="secondary" style={{ fontWeight: 400, fontSize: 12 }}>
        {description}
      </Typography.Text>
    </>
  );
}
```

`useAuthConfigForm` 为从现有组件抽出的状态钩子（表单实例、`summary`、`dirty`、`save`、`reset`；接口调用与 `ConfirmChange` 二次确认逻辑原样保留，影响预览仍在保存前触发）。三个卡片内的字段沿用现有 `Form.Item` 定义，移到对应 `Col` 中；`MetricCard` 取自 `components/MetricCard`（props 以其现有签名为准）。设置卡片直接用 AntD `Card`，删除 `ConfigSection` 与 `Divider` 的使用，不自造容器。

- [ ] **Step 4: 确认通过并提交**

Run: 同 Step 2
Expected: PASS

```bash
git add uwork-console/src
git commit -m "feat(console): 登录与注册分节改为三段式版式"
```

### Task 4: 邮件服务分节三段式

**Files:**
- Modify: `uwork-console/src/domains/platform/platform/EmailConfigPage.tsx`

- [ ] **Step 1: 写失败测试**

```tsx
it("邮件服务页由摘要、四张设置卡片与保存条组成", async () => {
  renderOpsAt("/ops/settings/mail");
  for (const title of ["服务商与连接", "发件身份", "凭证", "诊断"]) {
    expect(await screen.findByText(title)).toBeInTheDocument();
  }
  expect(screen.getByText("所有更改已保存")).toBeInTheDocument();
});
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-console && pnpm exec vitest run src/__tests__/emailconfig.test.tsx`
Expected: FAIL。

- [ ] **Step 3: 实现**

`EmailConfigPage.tsx`：顶部摘要由 `Descriptions` 改为 `MetricCard` 网格（服务商、发件邮箱、凭证状态「已配置／未配置」、最近变更时间）；原表单拆进四张 `Card`（标题与说明的写法同 T3 的 `sectionTitle`）：服务商与连接（Select／Input／InputNumber／Select，两列）、发件身份（两列）、凭证（`Input.Password`，单列，说明「已配置后只显示已配置状态」沿用现状）、诊断（连接测试按钮与结果、测试邮件表单）；底部 `SaveBar`（保存＝现有保存逻辑，重置＝恢复最近一次加载值；诊断区的测试操作不触发保存条）。字段、校验与接口调用沿用现状。

- [ ] **Step 4: 确认通过并提交**

Run: 同 Step 2
Expected: PASS

```bash
git add uwork-console/src
git commit -m "feat(console): 邮件服务分节改为三段式版式"
```

### Task 5: 收口门与总纲登记

**Files:**
- Modify: `docs/plans/implementation-plan-2026-11.md`（§2 内核预算行；§3 末尾增「体验整改轮」小节）

- [ ] **Step 1: 浏览器走查**

Run: `cd uwork-console && pnpm dev`。浅色与深色各一遍：菜单、系统设置两个分节在 1440 与 1024 宽下的栅格降级、保存条吸底、分节导航选中态、面包屑四层。

- [ ] **Step 2: 三门**

Run: `make console-check && cd uwork-console && pnpm build`
Expected: PASS，`dist/` 不入库（照 `.gitignore` 现状）。

- [ ] **Step 3: 总纲登记**

`implementation-plan-2026-11.md` §3 表格之后加小节（§2 内核预算行已在 BYOK 计划的 T0 改写）：

```markdown
### 体验整改轮（2026-11-28 用户逐项反馈，设计见 [byok-and-experience-redesign-2026-11.md](../design/byok-and-experience-redesign-2026-11.md)）

三份计划按泳道并行，各自以自动化门与浏览器量测收口，不替代回归验收：

| 计划 | 范围 | 验收门 |
|---|---|---|
| [byok-custom-model-2026-11.md](byok-custom-model-2026-11.md) | BYOK 自定义模型（云端＋内核＋客户端）与模型选择器、管理弹窗 | `make cloud-test kernel-test kernel-lint client-check`＋真实密钥全链路人工验收 |
| [client-shell-settings-2026-11.md](client-shell-settings-2026-11.md) | 客户端外壳分层、设置中心、账户浮窗与侧栏、对话输入区 | `make client-check kernel-test kernel-lint`＋亮暗双主题走查 |
| [console-menu-settings-2026-11.md](console-menu-settings-2026-11.md) | 控制台菜单重排与系统设置页 | `make console-check`＋`pnpm build`＋亮暗双主题走查 |
```

- [ ] **Step 4: 提交**

```bash
git add docs/plans/implementation-plan-2026-11.md
git commit -m "docs(plans): 登记体验整改轮三份计划并取消内核总量上限"
```

---

## 自检（规格覆盖）

| 设计文档条目 | 任务 |
|---|---|
| §8 菜单结构、改名与路由 | T1 |
| §8 菜单对齐规则 | T1 |
| §8 系统设置单入口与左侧分节 | T2 |
| §8 每节三段式 | T3、T4 |
| §12 登记回写 | T0、T5 |

## 人工验收

1. 真实浏览器（运营账号登录）走查：菜单、系统设置两节、浅色与深色、两种窗口宽度。
2. 登录注册配置保存并触发影响预览；邮件服务连接测试与测试邮件各跑一次。
