# 客户端与运营端 UI 系统整改 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: 使用 superpowers:executing-plans 在主会话逐任务执行；本仓库用户已明确实施不使用子代理。步骤使用 checkbox（`- [ ]`）语法跟踪。每个任务结束先复核，提交必须另获用户授权。

**Goal:** 收口客户端与运营端 UI 体验遗留，建立统一栅格与验收门，并把默认上下文窗口从比例模型改为固定 200K tokens（小模型取最大安全窗口）。

**Architecture:** 运营端继续使用 AntD 6 的 ConfigProvider token、Row/Col、Flex、Card、Form、Table 与 Drawer，只增加 FormGrid/MetricGrid 两类薄装配；表格、向导、登录页保持单列。默认窗口在云端按 context_size 计算 default_window_tokens，经 `/v1/models` 下发；内核与客户端按 tokens 保存和展示用户偏好，运行时再换算为 AgentScope ContextConfig 比例。旧 default_window_ratio 字段直接删除，不保留双轨。

**Tech Stack:** Electron 45、React 19、TypeScript 7、AntD 6.7.1、AntD X 2.10.0、TanStack Query 5、Vitest 5；Python 3.12、AgentScope 2.0.12、pytest、ruff、mypy；Java 25、Spring Boot、Maven、Flyway、MySQL 8。

**Spec:** [client-ui.md](../design/client-ui.md)、[console-ui.md](../design/console-ui.md)、[software-design.md](../design/software-design.md)、[client.md](../design/client.md)、[platform.md](../design/platform.md)、[客户端改版前审计](../reports/audit-client-ui-2026-11.md)、[运营端改版前审计](../reports/audit-console-ui-2026-11.md)，以及 2026-11-29 用户裁定：系统栅格整改；默认 200K tokens；小模型取最大安全窗口；运营端不配置窗口；用户可在客户端覆盖。

## Global Constraints

- 文档与代码注释一律中文；新术语先登记 `docs/design/glossary.md`。
- 表、字段、接口、错误码先回写 `docs/design/software-design.md` 再实现；已应用 Flyway 迁移不修改，只新增 `V8__default_window_tokens.sql`。
- 运营端视觉只走 AntD token/组件 API；不新增 CSS 文件，不在 feature 页写色值字面量、静态硬编码内联样式或 `!important`。
- 客户端维持纸墨方向、明度单轴、实色表面；组件层零色值字面量，静态样式进入类与 token。
- 默认窗口规则：`default_window_tokens = min(200000, floor(context_size × 0.90))`；`context_size` 未知时返回 null，不伪造默认值。
- 用户既有 `window_tokens` 偏好保持有效；平台默认值变化不追溯修改用户偏好。
- 运营端 `PUT /api/v1/admin/models/{id}/defaults` 只受理 `is_available/default_level`；旧 `default_window_ratio` 请求必须 400。
- 表格、迁移向导、登录页保持单列；表单、指标、策略卡片、摘要信息使用栅格。
- 布局验收：1440/1024 × 浅/深；主内容横向溢出=0；保存条与字段重叠=0；关键文本对比度≥4.5；模型配置抽屉首屏必须出现“用户价格”。
- 不重建开发库、不修改真实业务数据、不发送真实邮件、不执行破坏性运营动作；数据库迁移仅通过 Flyway 在授权环境执行。
- 不使用子代理实施；每个任务结束等待用户复核。未获明确授权不提交、不推送。

---

## 0. 问题总账与任务映射

### 0.1 客户端旧审计（12 项）

| 编号 | 问题 | 当前状态 | 整改任务 |
|---|---|---|---|
| C1 | 侧栏“自定义空间”竖排、热区过小 | 未修复 | T12 |
| C2 | 模型页骨架切换导致壳层位移、缺 aria-busy | 部分修复 | T13、T17 |
| C3 | 模型目录无搜索/筛选/分页 | 未修复 | T13 |
| C4 | 模型管理弹窗超长、保存区不可达 | 未修复 | T13 |
| C5 | 知识库内部术语、无恢复动作、原始错误直出 | 未修复 | T14 |
| C6 | Credits 与积分混用 | 未修复 | T15 |
| C7 | 控件高度与点击热区不统一 | 部分修复 | T12 |
| C8 | 设置页重复标题与说明 | 未修复 | T15 |
| C9 | 注册错误已即时出现，但不聚焦、不禁用无效提交 | 部分修复 | T14 |
| C10 | 开发冷启动 >3s，生产包未复测 | 未确认 | T16、T18 |
| C11 | 专家/能力空态缺原因与恢复动作 | 部分修复 | T14 |
| C12 | 组织空态无下一步 | 未修复 | T14 |

### 0.2 运营端旧审计（16 项）

| 编号 | 问题 | 当前状态 | 整改任务 |
|---|---|---|---|
| O1 | 组织迁入查询失败完全静默 | 未修复 | T7 |
| O2 | 组织 ID 逐键请求、无法取消 | 未修复 | T7 |
| O3 | 1024 宽模型表溢出 370px | 未修复 | T9 |
| O4 | 空表缺筛选上下文与清空入口 | 未修复 | T11 |
| O5 | 最近变更长文本撑破摘要卡 | 未修复 | T9 |
| O6 | 粘底保存条覆盖字段 | 未修复 | T9 |
| O7 | 深色设置导航选中态 2.11:1 | 部分修复 | T10 |
| O8 | placeholder 对比度 2.78:1 | 未修复 | T10 |
| O9 | 概览指标卡宽不稳定 | 未修复 | T8 |
| O10 | 内部字段名暴露到运营界面 | 未修复 | T11 |
| O11 | 菜单、面包屑、H1 命名漂移 | 未修复 | T11 |
| O12 | 复杂流程缺帮助入口 | 未修复 | T11 |
| O13 | 邮件设置异步渲染 CLS 风险 | 未修复 | T9 |
| O14 | 概览缺数据新鲜度 | 未修复 | T8 |
| O15 | 表格行操作点击目标 24px | 未修复 | T11 |
| O16 | 登录页深色画布仍为浅灰、无 H1 | 未修复 | T10 |

### 0.3 系统栅格与默认窗口新增项

| 编号 | 问题/裁定 | 整改任务 |
|---|---|---|
| L1 | 模型配置抽屉全纵向，用户价格落首屏外 | T5 |
| L2 | 套餐编辑表单全纵向 | T6 |
| L3 | 渠道连接表单全纵向 | T6 |
| L4 | 组织策略三张卡纵向堆叠 | T7 |
| L5 | 组织迁入指标不是响应式等宽栅格 | T7 |
| L6 | 组织工作台额度与快捷入口纵向堆叠 | T7 |
| L7 | 运营概览指标自然宽、无固定栅格 | T8 |
| L8 | 专家/能力基础信息表单全纵向 | T6 |
| L9 | 专家导入预览卡片全纵向 | T6、T11 |
| W1 | 默认窗口改为 200K tokens，小模型取最大安全窗口，运营端移除控件 | T0、T2～T5 |
| G1 | `make client-ui-audit` 仍要求已删除 `/library`，门禁失效 | T17 |
| A1 | 控制台 168 处内联样式（其中 51 处裸数字/色值）、重复 SectionTitle、裸 Table、废弃 API 与标题层级漂移 | T11A |
| A2 | 真实 Electron、BYOK 真钥、生产包性能、Windows、SMTP/upload 未验收 | T18 |
| A3 | 客户端 settings.css 23 处 raw px、未引用重复 CSS、PageHeader 采用不足、Tag 直写颜色 | T12A、T14 |
| A4 | 客户端自定义 radio/listbox 方向键、嵌套交互语义缺失 | T12A |

---

## 1. 文件结构与边界

### 1.1 新增共享组件

- `uwork-console/src/components/FormGrid.tsx`：两列表单薄装配，窄屏单列，支持通栏项。
- `uwork-console/src/components/MetricGrid.tsx`：3/4 列固定等宽指标栅格。
- `uwork-console/src/components/HelpDrawer.tsx`：页内帮助抽屉，不依赖外部 URL。
- `uwork-console/src/components/SectionTitle.tsx`：设置页分区标题薄装配，统一 h2/h3 与说明排版。
- `uwork-console/src/__guard__/styleGuard.test.ts`：运营端 feature 页色值与裸数字样式守卫。
- `uwork-server/src/main/java/com/uwork/server/gateway/ModelWindowPolicy.java`：默认窗口 tokens 唯一计算规则。
- `uwork-server/src/main/resources/db/migration/V8__default_window_tokens.sql`：删除旧比例列。
- `uwork-client/backend/uwork_kernel/model_window.py`：内核侧同规则计算与测试锚点；运行时仍使用 `model_preference.py` 换算官方比例。
- `scripts/console-dom-audit.js`：可选运营端几何/对比度审计命令，需显式提供本地运营令牌，不进入默认无凭证门。

### 1.2 主要修改文件

- 云端：`ModelAdapterMetadata`、`ModelAdapterService`、`OverlayRepository`、`OverlayAdminService`、`ModelDefaultsRequest`、`ModelView`、`AdminModelView`、`ModelsController`、`AdminModelController`、模型种子 JSON。
- 内核：`capability_registry.py`、`custom_models.py`、`model_window.py`、相关 pytest。
- 客户端：`api.ts`、`ModelManagementModal.tsx`、`PreferenceCells.tsx`、`preview/main.tsx`、`SessionTree.tsx`、`shell.css`、`AppShell.tsx`、`QueryState.tsx`、`Knowledge.tsx`、`Organization.tsx`、`Register.tsx`、`BillingPage.tsx`、`UsageTab.tsx`、`AboutPage.tsx`、`AppearancePage.tsx`、`AppearanceGallery.tsx`、`WorkspaceMetaFields.tsx`、`ModelPicker.tsx`、`settings.css`、`main/index.ts`、`scripts/cold-start.sh`。
- 运营端：`ModelConfigDrawer.tsx`、`PlanDrawer.tsx`、`ChannelConnectionForm.tsx`、`CapabilitiesPage.tsx`、`DefinitionEditor.tsx`、`PolicyPage.tsx`、`WorkspacePage.tsx`、`OrgMigrationPage.tsx`、`OverviewPage.tsx`、`MetricCard.tsx`、`ModelsPage.tsx`、`DataTable.tsx`、`SaveBar.tsx`、`AuthConfigPage.tsx`、`EmailConfigPage.tsx`、`SystemSettingsPage.tsx`、`tokens.ts`、`ThemeProvider.tsx`、`Login.tsx`、`AdminLayout.tsx`、`IneffectivenessPage.tsx`、`ExpertImportPage.tsx`、`AccountsPage.tsx`。
- 门禁：`scripts/dom-audit.js`、`scripts/console-dom-audit.js`、`Makefile`。

---

## 2. 批次与依赖

| 批次 | 任务 | 依赖 | 交付 |
|---|---|---|---|
| A | T0～T1 | 无 | 设计回写、共享栅格 |
| B | T2～T5 | T0、T1 | 默认窗口 tokens 全链路、模型抽屉 |
| C | T6～T9 | T1 | 运营端表单/工作台/概览/响应式 |
| D | T10～T11、T11A | T1、T9、T11 | 主题/无障碍/术语/帮助/样式债务 |
| E | T12、T12A、T13～T16 | T0、T1、T12 | 客户端旧审计与设计债收口 |
| F | T17～T18 | 全部 | 审计门、真实验收、报告 |

---

### Task 0: 设计回写与术语登记

**Files:**
- Modify: `docs/design/software-design.md`
- Modify: `docs/design/client.md`
- Modify: `docs/design/platform.md`
- Modify: `docs/design/console-ui.md`
- Modify: `docs/design/client-ui.md`
- Modify: `docs/design/model-commercial-domain-redesign-2026-11.md`
- Modify: `docs/design/glossary.md`
- Modify: `docs/README.md`
- Modify: `docs/plans/implementation-plan-2026-11.md`

**Interfaces:**
- Consumes: 2026-11-29 用户裁定。
- Produces: 后续任务唯一字段、布局与验收口径。

- [x] **Step 1: 回写软件设计**

在 `software-design.md` 完成以下修改：

1. §2.7.1 Flyway 表新增 `V8__default_window_tokens.sql`。
2. `business_model_overlay` 字段清单删除 `default_window_ratio`，只保留 `model_id/is_available/default_level/updated_at`。
3. §6.9 默认体验端点请求体改为 `{is_available, default_level}`；`default_window_ratio` 列入拒绝字段。
4. §9.2 模型视图新增 `default_window_tokens`，删除 `default_window_ratio`。
5. §9.4 增加公式：

```text
default_window_tokens = min(200000, floor(context_size × 0.90))
context_size 未知时返回 null
用户 window_tokens 偏好优先于平台默认值
运行时 trigger_ratio = clamp(window_tokens / context_size, 0.30, 0.90)
```

- [x] **Step 2: 回写三端故事**

- `client.md` US-CLI-24/27：默认档读取 `default_window_tokens`；客户端滑杆仍按 tokens，区间 `[max(0.30×context_size,8192),0.90×context_size]`；界面不再显示“占模型上限百分比”。
- `platform.md` US-PLT-06：运营端只维护上架状态、默认思考档和价格；删除默认窗口比例控件。
- `client-ui.md`：Credits 文案统一为“积分”；补充设置标题唯一性、空态恢复、控件热区要求。
- `console-ui.md`：新增 §4.1 栅格规则；§7.3.2 删除窗口比例，新增模型抽屉两列/2×2/独立折叠规格。
- `model-commercial-domain-redesign-2026-11.md`：把默认窗口比例相关当前口径同步改为 tokens；历史过程记录不另起平行修订稿。

- [x] **Step 3: 登记术语**

在 `glossary.md` 新增：

| 术语 | 英文/字段 | 定义 | 易混词 |
|---|---|---|---|
| 有效上下文窗口 | `window_tokens` | 本轮实际可使用的上下文 tokens；达到阈值触发压缩，不等于模型输出上限 | 上下文上限、输出窗口 |
| 平台默认窗口 | `default_window_tokens` | 用户未覆盖时使用的有效窗口；统一 200K，小模型取最大安全窗口 | 默认窗口比例 |

- [x] **Step 4: 登记计划**

在 `docs/README.md` 与 `docs/plans/implementation-plan-2026-11.md` 增加本计划链接，状态写“待执行”。

- [x] **Step 5: 跑文档门**

Run: `make terms && make doc-links && make guardrails`
Expected: 全部退出码 0。

- [x] **Step 6: 复核**

确认当前设计正文中 `default_window_ratio` 只出现在“旧字段删除/迁移说明”，产品口径不再使用；确认无未登记术语。

---

### Task 1: 运营端共享栅格薄装配

**Files:**
- Create: `uwork-console/src/components/FormGrid.tsx`
- Create: `uwork-console/src/components/MetricGrid.tsx`
- Test: `uwork-console/src/components/__tests__/LayoutGrids.test.tsx`

**Interfaces:**
- Produces:
  - `FormGrid({children}: {children: ReactNode})`
  - `FormGridFull({children}: {children: ReactNode})`
  - `MetricGrid({children, columns=4}: {children: ReactNode; columns?: 3|4})`

- [x] **Step 1: 写失败测试**

```tsx
import {render} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {FormGrid, FormGridFull} from '../FormGrid';
import {MetricGrid} from '../MetricGrid';

it('FormGrid 桌面两列、通栏项跨两列', () => {
  const {container} = render(
    <FormGrid>
      <div>左</div>
      <div>右</div>
      <FormGridFull><div>通栏</div></FormGridFull>
    </FormGrid>,
  );
  expect(container.querySelectorAll('.ant-col-md-12')).toHaveLength(2);
  expect(container.querySelectorAll('.ant-col-md-24')).toHaveLength(1);
});

it('MetricGrid 四列使用 lg=6、三列使用 lg=8', () => {
  const {container, rerender} = render(
    <MetricGrid>{[1, 2, 3, 4].map(value => <div key={value}>{value}</div>)}</MetricGrid>,
  );
  expect(container.querySelectorAll('.ant-col-lg-6')).toHaveLength(4);
  rerender(<MetricGrid columns={3}>{[1, 2, 3].map(value => <div key={value}>{value}</div>)}</MetricGrid>);
  expect(container.querySelectorAll('.ant-col-lg-8')).toHaveLength(3);
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/components/__tests__/LayoutGrids.test.tsx`
Expected: FAIL，模块不存在。

- [x] **Step 3: 实现薄装配**

```tsx
import {Col, Row, theme} from 'antd';
import {Children, isValidElement, type ReactNode} from 'react';

export function FormGrid({children}: {children: ReactNode}) {
  const {token} = theme.useToken();
  return (
    <Row gutter={[token.marginMD, token.marginMD]}>
      {Children.map(children, child =>
        isValidElement(child) && child.type === FormGridFull
          ? child
          : <Col xs={24} md={12}>{child}</Col>,
      )}
    </Row>
  );
}

export function FormGridFull({children}: {children: ReactNode}) {
  return <Col xs={24} md={24}>{children}</Col>;
}

export function MetricGrid({children, columns = 4}: {children: ReactNode; columns?: 3 | 4}) {
  const {token} = theme.useToken();
  const span = columns === 3 ? 8 : 6;
  return (
    <Row gutter={[token.marginMD, token.marginMD]}>
      {Children.map(children, child => <Col xs={24} sm={12} lg={span}>{child}</Col>)}
    </Row>
  );
}
```

- [x] **Step 4: 跑绿与类型检查**

Run: `cd uwork-console && pnpm exec vitest run src/components/__tests__/LayoutGrids.test.tsx && pnpm typecheck`
Expected: PASS。

- [x] **Step 5: 复核**

确认没有新增 CSS、色值或魔法数；所有间距来自 token。

---

### Task 2: 云端默认窗口 tokens 与 Flyway 迁移

**Files:**
- Create: `uwork-server/src/main/resources/db/migration/V8__default_window_tokens.sql`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ModelWindowPolicy.java`
- Create: `uwork-server/src/test/java/com/uwork/server/gateway/ModelWindowPolicyTest.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ModelAdapterMetadata.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ModelAdapterService.java`
- Modify: `uwork-server/src/main/resources/db/model_adapter_seeds.json`
- Modify: `uwork-server/src/test/resources/db/model_adapter_seeds.json`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/OverlayRepository.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/OverlayAdminService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/dto/ModelDefaultsRequest.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/dto/ModelView.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/dto/AdminModelView.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ModelsController.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/AdminModelController.java`
- Test: `uwork-server/src/test/java/com/uwork/server/gateway/ModelAdapterServiceTest.java`
- Test: `uwork-server/src/test/java/com/uwork/server/gateway/AdminModelControllerTest.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/ModelAdminIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/PricingPublicIT.java`
- Modify: `uwork-server/src/test/java/com/uwork/server/it/support/GatewayProvision.java`

**Interfaces:**
- Produces:
  - `ModelWindowPolicy.defaultWindowTokens(Long contextSize): Integer`
  - `ModelView.default_window_tokens`
  - `AdminModelView.default_window_tokens`
  - `ModelDefaultsRequest(Boolean isAvailable, String defaultLevel)`

- [x] **Step 1: 写失败策略测试**

```java
@Test
void defaultWindowUses200KUntilModelSafetyCeiling() {
    assertEquals(200_000, ModelWindowPolicy.defaultWindowTokens(1_000_000L));
    assertEquals(115_200, ModelWindowPolicy.defaultWindowTokens(128_000L));
    assertNull(ModelWindowPolicy.defaultWindowTokens(null));
}

@Test
void rejectsNonPositiveContextSize() {
    assertNull(ModelWindowPolicy.defaultWindowTokens(0L));
    assertNull(ModelWindowPolicy.defaultWindowTokens(-1L));
}
```

- [x] **Step 2: 跑红**

Run: `cd uwork-server && mvn -q -Dtest=ModelWindowPolicyTest test`
Expected: FAIL，类不存在。

- [x] **Step 3: 实现计算规则**

```java
package com.uwork.server.gateway;

public final class ModelWindowPolicy {
    public static final int DEFAULT_WINDOW_TOKENS = 200_000;
    public static final double MAX_TRIGGER_RATIO = 0.90;

    private ModelWindowPolicy() {}

    public static Integer defaultWindowTokens(Long contextSize) {
        if (contextSize == null || contextSize <= 0) {
            return null;
        }
        return (int) Math.min(DEFAULT_WINDOW_TOKENS, Math.floor(contextSize * MAX_TRIGGER_RATIO));
    }
}
```

- [x] **Step 4: 写迁移**

```sql
ALTER TABLE business_model_overlay
  DROP COLUMN default_window_ratio;
```

- [x] **Step 5: 删除比例字段并改视图**

- `ModelAdapterMetadata` 删除 `defaultWindowRatio`；种子 JSON 删除 `default_window_ratio`。
- `OverlayRepository.OverlayRow` 删除 `defaultWindowRatio`；INSERT/UPDATE 只写三字段。
- `OverlayAdminService` 删除比例校验与写入。
- `ModelDefaultsRequest` 只保留 `is_available/default_level`。
- `ModelsController` 使用 `ModelWindowPolicy.defaultWindowTokens(metadata.contextSize())` 填充 `default_window_tokens`。
- `AdminModelView` 同样返回 `default_window_tokens`，删除 `system_default_window_ratio`。
- `AdminModelController.DEFAULT_FIELDS` 改为 `Set.of("is_available", "default_level")`；`default_window_ratio` 进入 unknown 拒绝分支。

- [x] **Step 6: 更新失败测试**

```java
@Test
void defaultsRejectRemovedWindowRatio() throws Exception {
    mockMvc.perform(put("/api/v1/admin/models/{id}/defaults", "qwen3.8-flash")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"is_available\":true,\"default_level\":\"medium\",\"default_window_ratio\":0.5}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.detail").value(containsString("default_window_ratio")));
}
```

- [x] **Step 7: 跑云端目标测试**

Run: `cd uwork-server && mvn -q -Dtest=ModelWindowPolicyTest,ModelAdapterServiceTest,AdminModelControllerTest test`
Expected: PASS。

- [x] **Step 8: 跑集成测试**

Run: `cd uwork-server && mvn -q -Dtest=ModelAdminIT test`
Expected: PASS；测试库由 Flyway 自动迁移，不执行开发库重置。

---

### Task 3: 内核模型视图改为 tokens

**Files:**
- Create: `uwork-client/backend/uwork_kernel/model_window.py`
- Modify: `uwork-client/backend/uwork_kernel/capability_registry.py`
- Modify: `uwork-client/backend/uwork_kernel/custom_models.py`
- Test: `uwork-client/backend/tests/test_capability_registry.py`
- Test: `uwork-client/backend/tests/test_model_preference.py`
- Test: `uwork-client/backend/tests/test_commercial_domain_reset.py`
- Test: `uwork-client/backend/tests/test_e2e_l1b.py`
- Test: `uwork-client/backend/tests/test_e2e_l5_client.py`

**Interfaces:**
- Consumes: 云端 `default_window_tokens`。
- Produces:
  - `MergedModelView.default_window_tokens: int | None`
  - `default_window_tokens(context_size: int | None) -> int | None`
  - `/v1/models` 不再返回 `default_window_ratio`。

- [x] **Step 1: 写失败测试**

```python
def test_default_window_tokens_uses_200k_and_small_model_ceiling() -> None:
    assert default_window_tokens(1_000_000) == 200_000
    assert default_window_tokens(128_000) == 115_200
    assert default_window_tokens(None) is None


def test_models_view_exposes_tokens_not_ratio() -> None:
    views = merged_models([_overlay(default_window_tokens=200_000)])
    view = next(v for v in views if v.model_id == "qwen3.5-plus")
    assert view.context_size == 1_000_000
    assert view.default_window_tokens == 200_000
    assert not hasattr(view, "default_window_ratio")
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/backend && uv run pytest tests/test_capability_registry.py -q`
Expected: FAIL。

- [x] **Step 3: 实现 tokens 规则**

```python
import math

DEFAULT_WINDOW_TOKENS = 200_000
MAX_TRIGGER_RATIO = 0.90


def default_window_tokens(context_size: int | None) -> int | None:
    if context_size is None or context_size <= 0:
        return None
    return min(DEFAULT_WINDOW_TOKENS, math.floor(context_size * MAX_TRIGGER_RATIO))
```

- [x] **Step 4: 改模型注册表**

- `MergedModelView` 字段 `default_window_ratio` 改为 `default_window_tokens`。
- 官方卡：`compute_default_window_tokens(card.context_size)`；云端覆盖如提供 tokens 则优先。
- 无官方卡：tokens 来自云端；缺失时 null。
- 删除 `_ratio` 函数与 0.50 回退。
- `_view_json()` 输出 `default_window_tokens`，删除 `default_window_ratio` 键。
- `custom_models.py` 默认 tokens 使用同一规则，`_view()` 输出 `default_window_tokens`，删除 `default_window_ratio`。
- `capability_registry.py` 使用别名导入，避免函数名与 dataclass 字段同名：

```python
from uwork_kernel.model_window import default_window_tokens as compute_default_window_tokens
```

- [x] **Step 5: 保持运行时换算不变**

`model_preference.py` 继续使用 `clamp_window(window_tokens, context_size)` 换算 `trigger_ratio/reserve_ratio/context_buffer_ratio`；只改测试与注释，不修改压缩算法。

- [x] **Step 6: 跑内核目标测试与静态检查**

Run: `cd uwork-client/backend && uv run pytest tests/test_capability_registry.py tests/test_model_preference.py tests/test_commercial_domain_reset.py -q && uv run ruff check uwork_kernel tests/test_capability_registry.py tests/test_model_preference.py && uv run mypy uwork_kernel`
Expected: PASS。

---

### Task 4: 客户端模型偏好改为 tokens

> **2026-11-29 执行期裁定（用户）**：窗口滑杆/运行时下限改为**混合地板** max(8192, min(0.30×context, 200000))——官方源码复核（agentscope 2.0.12 _config.py:57、_agent.py:670、_config.py:195）证实 trigger 有效域仅 (0, 0.9] 且 reserve/buffer < trigger，0.30×size 为自设产品地板、只对中小模型保留；大窗口模型地板降至出厂默认 200K，名义默认＝运行生效。已回写 software-design §9.2/§9.4 与 client.md US-CLI-24。Step 1 测试夹具 slider_bounds 按新内核输出同步为 [200000, 900000]。

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/api.ts`
- Modify: `uwork-client/frontend/src/renderer/src/components/models/ModelManagementModal.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/models/PreferenceCells.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/__tests__/Chat.test.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/__tests__/ChatComposer.test.tsx`
- Modify: `uwork-client/frontend/src/main/chat-smoke.ts`
- Modify: `uwork-client/frontend/preview/main.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/models/__tests__/ModelManagementModal.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/ModelPicker.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/Settings.test.tsx`

**Interfaces:**
- Consumes: `ModelRow.default_window_tokens`。
- Produces: 客户端默认窗口与滑杆均按 tokens，不再出现比例字段。

- [x] **Step 1: 写失败测试**

```tsx
it('平台默认窗口按 tokens 读取，1M 模型为 200K', async () => {
  stubBridge({models: [platformModel('p1', {
    context_size: 1_000_000,
    default_window_tokens: 200_000,
    slider_bounds: [300_000, 900_000],
  })]});
  renderModal();
  const slider = await screen.findByRole('slider', {name: 'window-p1'});
  expect(slider).toHaveAttribute('aria-valuenow', '200000');
  expect(screen.queryByText(/占模型上限/)).not.toBeInTheDocument();
});

it('128K 自定义模型默认最大安全窗口 115200', () => {
  const row = toModelRow(customModel('m1', {context_size: 128_000}));
  expect(row.default_window_tokens).toBe(115_200);
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/models/__tests__/ModelManagementModal.test.tsx`
Expected: FAIL。

- [x] **Step 3: 改类型与默认值**

- `ModelRow.default_window_ratio` 改为 `default_window_tokens: number | null`。
- `baseValue()` 直接使用 `row.default_window_tokens`。
- `toModelRow()` 使用 `Math.min(200_000, Math.floor(custom.context_size * 0.9))`。
- preview 夹具全部改为 tokens。

- [x] **Step 4: 改窗口单元格**

`WindowCell` 只显示 `当前 tokens / 模型上限 tokens` 与“达到阈值触发压缩；系统保留输出与压缩缓冲”，删除百分比。

- [x] **Step 5: 跑绿与类型检查**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/models/__tests__/ModelManagementModal.test.tsx src/renderer/src/components/__tests__/ModelPicker.test.tsx src/renderer/src/pages/__tests__/Settings.test.tsx && pnpm typecheck`
Expected: PASS。

---

### Task 5: 模型配置抽屉去比例控件并改栅格

**Files:**
- Modify: `uwork-console/src/domains/platform/model/ModelConfigDrawer.tsx`
- Modify: `uwork-console/src/domains/platform/model/ModelsPage.tsx`
- Modify: `uwork-console/src/api/model.ts`
- Modify: `uwork-console/src/api/__tests__/http.test.ts`
- Modify: `uwork-console/src/domains/platform/model/__tests__/ModelPages.test.tsx`

**Interfaces:**
- Consumes: `AdminModel.default_window_tokens`、`FormGrid`。
- Produces: 运营端默认体验只编辑上架状态与默认思考档；抽屉首屏进入用户价格。

- [x] **Step 1: 写失败结构测试**

```tsx
it('抽屉不再提供窗口比例控件，默认体验只保留思考档', async () => {
  await openModel();
  expect(screen.queryByRole('slider', {name: '默认窗口比例'})).toBeNull();
  expect(screen.queryByText('恢复系统默认')).toBeInTheDocument();
  expect(screen.getByText('用户价格')).toBeInTheDocument();
});

it('默认体验保存只提交两个业务字段', async () => {
  const fetchMock = await openModel(adminModelFixture({supported_levels: ['medium', 'high']}));
  await userEvent.click(screen.getByLabelText('默认思考档'));
  await userEvent.click(await screen.findByText('high', {selector: '.ant-select-item-option-content'}));
  await userEvent.click(screen.getByRole('button', {name: '保存'}));
  await waitFor(() => expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(1));
  expect(requestBody(callsWithMethod(fetchMock, 'PUT')[0])).toEqual({
    is_available: true,
    default_level: 'high',
  });
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx`
Expected: FAIL。

- [x] **Step 3: 改抽屉结构**

- `DrawerValues` 删除 `default_window_ratio`。
- `submit()` 的 `defaults` 只含 `is_available/default_level`；`defaultsChanged` 不再比较窗口比例。
- `buildChange()` 删除“默认窗口比例” diff 行，默认体验变更只展示“默认思考档”前后值。
- 基础信息 `Descriptions column={2}`，长字段通栏。
- 上架状态与默认思考档放入 `FormGrid`。
- 删除窗口滑杆、比例 extra、窗口恢复逻辑；保留“恢复系统默认”仅恢复思考档。
- 用户价格继续使用 2×2 字段；高级价格与供应商成本保持独立折叠。
- `ModelsPage` 列表“默认窗口”列改显示 `default_window_tokens`（如 `200K`），不再显示比例。
- `DetailDrawer` footer 已经是固定操作区，保持取消/保存固定；body 使用 Drawer 默认独立滚动，不新增内部保存条或硬编码 `maxHeight`。

- [x] **Step 4: 跑绿**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx && pnpm typecheck`
Expected: PASS。

- [ ] **Step 5: 浏览器量测**

在 1440/1024 × 浅/深打开抽屉，记录“用户价格”标题 y 坐标、保存条可达性、横向溢出；验收线：1024×900 首屏出现“用户价格”，溢出=0。

---

### Task 6: 运营端高频表单两列化

**Files:**
- Modify: `uwork-console/src/domains/platform/plan/PlanDrawer.tsx`
- Modify: `uwork-console/src/domains/platform/model/ChannelConnectionForm.tsx`
- Modify: `uwork-console/src/domains/platform/catalog/CapabilitiesPage.tsx`
- Modify: `uwork-console/src/domains/platform/expert/DefinitionEditor.tsx`
- Test: `uwork-console/src/domains/platform/plan/__tests__/PlansPage.test.tsx`
- Test: `uwork-console/src/domains/platform/model/__tests__/ModelPages.test.tsx`
- Test: `uwork-console/src/domains/platform/catalog/__tests__/CapabilitiesPage.test.tsx`
- Test: `uwork-console/src/domains/platform/expert/__tests__/ExpertsPage.test.tsx`

**Interfaces:**
- Consumes: `FormGrid/FormGridFull`。
- Produces: 四个高频表单桌面两列、窄屏单列。

- [x] **Step 1: 写失败栅格测试**

```tsx
it('套餐编辑桌面两列', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [PERSONAL_PLAN])));
  renderPage(<PlansPage />);
  await userEvent.click(await screen.findByRole('button', {name: /编\s*辑/}));
  const name = await screen.findByLabelText('套餐名称');
  const price = screen.getByLabelText('价格');
  expect(name.closest('.ant-col')).toHaveClass('ant-col-md-12');
  expect(price.closest('.ant-col')).toHaveClass('ant-col-md-12');
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/plan/__tests__/PlansPage.test.tsx`
Expected: FAIL。

- [x] **Step 3: 逐页改栅格**

- `PlanDrawer`：名称/适用对象、价格/周期、赠送/包含积分、有效期/席位两列；在售开关通栏。
- `ChannelConnectionForm`：供应商标识/渠道名称两列；API 地址通栏；协议/密钥两列，密钥在编辑态通栏。
- `CapabilitiesPage` 新建能力：类型/名称、发布者/摘要两列；摘要实际使用 TextArea 时通栏。
- `DefinitionEditor`：类型/名称、发布者/摘要两列；人设、绑定、权限、授权、团队 Tabs 内容通栏。
- `ExpertImportPage`：步骤与上传保持单列；转换预览卡片使用 `xs=24 lg=12`，每个卡片内部字段保持纵向。

- [x] **Step 4: 跑绿**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/plan/__tests__/PlansPage.test.tsx src/domains/platform/model/__tests__/ModelPages.test.tsx src/domains/platform/catalog/__tests__/CapabilitiesPage.test.tsx src/domains/platform/expert/__tests__/ExpertsPage.test.tsx && pnpm typecheck`
Expected: PASS。

---

### Task 7: 策略、工作台与组织迁入布局及状态机

**Files:**
- Modify: `uwork-console/src/domains/enterprise/policy/PolicyPage.tsx`
- Modify: `uwork-console/src/domains/enterprise/workspace/WorkspacePage.tsx`
- Modify: `uwork-console/src/domains/platform/migration/OrgMigrationPage.tsx`
- Test: `uwork-console/src/domains/enterprise/policy/__tests__/PolicyPage.test.tsx`
- Test: `uwork-console/src/domains/enterprise/__tests__/EnterprisePages.test.tsx`
- Test: `uwork-console/src/domains/platform/migration/__tests__/OrgMigrationPage.test.tsx`

**Interfaces:**
- Consumes: `MetricGrid`、`FormGrid`。
- Produces: 组织迁入显式提交、可取消、错误可见；策略/工作台主次布局。

- [x] **Step 1: 写失败请求状态机测试**

```tsx
function renderOrgMigration() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <OrgMigrationPage />
    </QueryClientProvider>,
  );
}

it('组织 ID 输入不触发请求，显式查询只发一次', async () => {
  const fetchMock = vi.fn(async () => jsonResponse(200, DASHBOARD));
  vi.stubGlobal('fetch', fetchMock);
  renderOrgMigration();
  await userEvent.type(screen.getByPlaceholderText('组织 ID'), 'orgmissing00001');
  const migrationCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('/org-migrations/'));
  expect(migrationCalls()).toHaveLength(0);
  await userEvent.click(screen.getByRole('button', {name: '查看看板'}));
  await waitFor(() => expect(migrationCalls()).toHaveLength(1));
});

it('404 显示行内错误并保留重试', async () => {
  const fetchMock = vi.fn(async () => jsonResponse(404, {
    type: 'about:blank', title: '未找到', status: 404, code: 'ORG_NOT_FOUND',
    detail: '组织不存在', trace_id: 'trace-1',
  }));
  vi.stubGlobal('fetch', fetchMock);
  renderOrgMigration();
  await userEvent.type(screen.getByPlaceholderText('组织 ID'), 'orgmissing00001');
  await userEvent.click(screen.getByRole('button', {name: '查看看板'}));
  expect(await screen.findByText(/组织不存在/)).toBeInTheDocument();
  expect(screen.getByRole('button', {name: '重试'})).toBeInTheDocument();
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/migration/__tests__/OrgMigrationPage.test.tsx`
Expected: FAIL。

- [x] **Step 3: 改组织迁入**

- 输入值只更新 state，不进入 queryKey；点击“查看看板”才设置 `submittedOrgId`。
- query `enabled: submittedOrgId.length > 0`；输入变化时 `cancelQueries` 旧请求。
- 新增 `isError/error` 行内 Alert、重试、清空。
- 四项指标改 `MetricGrid columns={4}`。
- 查询输入与按钮同一行，名单表通栏。

- [x] **Step 4: 改策略与工作台**

- `PolicyPage`：模型白名单通栏；自定义能力/并发上限两列；保存动作固定底部。
- `WorkspacePage`：席位三指标保持三列；额度水位 `lg=16`、快捷入口 `lg=8`；快捷入口改纵向按钮列表。

- [x] **Step 5: 跑绿**

Run: `cd uwork-console && pnpm exec vitest run src/domains/enterprise/policy/__tests__/PolicyPage.test.tsx src/domains/enterprise/__tests__/EnterprisePages.test.tsx src/domains/platform/migration/__tests__/OrgMigrationPage.test.tsx && pnpm typecheck`
Expected: PASS。

---

### Task 8: 运营概览固定栅格与数据新鲜度

**Files:**
- Modify: `uwork-console/src/domains/platform/overview/OverviewPage.tsx`
- Modify: `uwork-console/src/components/MetricCard.tsx`
- Test: `uwork-console/src/domains/platform/overview/__tests__/OverviewPage.test.tsx`
- Test: `uwork-console/src/components/__tests__/SharedComponents.test.tsx`

**Interfaces:**
- Consumes: `MetricGrid`。
- Produces: 三组指标等宽；页头显示最早成功源的数据截至时间；长值可换行。

- [x] **Step 1: 写失败测试**

```tsx
function stubOverviewFetch() {
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    const target = String(url);
    if (target === '/api/v1/admin/channels') return jsonResponse(200, []);
    if (target === '/api/v1/admin/plans') return jsonResponse(200, []);
    if (target === '/api/v1/pricing') return jsonResponse(200, {rate_version: 0, models: []});
    if (target === '/api/v1/admin/reconcile/daily') return jsonResponse(200, {healthy: true, violations: []});
    if (target === '/api/v1/admin/reconcile/hourly') return jsonResponse(200, {healthy: true, frozen_subjects: []});
    if (target === '/api/v1/admin/reconcile/unpaired') return jsonResponse(200, {items: [], total: 0});
    return jsonResponse(200, {items: [], total: 0});
  }));
}

it('概览指标使用固定四列/三列栅格', async () => {
  stubOverviewFetch();
  const {container} = renderOverview();
  expect(await screen.findByText('已发布制品')).toBeInTheDocument();
  expect(container.querySelectorAll('.ant-col-lg-6').length).toBeGreaterThanOrEqual(4);
  expect(container.querySelectorAll('.ant-col-lg-8').length).toBeGreaterThanOrEqual(3);
});

it('展示数据截至时间', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-11-29T08:00:00Z').getTime());
  stubOverviewFetch();
  renderOverview();
  expect(await screen.findByText(/数据截至/)).toBeInTheDocument();
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/overview/__tests__/OverviewPage.test.tsx`
Expected: FAIL。

- [x] **Step 3: 改栅格与新鲜度**

- 每组根据项数使用 `MetricGrid columns={group.items.length === 3 ? 3 : 4}`。
- 计算所有成功查询 `dataUpdatedAt` 的最小值，显示“数据截至 HH:mm:ss”；无成功源时显示“等待数据”。
- 任一治理源失败时保留现有 Alert，并标注“部分源非最新”。
- `MetricCard` 长文本使用 `overflowWrap: 'anywhere'`、`whiteSpace: 'normal'`，不撑破卡片。

- [x] **Step 4: 跑绿**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/overview/__tests__/OverviewPage.test.tsx src/components/__tests__/SharedComponents.test.tsx && pnpm typecheck`
Expected: PASS。

---

### Task 9: 运营端响应式表格、保存安全区与邮件摘要

**Files:**
- Modify: `uwork-console/src/components/DataTable.tsx`
- Modify: `uwork-console/src/domains/platform/model/ModelsPage.tsx`
- Modify: `uwork-console/src/domains/platform/settings/SaveBar.tsx`
- Modify: `uwork-console/src/domains/platform/authconfig/AuthConfigPage.tsx`
- Modify: `uwork-console/src/domains/platform/platform/EmailConfigPage.tsx`
- Test: `uwork-console/src/domains/platform/model/__tests__/ModelPages.test.tsx`
- Test: `uwork-console/src/domains/platform/authconfig/__tests__/AuthConfigPage.test.tsx`
- Test: `uwork-console/src/domains/platform/platform/__tests__/EmailConfigPage.test.tsx`
- Test: `uwork-console/src/domains/platform/settings/__tests__/SystemSettingsPage.test.tsx`

**Interfaces:**
- Produces:
  - `DataTable` 新增 `scroll?: TableProps<T>['scroll']`
  - `SaveBarSpacer()` 组件
  - 邮件摘要短时间格式与骨架占位。

- [x] **Step 1: 写失败表格测试**

```tsx
it('模型表配置内部横向滚动，操作列 fixed right', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [adminModelFixture()])));
  const {container} = renderPage(<ModelsPage />);
  const action = await screen.findByRole('columnheader', {name: '操作'});
  expect(action).toHaveClass('ant-table-cell-fix-right');
  expect(container.querySelector('.ant-table-content')).toHaveStyle({overflowX: 'auto'});
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx`
Expected: FAIL。

- [x] **Step 3: 改 DataTable 与模型表**

- `DataTable` 透传 `scroll`。
- `ModelsPage` 操作列 `fixed: 'right'`，表 `scroll={{x: 1130}}`。
- 主内容不再承担表格横向溢出。

- [x] **Step 4: 改保存安全区**

```tsx
export function SaveBarSpacer() {
  const {token} = theme.useToken();
  return <div aria-hidden style={{height: token.controlHeightLG + token.paddingLG * 2}} />;
}
```

在 Auth/Email 的 `SaveBar` 后各放一个 `SaveBarSpacer`；最后字段可滚到保存条上方。

- [x] **Step 5: 改邮件摘要与骨架**

- `updated_by` 与 `updated_at` 拆成两行；时间用本地短格式 `YYYY-MM-DD HH:mm`。
- loading 时先渲染四个 `MetricCard loading` 占位，避免 summary 返回后整组下移。
- 保留凭证仅“已配置/未配置”，不回显明文。

- [x] **Step 6: 跑绿**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx src/domains/platform/authconfig/__tests__/AuthConfigPage.test.tsx src/domains/platform/platform/__tests__/EmailConfigPage.test.tsx src/domains/platform/settings/__tests__/SystemSettingsPage.test.tsx && pnpm typecheck`
Expected: PASS。

- [ ] **Step 7: 浏览器量测**

1024×900：保存条与任意字段矩形交集=0，最后字段可滚到保存条上方；邮件摘要主内容 `scrollWidth=clientWidth`；模型表主内容 `scrollWidth=clientWidth`。

---

### Task 10: 运营端主题、登录与键盘无障碍

**Files:**
- Modify: `uwork-console/src/domains/platform/settings/SystemSettingsPage.tsx`
- Modify: `uwork-console/src/theme/tokens.ts`
- Modify: `uwork-console/src/domains/platform/Login.tsx`
- Modify: `uwork-console/src/layout/AdminLayout.tsx`
- Modify: `uwork-console/src/components/MetricCard.tsx`
- Modify: `uwork-console/src/domains/platform/overview/OverviewPage.tsx`
- Test: `uwork-console/src/theme/__tests__/contrast.test.ts`
- Test: `uwork-console/src/theme/__tests__/ThemeProvider.test.tsx`
- Test: `uwork-console/src/domains/platform/__tests__/Login.test.tsx`
- Test: `uwork-console/src/domains/platform/overview/__tests__/OverviewPage.test.tsx`

**Interfaces:**
- Consumes: `useThemeMode()`。
- Produces: 深色 Menu 使用 dark token；placeholder 使用 Tertiary；登录画布随主题；点击项键盘可达。

- [x] **Step 1: 写失败对比度测试**

```ts
it('placeholder 使用 Tertiary，浅深均达到 AA', () => {
  const light = theme.getDesignToken({token: buildLightTokens()});
  const dark = theme.getDesignToken({token: buildDarkTokens(), algorithm: theme.darkAlgorithm});
  expect(contrastRatio(light.colorTextPlaceholder, light.colorBgContainer)).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(dark.colorTextPlaceholder, dark.colorBgContainer)).toBeGreaterThanOrEqual(4.5);
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/theme/__tests__/contrast.test.ts`
Expected: FAIL。

- [x] **Step 3: 改主题与设置分节**

- `buildLightTokens/buildDarkTokens` 增加 `colorTextPlaceholder = colorTextTertiary`。
- `SystemSettingsPage` 使用 `useThemeMode().resolved`，`<Menu theme={resolved === 'dark' ? 'dark' : 'light'}>`。
- 删除 `style={{background:'transparent'}}` 对 Menu 的硬编码覆盖。

- [x] **Step 4: 改登录页**

- 根容器 `background: token.colorBgLayout`。
- 标题使用 `Typography.Title level={1}`，字号 `token.fontSizeXL`，保持 20/600 视觉。
- 卡片继续使用 `colorBgContainer`。

- [x] **Step 5: 改键盘交互**

- `AdminLayout` 主题/用户 Dropdown 触发器改 `Button type="text"`，保留图标与文字，移除裸 span/Flex cursor。
- `MetricCard` 有 `onClick` 时补 `role="link"`、`tabIndex=0`、Enter/Space 触发。
- `OverviewPage` 待办/快捷入口改 `Button type="link"` 或 `Typography.Link`，移除可点击 div。

- [x] **Step 6: 跑绿与浏览器对比度**

Run: `cd uwork-console && pnpm exec vitest run src/theme/__tests__/contrast.test.ts src/theme/__tests__/ThemeProvider.test.tsx src/domains/platform/__tests__/Login.test.tsx src/domains/platform/overview/__tests__/OverviewPage.test.tsx && pnpm typecheck`
Expected: PASS；深色分节选中态≥4.5，placeholder≥4.5。

---

### Task 11: 运营端术语、帮助、空态与行操作

**Files:**
- Create: `uwork-console/src/components/HelpDrawer.tsx`
- Modify: `uwork-console/src/layout/AdminLayout.tsx`
- Modify: `uwork-console/src/domains/platform/ineffectiveness/IneffectivenessPage.tsx`
- Modify: `uwork-console/src/domains/platform/migration/ExpertImportPage.tsx`
- Modify: `uwork-console/src/domains/platform/accounts/AccountsPage.tsx`
- Test: `uwork-console/src/components/__tests__/HelpDrawer.test.tsx`
- Test: `uwork-console/src/domains/platform/ineffectiveness/__tests__/IneffectivenessPage.test.tsx`
- Test: `uwork-console/src/domains/platform/migration/__tests__/ExpertImportPage.test.tsx`
- Test: `uwork-console/src/domains/platform/accounts/__tests__/AccountsPage.test.tsx`
- Test: `uwork-console/src/__tests__/routing.test.tsx`

**Interfaces:**
- Produces:
  - `HelpDrawer({open,onClose,title,children})`
  - 路由 canonical title 映射。
  - 空表筛选上下文与清空动作。

- [x] **Step 1: 写失败文案与帮助测试**

```tsx
it('不生效率主标签不暴露内部字段名', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, {models: [row({})]})));
  renderPage();
  expect(await screen.findByText('glm-5')).toBeInTheDocument();
  expect(screen.queryByText('thinking_risk')).toBeNull();
  expect(screen.getByText('思考风险')).toBeInTheDocument();
});

it('帮助抽屉使用语义标题且可关闭', async () => {
  const onClose = vi.fn();
  render(<HelpDrawer open onClose={onClose} title="邮件服务帮助">先保存连接，再执行连接测试。</HelpDrawer>);
  expect(screen.getByRole('dialog', {name: '邮件服务帮助'})).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', {name: '关闭'}));
  expect(onClose).toHaveBeenCalledTimes(1);
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/ineffectiveness/__tests__/IneffectivenessPage.test.tsx`
Expected: FAIL。

- [x] **Step 3: 改术语与 canonical title**

- `param_ineffective` → “参数不生效”；`thinking_risk` → “思考风险”；`persona/bindings/team_config` → “人设/能力绑定/团队配置”。
- 内部字段仅保留在技术详情或 Tooltip。
- 导航项增加 `title`：菜单短称不变，面包屑/H1 使用完整名；专家导入统一“智能体定义导入”，账号统一“运营账号管理”。

- [x] **Step 4: 加页内帮助**

- 新建 `HelpDrawer`，顶栏放“帮助”按钮；`Drawer` 使用自定义 `closeIcon`，确保关闭按钮可访问名为“关闭”。
- 邮件服务、专家导入、组织迁入分别提供页内帮助内容，不猜外部 URL。
- 帮助内容写清前置条件、操作顺序、失败恢复与影响面。

- [x] **Step 5: 改空态与行操作**

- `IneffectivenessPage` 有筛选时显示“当前筛选无数据”＋“清空筛选”；无筛选时显示“暂无诊断事件”。
- `AccountsPage` 行操作移除 `size="small"`，使用默认 32px；保留 8px 间距与二次确认。

- [x] **Step 6: 跑绿**

Run: `cd uwork-console && pnpm exec vitest run src/components/__tests__/HelpDrawer.test.tsx src/domains/platform/ineffectiveness/__tests__/IneffectivenessPage.test.tsx src/domains/platform/migration/__tests__/ExpertImportPage.test.tsx src/domains/platform/accounts/__tests__/AccountsPage.test.tsx src/__tests__/routing.test.tsx && pnpm typecheck`
Expected: PASS。

---

### Task 11A: 运营端样式、组件与废弃 API 债务收敛

**Files:**
- Create: `uwork-console/src/components/SectionTitle.tsx`
- Create: `uwork-console/src/__guard__/styleGuard.test.ts`
- Modify: `uwork-console/src/domains/platform/authconfig/AuthConfigPage.tsx`
- Modify: `uwork-console/src/domains/platform/platform/EmailConfigPage.tsx`
- Modify: `uwork-console/src/domains/platform/migration/OrgMigrationPage.tsx`
- Modify: `uwork-console/src/domains/platform/migration/ExpertImportPage.tsx`
- Modify: `uwork-console/src/domains/platform/ineffectiveness/IneffectivenessPage.tsx`
- Modify: `uwork-console/src/domains/platform/reconcile/ReconcilePage.tsx`
- Modify: `uwork-console/src/domains/enterprise/policy/PolicyPage.tsx`
- Modify: `uwork-console/src/domains/enterprise/members/MembersPage.tsx`
- Modify: `uwork-console/src/domains/enterprise/workspace/WorkspacePage.tsx`
- Modify: `uwork-console/src/domains/platform/Login.tsx`
- Modify: `uwork-console/src/domains/platform/accounts/AccountsPage.tsx`
- Modify: `uwork-console/src/domains/platform/catalog/CapabilitiesPage.tsx`
- Modify: `uwork-console/src/domains/platform/expert/VersionHistory.tsx`
- Modify: `uwork-console/src/domains/platform/model/ModelConfigDrawer.tsx`
- Modify: `uwork-console/src/domains/platform/model/ModelPicker.tsx`
- Modify: `uwork-console/src/domains/platform/model/ModelPriceForm.tsx`
- Modify: `uwork-console/src/domains/platform/model/ProviderCostForm.tsx`
- Modify: `uwork-console/src/domains/platform/overview/OverviewPage.tsx`
- Modify: `uwork-console/src/domains/platform/reconcile/SubjectActions.tsx`
- Test: `uwork-console/src/components/__tests__/SharedComponents.test.tsx`
- Test: `uwork-console/src/domains/enterprise/__tests__/EnterprisePages.test.tsx`

**Interfaces:**
- Consumes: T11 的术语与帮助口径。
- Produces: `SectionTitle({title,description})`；运营端 feature 页零色值字面量、零裸数字样式、无废弃 AntD API。

- [x] **Step 1: 写失败样式守卫**

```ts
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

function walk(dir: string): string[] {
  return readdirSync(dir, {withFileTypes: true}).flatMap(entry => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

it('运营端 feature 页不写色值字面量与裸数字样式', () => {
  const files = walk('src/domains').filter(file => file.endsWith('.tsx') && !file.includes('/__tests__/'));
  const violations = files.flatMap(file => {
    const source = readFileSync(file, 'utf8');
    return [...source.matchAll(/style=\{\{[\s\S]*?\}\}/g)]
      .filter(block => /#[0-9a-f]{3,8}\b|rgba?\(|\b(?:width|height|margin|padding|fontSize|maxWidth|minWidth):\s*[1-9]\d*/i.test(block[0]))
      .map(block => `${file}: ${block[0].slice(0, 120)}`);
  });
  expect(violations).toEqual([]);
});
```

`walk/readFileSync` 使用 Node 官方 API；测试只扫 `domains`，不扫 theme/token 定义。

- [x] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/__guard__/styleGuard.test.ts`
Expected: FAIL，并输出具体文件与片段。

- [x] **Step 3: 抽取 SectionTitle 并改标题层级**

- 新建 `SectionTitle`，复用 Auth/Email 当前重复实现。
- 设置页卡片标题使用语义 h2；卡片内分区使用 h3；页面只保留一个 h1。
- 不改变现有文案与接口。

- [x] **Step 4: 收敛样式与组件**

- 内联布局优先改 `Flex/Row/Col/Space`；确需动态样式时只使用 token 或百分比。
- `OrgMigrationPage/ExpertImportPage/IneffectivenessPage/ReconcilePage` 的裸 `Table` 改 `DataTable`，保留原有列与分页。
- `Tag color="green|orange|red|blue"` 改 `StatusTag` 或 token 驱动 Tag。
- 运营端 `Alert message` 改 `title`，`Space direction` 改 `orientation`。

- [x] **Step 5: 跑绿**

Run: `cd uwork-console && pnpm exec vitest run src/__guard__/styleGuard.test.ts src/components/__tests__/SharedComponents.test.tsx src/domains/enterprise/__tests__/EnterprisePages.test.tsx src/domains/platform/migration/__tests__ src/domains/platform/ineffectiveness/__tests__ && pnpm typecheck`
Expected: PASS；控制台测试不再出现 AntD 废弃 API 告警。

---

### Task 12: 客户端侧栏标题与控件热区

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/components/SessionTree.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/shell.css`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/SessionList.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/__guard__/styleGuard.test.ts`

**Interfaces:**
- Produces: 分组标题横排且可省略；新建工作空间热区≥24×24；不恢复 64px 折叠分支。

- [x] **Step 1: 写失败样式契约测试**

```ts
it('会话分组标签允许占满可用宽度，标题单行省略', () => {
  const css = readFileSync('src/renderer/src/components/shell.css', 'utf8');
  expect(css).toMatch(/\.uw-conversation-group-head\s*\{[^}]*min-width:\s*0/s);
  expect(css).toMatch(/\.uw-conversation-group-head > button:first-child span\s*\{[^}]*white-space:\s*nowrap/s);
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/__guard__/styleGuard.test.ts`
Expected: FAIL。

- [x] **Step 3: 改 CSS 与结构**

```css
.uw-tree .ant-conversations-group-label {
  width: 100%;
  min-width: 0;
}
.uw-conversation-group-head {
  width: 100%;
  min-width: 0;
}
.uw-conversation-group-head > button:first-child {
  flex: 1;
  min-width: 0;
}
.uw-conversation-group-head > button:first-child span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.uw-tree .uw-conversation-group-add {
  width: var(--uw-space-6);
  height: var(--uw-space-6);
  flex: none;
}
```

- [x] **Step 4: 跑绿**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/SessionList.test.tsx src/renderer/src/__guard__/styleGuard.test.ts && pnpm typecheck`
Expected: PASS。

- [ ] **Step 5: 浏览器量测**

1280/1024 × 浅/深：分组标题不得逐字竖排；新建工作空间高度≥24；图标线 12px、文字线 36px 保持不变。

---

### Task 12A: 客户端键盘语义与样式债务

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/components/AppearanceGallery.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/WorkspaceMetaFields.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/ModelPicker.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/SessionTree.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/settings.css`
- Delete: `uwork-client/frontend/src/renderer/src/pages/capabilities.css`
- Delete: `uwork-client/frontend/src/renderer/src/pages/experts.css`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/AppearanceGallery.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/WorkspaceMetaFields.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/ModelPicker.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/SessionList.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/__guard__/styleGuard.test.ts`

**Interfaces:**
- Consumes: T12 的侧栏几何修复。
- Produces: 自定义 radio/listbox 支持方向键与焦点管理；会话行不再嵌套 role=button；客户端页面 CSS 债务只减不增。

- [x] **Step 1: 写失败键盘测试**

```tsx
it('外观画廊支持方向键切换并保持单一 Tab 停靠点', async () => {
  vi.stubGlobal('uwork', {settings: {setAppearance: vi.fn()}});
  appearanceStore.set('light');
  render(<AppearanceGallery />);
  const light = screen.getByRole('radio', {name: '浅色外观'});
  light.focus();
  await userEvent.keyboard('{ArrowRight}');
  expect(screen.getByRole('radio', {name: '深色外观'})).toHaveFocus();
  expect(appearanceStore.get()).toBe('dark');
});

it('模型选择器触发器声明展开状态并支持 Escape 关闭', async () => {
  wrapper(<ModelPicker models={[model('p1')]} value="p1" onChange={vi.fn()} />);
  const trigger = screen.getByRole('button', {name: '模型'});
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await userEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await userEvent.keyboard('{Escape}');
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/AppearanceGallery.test.tsx src/renderer/src/components/__tests__/ModelPicker.test.tsx`
Expected: FAIL。

- [x] **Step 3: 改键盘语义**

- `AppearanceGallery/WorkspaceMetaFields`：radio 组补 `role=radiogroup`、`aria-checked`、roving tabindex、ArrowLeft/Right/Up/Down、Home/End。
- `ModelPicker`：触发器补 `aria-haspopup=listbox/aria-expanded`；选项补 `role=option/aria-selected`；支持方向键、Enter、Escape，关闭后焦点回触发器。
- `SessionTree`：移除会话行容器的 `role=button`，标题激活与详情/菜单按钮保持独立原生交互；补行级 `aria-label`。

- [x] **Step 4: 清理样式债务**

- `settings.css` 的 raw px 优先改现有 `--uw-space-*`、`--uw-text-*`、`--uw-radius-*`；页面几何值保留具名类，不扩散。
- 全仓确认 `capabilities.css/experts.css` 无导入后删除。
- `styleGuard.test.ts` 增加 settings.css raw px 棘轮：只减不增，已有例外逐条登记。

```ts
it('settings.css raw px 只减不增', () => {
  const css = readFileSync('src/renderer/src/pages/settings.css', 'utf8');
  expect((css.match(/\b\d+px\b/g) ?? []).length).toBeLessThanOrEqual(23);
});
```

- [x] **Step 5: 跑绿**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/AppearanceGallery.test.tsx src/renderer/src/components/__tests__/WorkspaceMetaFields.test.tsx src/renderer/src/components/__tests__/ModelPicker.test.tsx src/renderer/src/components/__tests__/SessionList.test.tsx src/renderer/src/__guard__/styleGuard.test.ts && pnpm typecheck`
Expected: PASS。

---

### Task 13: 客户端模型长列表、弹窗与壳层稳定性

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/pages/settings/ModelsPage.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/models/ModelManagementModal.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/settings.css`
- Modify: `uwork-client/frontend/src/renderer/src/theme/tokens.css`
- Modify: `uwork-client/frontend/src/renderer/src/components/shell.css`
- Modify: `uwork-client/frontend/src/renderer/src/components/AppShell.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/QueryState.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/Settings.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/models/__tests__/ModelManagementModal.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/AppShell.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/queries/__tests__/QueryState.test.tsx`

**Interfaces:**
- Produces: 模型页可搜索/筛选；管理弹窗分页、限高、保存条固定；侧栏首帧使用本地缓存避免异步位移。

- [x] **Step 1: 写失败测试**

```tsx
import type {UseQueryResult} from '@tanstack/react-query';

it('模型管理支持搜索与分页', async () => {
  stubBridge({models: Array.from({length: 30}, (_, index) => platformModel(`p${index + 1}`))});
  renderModal();
  expect(await screen.findByRole('searchbox')).toBeInTheDocument();
  expect(document.querySelector('.ant-pagination-item-2')).toBeInTheDocument();
});

it('QueryState 加载区暴露 aria-busy', () => {
  const pendingQuery = {isPending: true, isError: false, data: undefined} as unknown as UseQueryResult<unknown, Error>;
  const {container} = render(<QueryState query={pendingQuery}>{() => null}</QueryState>);
  expect(container.querySelector('[aria-busy="true"]')).toBeInTheDocument();
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/models/__tests__/ModelManagementModal.test.tsx src/renderer/src/queries/__tests__/QueryState.test.tsx`
Expected: FAIL。

- [x] **Step 3: 改模型页与弹窗**

- `ModelsPage` 增加 `Input.Search` 与可用状态 `Select`；默认列表仍只展示平台模型。
- `ModelManagementModal` 增加搜索、`pagination={{pageSize:20}}`。
- `tokens.css` 新增 `--uw-model-modal-max: calc(100vh - 180px)`；Modal body 与 `.uw-model-table-wrap` 使用该 token，`overflowY:auto`。
- `.uw-model-savebar` 改 `position:sticky; bottom:0`，使用现有 token。
- 空结果提供“清空搜索/筛选”。

- [x] **Step 4: 改壳层首帧**

- `AppShell` 首帧从 `localStorage.getItem('uw-sidebar-collapsed')` 读取缓存；IPC 查询返回后校正。
- toggle 时同步写 localStorage。
- `data-ready` 在持久值确认前禁用宽度 transition，避免动画式跳动。
- `QueryState` pending 返回 `<div aria-busy="true"><Skeleton .../></div>`。

- [x] **Step 5: 跑绿**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/__tests__/Settings.test.tsx src/renderer/src/components/models/__tests__/ModelManagementModal.test.tsx src/renderer/src/components/__tests__/AppShell.test.tsx src/renderer/src/queries/__tests__/QueryState.test.tsx && pnpm typecheck`
Expected: PASS。

---

### Task 14: 客户端异常态、空态、组织与注册恢复

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/pages/Knowledge.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/QueryState.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/Experts.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/Capabilities.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/Organization.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/Register.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/Knowledge.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/queries/__tests__/QueryState.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/OrganizationAudit.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/AuthForms.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/__tests__/Capabilities.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/__tests__/Experts.test.tsx`

**Interfaces:**
- Produces:
  - `QueryState` 新增 `emptyTitle?: string`、`emptyDescription?: string`、`emptyAction?: ReactNode`、`onRefresh?: () => void`。
  - 注册失败聚焦首个错误字段。
  - 组织空态提供页内开通步骤与刷新。

- [x] **Step 1: 写失败测试**

```tsx
it('知识库嵌入不可用提供重试与排障说明，不暴露嵌入工厂', () => {
  stubBridge();
  renderKnowledge();
  expect(screen.queryByText(/嵌入工厂/)).toBeNull();
  expect(screen.getByRole('button', {name: '重试'})).toBeInTheDocument();
  expect(screen.getByText('排障说明')).toBeInTheDocument();
});

it('注册空提交聚焦首个错误字段', async () => {
  vi.stubGlobal('uwork', {auth: {getLastAccount: () => Promise.resolve({email: null})}});
  wrap(<Register />);
  await userEvent.click(screen.getByRole('button', {name: '注册并登录'}));
  await waitFor(() => expect(screen.getByLabelText('邮箱')).toHaveFocus());
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/__tests__/Knowledge.test.tsx src/renderer/src/pages/__tests__/AuthForms.test.tsx`
Expected: FAIL。

- [x] **Step 3: 改 QueryState 与页面**

- `QueryState` empty 支持标题、说明、动作；error 继续显示产品文案与重试。
- `Knowledge`：警告改“当前嵌入服务尚不可用”；动作“重试”调用 `list.refetch()`；“排障说明”用 Collapse 展示管理员检查项，不出现“工厂/本轮界面”。
- 文档错误原因经 `copy/errors.ts` 映射；原始信息仅进可展开技术详情。
- `Experts/Capabilities` 空态区分空目录/筛选无结果，提供刷新/清空筛选。
- `Knowledge/Organization/Experts/Capabilities` 页头统一改共享 `PageHeader`，删除手写重复页头结构。
- `Organization` 授权模型 `Tag color="blue"` 改 token 驱动 Tag；空态增加“查看开通步骤”Modal 与“刷新状态”。

- [x] **Step 4: 改注册表单**

- 验证码 `validateTrigger={["onChange","onBlur"]}`。
- `Form` 增加 `scrollToFirstError` 与 `onFinishFailed`，聚焦首个 `hasError` 字段。
- 使用 `Form.useWatch` 监听三字段，空值/格式错误时禁用提交；提交中保持 loading。

- [x] **Step 5: 跑绿**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/__tests__/Knowledge.test.tsx src/renderer/src/queries/__tests__/QueryState.test.tsx src/renderer/src/pages/__tests__/OrganizationAudit.test.tsx src/renderer/src/pages/__tests__/AuthForms.test.tsx src/renderer/src/__tests__/Capabilities.test.tsx src/renderer/src/__tests__/Experts.test.tsx && pnpm typecheck`
Expected: PASS。

---

### Task 15: 客户端术语与设置标题收敛

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/pages/billing/BillingPage.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/billing/UsageTab.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/settings/AboutPage.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/settings/AppearancePage.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/SettingsNav.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/Billing.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/Appearance.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/Settings.test.tsx`

**Interfaces:**
- Produces: 产品界面统一“积分”；每页一个主标题；说明不重复。

- [x] **Step 1: 写失败测试**

```tsx
it('用量页不再出现 Credits', async () => {
  renderBilling({account_id: 'acct00000001', balance: '10.0000', lots: []});
  expect(await screen.findByText('当前余额')).toBeInTheDocument();
  expect(screen.queryByText(/Credits/)).toBeNull();
  expect(screen.getAllByText(/积分/).length).toBeGreaterThan(0);
});

it('关于页只有一个关于与更新主标题', async () => {
  vi.stubGlobal('uwork', windowUwork());
  renderSettings('about');
  expect(await screen.findByText(/当前版本/)).toBeInTheDocument();
  expect(screen.getAllByText('关于与更新')).toHaveLength(1);
  expect(screen.getByText('版本与更新')).toBeInTheDocument();
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/__tests__/Billing.test.tsx src/renderer/src/pages/__tests__/Settings.test.tsx`
Expected: FAIL。

- [x] **Step 3: 改文案**

- `BillingPage/UsageTab`：`Credits` 全部改“积分”；URL、接口字段、测试夹具中的技术字段不改。
- `AboutPage` 卡片标题改“版本与更新”。
- `AppearancePage` 删除与副标题重复的“仅对本设备生效”。
- `SettingsNav` 保持路由短称，页面 H1 使用完整名。

- [x] **Step 4: 跑绿**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/__tests__/Billing.test.tsx src/renderer/src/pages/__tests__/Appearance.test.tsx src/renderer/src/pages/__tests__/Settings.test.tsx && pnpm typecheck`
Expected: PASS。

---

### Task 16: 客户端首帧与冷启动门

**Files:**
- Modify: `uwork-client/frontend/src/main/index.ts`
- Modify: `uwork-client/frontend/scripts/cold-start.sh`
- Test: `uwork-client/frontend/src/main/__tests__/first-run.test.ts`

**Interfaces:**
- Produces: BrowserWindow `show:false`，`ready-to-show` 后显示；冷启动脚本测量“进程起点→首帧可显示”，3 次均≤3000ms，否则退出 1。

- [x] **Step 1: 写失败窗口配置测试**

```ts
it('主窗口等待 ready-to-show 再显示', () => {
  const source = readFileSync('src/main/index.ts', 'utf8');
  expect(source).toContain('show: false');
  expect(source).toContain("win.once('ready-to-show'");
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/first-run.test.ts`
Expected: FAIL。

- [x] **Step 3: 改主窗口**

```ts
const win = new BrowserWindow({
  width: 1280,
  height: 820,
  minWidth: 960,
  minHeight: 640,
  show: false,
  titleBarStyle: process.platform === 'darwin' ? 'hidden' : 'default',
  trafficLightPosition: {x: 16, y: 18},
  backgroundColor: appearanceSeed === 'dark' ? '#131813' : '#ece8df',
  webPreferences: {preload: path.join(__dirname, '..', 'preload', 'index.js')},
});
win.once('ready-to-show', () => {
  win.show();
  if (coldStartBench) {
    console.log(`COLD_START_MS=${Math.round(performance.now() - coldStartBegin)}`);
    app.exit(0);
  }
});
```

删除当前 `loadURL/loadFile` 后立即打印 `COLD_START_MS` 的 bench 块，避免把“页面加载完成”冒充“首帧可显示”。

- [x] **Step 4: 改冷启动脚本阈值**

在 `cold-start.sh` 中保留三次采样，新增：

```bash
max_ms=0
for ms in "${runs[@]}"; do
  if (( ms > max_ms )); then max_ms=$ms; fi
done
if (( max_ms > 3000 )); then
  echo "cold-start gate failed: max=${max_ms}ms > 3000ms" >&2
  exit 1
fi
```

- [x] **Step 5: 跑目标测试与真实冷启动**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/first-run.test.ts && pnpm typecheck && ./scripts/cold-start.sh`
Expected: 测试通过；三次均≤3000ms。若环境噪音导致超时，记录样本并归因，不修改阈值掩盖问题。

---

### Task 17: 修复并升级 UI 审计门

**Files:**
- Modify: `scripts/dom-audit.js`
- Create: `scripts/console-dom-audit.js`
- Modify: `Makefile`
- Test: `scripts/__tests__/dom-audit-routes.test.mjs`（若仓库无 Node 测试框架，则用 `node --test`）

**Interfaces:**
- Produces:
  - `make client-ui-audit` 覆盖当前 `/settings/capabilities`、`/settings/experts`，不再要求 `/library`。
  - `make console-ui-audit` 为显式凭证命令，不进无凭证 `make check`。

- [x] **Step 1: 写失败路由测试**

先创建测试目录：

```bash
mkdir -p scripts/__tests__
```

```js
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';

test('审计路由来自当前 routes.ts 且不要求旧 library', () => {
  const source = readFileSync('uwork-client/frontend/src/renderer/src/routes.ts', 'utf8');
  const audit = readFileSync('scripts/dom-audit.js', 'utf8');
  assert.match(source, /\/settings\/capabilities/);
  assert.doesNotMatch(audit, /\/library/);
});
```

- [x] **Step 2: 跑红**

Run: `node --test scripts/__tests__/dom-audit-routes.test.mjs`
Expected: FAIL。

- [x] **Step 3: 改客户端审计**

- 删除 `/library` 分支与 requiredRoutes。
- 增加 `/settings/capabilities`、`/settings/experts` 的空/错/加载态。
- 增加模型管理弹窗首屏、保存条 sticky、分组标题单行、输入区四向间隙断言。
- 控制台 error/warning/exception 仍作为失败。

- [x] **Step 4: 新增运营端审计脚本**

`console-dom-audit.js` 要求：

- 环境变量 `CONSOLE_UI_AUDIT_URL`（默认 `http://127.0.0.1:5180`）与 `CONSOLE_OPS_TOKEN`；缺失立即退出 2，不静默跳过。调用前需单独启动 `uwork-console pnpm dev`，脚本不隐式启动服务。
- 使用临时 Chrome profile，仅访问本地 URL；令牌只写该隔离 profile 的 `localStorage.console_ops_access_token`，不输出。
- 路由：`/ops/overview`、`/ops/models`、`/ops/settings/auth`、`/ops/settings/mail`、`/ops/orgs/migration`、`/ops/ineffectiveness`、`/ops/migration/experts`。
- 断言：1024 主内容横向溢出=0；模型操作列可达；保存条不覆盖字段；深色分节/placeholder 对比度≥4.5；概览卡宽等分；组织 ID 显式查询最多 1 请求。
- 输出 JSON 到 `docs/reports/assets/console-ui-systematic-remediation-2026-11/`，任一断言失败退出 1。

- [x] **Step 5: 接 Makefile**

```make
console-ui-audit:
	node scripts/console-dom-audit.js
```

同时把 `console-ui-audit` 加入 `.PHONY`。

不加入默认 `check`，避免无凭证环境假红或假绿。

- [x] **Step 6: 跑绿**

Run: `node --test scripts/__tests__/dom-audit-routes.test.mjs && make client-ui-audit`
Expected: PASS。

---

### Task 18: 全量回归、真实验收与报告

**Files:**
- Create: `docs/reports/verify-client-console-ui-remediation-2026-11.md`
- Modify: `docs/README.md`
- Modify: `docs/plans/client-console-ui-systematic-remediation-2026-11.md`

**Interfaces:**
- Consumes: T0～T17 全部交付。
- Produces: 可复现验证报告，明确通过、阻断、未执行。

- [x] **Step 1: 跑静态与自动化门**

```bash
set -euo pipefail
make guardrails
kernel_root="$(mktemp -d)"
trap 'rm -rf "$kernel_root"' EXIT
UWORK_DATA_ROOT="$kernel_root" make kernel-test
make kernel-lint
make client-check
make console-check
make cloud-test
make client-ui-audit
(cd uwork-client/frontend && pnpm build)
(cd uwork-console && pnpm build)
git diff --check
```

Expected: 全部退出码 0；不用管道掩盖退出码。

- [x] **Step 2: 跑默认窗口专项**

```bash
set -euo pipefail
(cd uwork-server && mvn -q -Dtest=ModelWindowPolicyTest,ModelAdapterServiceTest,AdminModelControllerTest,ModelAdminIT test)
(cd uwork-client/backend && uv run pytest tests/test_capability_registry.py tests/test_model_preference.py tests/test_commercial_domain_reset.py -q)
(cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/models/__tests__/ModelManagementModal.test.tsx)
(cd uwork-console && pnpm exec vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx)
```

Expected: 全部通过；当前生产 Java/TS/Python/JSON 源码不再出现 `default_window_ratio`，历史 Flyway 迁移与“拒绝旧字段”测试除外。

- [ ] **Step 3: 跑运营端浏览器审计**

Run: `CONSOLE_OPS_TOKEN="${CONSOLE_OPS_TOKEN:?请先设置本地运营令牌}" make console-ui-audit`
Expected: 退出码 0；报告记录 1440/1024 × 浅/暗全部通过。令牌不写入报告。

- [ ] **Step 4: 真实 Electron 验收**

- 登录、新会话、模型选择、模型管理 tokens 滑杆、用户覆盖后下一轮生效。
- 添加 BYOK 模型（OpenAI/Anthropic 各一，需用户提供真实密钥）并确认免积分、重启后可用。
- 侧栏展开/折叠键盘焦点、分组标题、输入区四向间隙。
- 生产包冷启动三次≤3000ms。
- Windows 真机未执行时明确写“未验证”，不冒充通过。

- [ ] **Step 5: 补未覆盖状态**

- 客户端：有会话、组织成员、市场有目录、注册成功态。
- 运营端：智能体上传预览/移除、真实 SMTP 仅连接测试（不发送邮件）、长列表。
- 未执行项写原因与下一步。

- [x] **Step 6: 输出报告**

报告必须包含：

1. 每个 Task 的命令、退出码、证据路径。
2. C1～C12、O1～O16、L1～L9、W1、G1、A1～A4 的逐项闭环状态。
3. 浏览器几何量与对比度实测。
4. 未执行项、环境归因、剩余风险。
5. 明确“未提交/未推送”状态，除非用户后续授权。

- [x] **Step 7: 更新导航并复核**

在 `docs/README.md` 登记验证报告；在本计划勾选全部任务；运行 `make terms && make doc-links && git diff --check`。

---

## 3. 验收矩阵

| 类别 | 验收线 | 证据 |
|---|---|---|
| 默认窗口 | 1M→200K；128K→115200；未知→null | 云端/内核/客户端单测 |
| 管理端默认体验 | 只提交 `is_available/default_level`；旧比例字段 400 | ModelAdminIT、抽屉测试 |
| 用户偏好 | 已有 `window_tokens` 不迁移、不覆盖 | 内核/客户端回归 |
| 模型抽屉 | 1024×900 首屏出现用户价格；无窗口比例控件 | 浏览器 JSON |
| 栅格 | 表单桌面两列、窄屏单列；指标等宽 | 组件测试＋浏览器 |
| 组织迁入 | 输入 0 请求；显式查询 1 请求；404 可见可重试 | 组件测试＋网络记录 |
| 模型表 | 1024 主内容横向溢出=0；操作列可达 | 浏览器 JSON |
| 设置页 | 保存条与字段重叠=0；邮件摘要不溢出 | 浏览器 JSON |
| 主题 | 深色分节≥4.5；placeholder≥4.5；登录画布同主题 | token 测试＋计算色 |
| 客户端侧栏 | 标题横排；新建空间热区≥24；焦点接续 | DOM 审计＋真实 Electron |
| 客户端异常态 | 知识库无内部术语且有恢复；组织空态有下一步 | 组件测试＋走查 |
| 术语 | 产品界面 Credits=0；内部字段主标签=0 | grep＋组件测试 |
| 冷启动 | 生产包三次均≤3000ms | cold-start.sh |
| 门禁 | client-ui-audit 当前路由全绿；console-ui-audit 显式凭证全绿 | 命令退出码＋JSON |

---

## 4. 非目标与风险控制

- 不做整套主题重做，不引第二套 UI 库，不新增图表库。
- 不改变压缩算法、输出保留比例或计费链路；只改变平台默认窗口的输入形态。
- 不保留 `default_window_ratio` 双轨；未发布版本直接删除旧名。
- 不自动重置开发库；V8 仅在授权环境由 Flyway 执行。
- 不新增需要真实凭证的默认 CI 门；运营端浏览器审计显式传令牌。
- 每个批次结束先复核 diff 与证据；提交、推送、合并必须另获用户授权。
