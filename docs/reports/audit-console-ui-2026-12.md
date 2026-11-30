# 运营端控制台 UI 几何与浮层走查（2026-12）

- **生成时间**：2026-12-01（本地日期）
- **走查对象**：运营端 `/ops/*` 13 条路由 ＋ 关键浮层（渠道管理抽屉、模型配置抽屉、套餐抽屉等）
- **代码基线**：main `ce6a831`（含本轮改动前状态）
- **走查模式**：浏览器实测量测（DOM 几何、颜色对比度、控制台告警）＋ 交互复现
- **视口矩阵**：375 / 1024 / 1440 × 浅色 / 深色
- **工具**：仓内 `scripts/console-dom-audit.js`（headless Chrome + CDP，`make console-ui-audit` 入口）；交互复现用浏览器 DevTools 协议量测
- **原始数据**：[assets/console-ui-systematic-remediation-2026-11/console-ui-audit.json](assets/console-ui-systematic-remediation-2026-11/console-ui-audit.json)

> 本报告只记录可定位、可复测的问题与处置结论，不给整体评分。严重度采用 blocker / major / minor。

## 1. 结论

- 用户报障的「渠道抽屉表头滚动错位 ＋ 抽屉宽度不对」已定位为**同一个根因的两面**：候选表列宽合计 696px 超出 720 抽屉内容区 672px，表头容器 `overflow hidden` 被裁、表体可见溢出；同时表格未设内部滚动区，AntD 吸顶表头按窗口定位计算偏移后悬停在抽屉内容之上。已按「列宽合计＝内容区宽 ＋ 表格自带滚动区 ＋ 浮层内不做吸顶」处置。
- 本轮共 6 项发现全部处置，审计脚本由 **48 项失败收敛为 0 项通过**。
- 发现一项此前未被发现的**深色主题对比度缺陷**（侧栏选中态 1.68:1，不达 AA）：`docs/design/console-ui.md` §3.7 登记的深色 Menu 覆盖用的是 AntD 6 已废弃的 `darkItemSelectedColor/darkItemSelectedBg`，而 AntD 6 的 Menu 一律走 `ant-menu-light` 变体、只消费 `itemSelectedColor/itemSelectedBg`——覆盖值写对了但没生效，既有用例又只断言 token 值，于是漏检。

## 2. 发现与处置

### 2.1 blocker · 渠道抽屉候选表：表头脱离表格悬停、末列被裁、抽屉整体滚动

- **页面路径**：`/ops/model/channels` → 渠道卡「编辑渠道」→ 管理渠道抽屉
- **量测值（处置前）**
  - 候选表内层 `table` 宽 **696px**，抽屉内容区 **672px** → 溢出 **24px**；表头容器 `.ant-table-header` 宽 672（`overflow hidden`，裁掉 24px），表体 `.ant-table-body` 宽 696（可见溢出到抽屉内边距之外）。
  - 表头 holder 计算样式 `position: sticky; top: 81px`（按窗口定位计算，非抽屉体）→ 抽屉体滚动时表头**停在抽屉顶部不动**，行内容从其下方穿过，视觉上表头与首行文字重叠。
  - 抽屉体 `scrollHeight` **12521px** / `clientHeight` 795px → 抽屉在滚 192 行候选列表，列表没有自己的滚动区。
  - 末列「平台模型」输入框右边界越出抽屉内容区，被抽屉右内边距切断。
- **判定**：AntD 6 吸顶表头按「页面滚动容器」计算偏移，浮层内不可用；表格宽度与容器不等即产生表头裁剪/表体溢出的错位。
- **处置**
  - `docs/design/console-ui.md` §5.6 增补「浮层内表格」口径：列宽合计＝内容区宽、长列表自带滚动区（`scroll={{x,y}}`）、表头随列表固定不做整层吸顶、浮层体不产生横向滚动；§6 增补 `DataTable` 自带滚动区时不叠加吸顶；§7.3.1 登记渠道抽屉 880 档与两张表的滚动区高度。
  - 抽屉宽度 720 → **880**（`DetailDrawer` 宽度档位增补 880；内容区 880−48＝**832**）。
  - 新增 `uwork-console/src/domains/platform/model/channelLayout.ts` 作几何单源：抽屉宽、内容区宽、两张表的列宽（候选 48/240/296/248、已添加 240/382/210，合计均为 832）、滚动区高度（候选 360、已添加 240）。
  - 两张表加 `scroll={{x: 832, y: …}}` → 列表内部滚动、表头与表体同宽同列。
  - `DataTable` 在 `scroll.y` 存在时不再叠加吸顶（浮层内表头随内容滚动，不脱离表格）。
- **复测（处置后）**：1440/1024 下表内层 832＝容器 832（overflowX 0）、表头 holder `position: static`、抽屉体 `scrollHeight` 1229px（滚动量 435px）、抽屉体横向溢出 0；768/375 下抽屉全宽、表格在自身区域横向滚动、抽屉体横向溢出 0。

### 2.2 major · 深色侧栏选中态对比度 1.68:1（不达 AA）

- **页面路径**：全部 `/ops/*`（深色）
- **量测值**：`.ant-menu-item-selected` 文字 `rgb(29,70,144)` 配底色 `rgb(23,38,64)` → 对比度 **1.68:1**（AA 需 ≥4.5）。
- **归因**：AntD 6 的 Menu 渲染 `ant-menu-light` 变体，选中态只消费 `itemSelectedColor/itemSelectedBg`；§3.7 登记的深色覆盖写的是已废弃的 `darkItemSelectedColor/darkItemSelectedBg`，实测 CSS 变量 `--ant-menu-dark-item-selected-color: #85a3c6` 存在但无规则引用；而生效的 `--ant-menu-item-selected-color` 仍是 `colorPrimary`（深蓝）。既有单测只断言 token 值，未覆盖真实生效路径。
- **处置**：`uwork-console/src/theme/tokens.ts` 改用 v6 生效的 `itemSelectedColor: darkPalette[8] (#85a3c6)` ＋ `itemSelectedBg: controlItemBgActive (#172640)` → **5.80:1**；同步改写 `src/theme/__tests__/contrast.test.ts`（改为断言生效 token ＋ 实测比值，并保留「不覆盖时不达 AA」的回归护栏）。
- **复测**：深色侧栏选中项实测 5.80:1，截图确认可读。

### 2.3 major · 运营账号页 1024 宽主内容横向溢出 18px

- **页面路径**：`/ops/accounts`
- **量测值**：主内容 `clientWidth 784` / `scrollWidth 802`；行操作「停用」按钮右边界 **1042** > 视口 1024，末位按钮被切。
- **归因**：账号表六列未定宽且无内部横向滚动区，操作列两个按钮的最小内容宽把表撑破主内容。
- **处置**：列定宽（邮箱 260 / 姓名 120 / 状态 110 / 平台角色 120 / 创建时间 160 / 操作 200）＋ `scroll={{x: 970}}` ＋ 操作列 `fixed: 'right'`（与 `/ops/models` 表同模式）。
- **复测**：主内容横向溢出 0；表格横向滚动收进表格内部。

### 2.4 minor · 组织迁入页 375 宽横向溢出 18px

- **页面路径**：`/ops/orgs/migration`
- **量测值**：组织 ID 输入框定宽 280px，右边界 **393** > 视口 375。
- **处置**：输入框改 `maxWidth`（与账号页检索框同口径，窄屏自适应）。
- **复测**：375 宽主内容横向溢出 0。

### 2.5 minor · 浮层内表格吸顶表头（同类缺陷，其它浮层）

- **页面路径**：`/ops/models` → 模型配置抽屉（分时价表、供应商成本表）
- **判定**：浮层内 `DataTable` 默认吸顶，表头会像 2.1 一样悬停在浮层内容之上。
- **处置**：这两张表传 `sticky={false}`（表头随抽屉内容滚动，不脱离表格）。
- **边界**：能力详情、版本历史、确认变更等浮层用的是不带 sticky 的原生 `Table`，不受此缺陷影响，未改。

### 2.6 minor · AntD 6 废弃属性告警

- **量测值**：控制台 `[antd: Drawer] 'width' is deprecated. Please use 'size' instead.`（3 条路由复现）。
- **处置**：`src/components/HelpDrawer.tsx` 改用 `size={440}`。

## 3. 审计脚本改造（`scripts/console-dom-audit.js`）

本轮把「系统化审核」沉淀为可复跑的门禁：

| 项 | 改造前 | 改造后 |
|---|---|---|
| 路由覆盖 | 7 条 | 13 条（补齐概览/专家/渠道/账号/对账/套餐/能力市场） |
| 视口 | 1024 / 1440 | 375 / 1024 / 1440 |
| 几何检查 | 无 | 表格撑破容器、浮层内表头吸顶、浮层体横向溢出、元素越出视口右边界 |
| 浮层专项 | 无 | 渠道抽屉专项（开抽屉量列宽合计/滚动区/表头位置） |
| 对比度计算 | 直接取 `backgroundColor`（透明层算成假红） | 按祖先链叠加 alpha 求有效底色 |
| placeholder 取样 | 取到 Segmented 内隐藏 radio input | 只取可见文本类输入框 |
| 指标卡宽差 | 跨栅格行混算 | 同栅格行内比较 |
| 保存条覆盖 | 未滚动即测（吸定位瞬时重叠） | 滚到底再测（末字段须能停在保存条上方） |
| 结果 | 48 项失败 | **0 项通过** |

## 4. 未覆盖与边界

- **无种子数据的浮层未实测**：专家版本历史、专家定义编辑、能力详情抽屉、版本上传向导在当前库无数据，只能按代码与同类规则推断；这些浮层的表格均为原生 `Table`（无 sticky、列宽自适应），风险较低。
- **企业管理域（`/ent/*`）未纳入本轮**：需公共登录会话（与运营端会话域不同），本轮只做运营端。
- **视觉主观项未评**：字体渲染、动效节奏、信息密度未做启发式评分。
- **一处偶发控制台告警未定位**：审计首轮曾出现一次 `NaN is an invalid value for the css style property. top`，其后多轮未复现（DOM 样式写入处加桩也未捕获），来源未定，记录待查。
- **对比度检查只覆盖** placeholder 与侧栏选中态两处抽样，不是全站文字对比度审计。
- 报告只覆盖运营端前端；服务端与接口契约未纳入。

## 5. 复测命令

```bash
# 前置：uwork-console 已启动（pnpm dev，默认 5180），并取得运营端访问令牌
CONSOLE_OPS_TOKEN=<token> CONSOLE_UI_AUDIT_URL=http://localhost:5180 node scripts/console-dom-audit.js

make console-check   # 类型检查 + 组件测试
make guardrails      # 护栏（doc-links 存在既有断链，见下）
```

> 既有断链说明：`make guardrails` 的 `doc-links` 项在本工作副本上本就报 65 处历史报告截图资产缺失（`docs/reports/assets/` 未入库），与本轮改动无关；`terms` / `dep-direction` / `kernel-budget` / `client-retirement` 均通过。
