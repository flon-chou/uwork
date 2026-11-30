# console 统一界面设计（平台运营 + 企业管理）

> 元信息：角色=uwork-console 界面设计落地细化｜状态=基线 v4（2026-11-28 固定外壳、系统设置分节三段式与概览分组）｜更新=2026-11-28（运营端双入口 IA 保留，裁定见 [ops-console-dual-entrance-2026-11.md](../plans/ops-console-dual-entrance-2026-11.md)）
> 上游真源：[architecture.md](architecture.md) §13.5（界面规范）、[glossary.md](glossary.md)（术语）、[README.md](README.md) §1（分端与工程结构）
> 关联：[software-design.md](software-design.md) §7（接口唯一登记）、[platform.md](platform.md)（US-PLT 判据）、[enterprise.md](enterprise.md)（US-ENT 判据）、[../plans/phase-0-3-foundation-remediation-2026-11.md](../plans/phase-0-3-foundation-remediation-2026-11.md)（T17 执行载体）
> 本文是 §13.5 在 console 的**落地细化**，不推翻 §13.5；如有冲突以 §13.5 为准并回写正文，不另立平行口径。

## 0. 文档角色与范围

- **范围**：uwork-console 全量现有页重设计 + 平台运营/企业管理**双域共用设计系统** + **平台运营概览页**。企业管理域当前零代码（仅 `/orgs` 占位，阶段4暂停），本文给出其布局壳/组件/信息架构/工作台规范，供阶段4直接套用。
- **工程结构裁定**：一个工程两套业务（AGENTS.md、uwork-console/README.md、本目录 README §1 三处一致），**不拆独立前端包**；边界靠域目录 + **双入口**（企业入口与运营入口各自登录、会话域分离）+ 入口域门控路由 + 后端鉴权表达。
- **与整改计划分工（去重）**：本文只承载计划**未覆盖**的视觉/IA/概览/形态规范，执行落 **T17**（进阶段4解禁门）。下列**已由整改计划覆盖，本文引用不重复**：
  - 登录接线/会话/刷新/logout 加固 → T02；operator/普通/过期三态走页面 → T13；真实浏览器复验 → T14。
  - 邮件配置摘要 GET → T01 登记 / T12 实现（F35）。
  - 页面功能接线缺陷（创建入口/编辑丢ID/专家版本/套餐发布/导入全文/GET body→POST）→ T13（F36）/ T12。
- **不在范围**：客户端前端（延后到工作台实现前单独设计）；官网（独立顶层 `uwork-site/`、Astro、独立发布，另轮）；企业域功能（阶段4）与客户端工作台（阶段5）；后端接口实现（缺口登记见 §12）。
- **交付形态**：本设计规格为落地真源，实施须严格遵守；完整 token 表/组件规范/形态规范/逐页规格/验收判据均在本文。

## 1. 设计基线与原则

- **视觉方向**：深青 petrol 主色 + 石墨微冷中性，现代智能平台气质。**无 AI 味**：不用紫/靛套路色、不用霓虹渐变、不用玻璃拟态/壁纸（§13.5 硬禁）。性格靠中性层次 + 一个克制主色 + 排版取胜。
- **治理硬约束（§13.5，逐条承接）**：
  1. AntD ConfigProvider token 是**唯一主题来源**，必要时 `theme.cssVar` 桥接 CSS 变量；不引入第二套主题系统，不写自定义 CSS。
  2. 外观支持**浅色 / 深色 / 跟随系统**三态。
  3. 正文对比度 **≥4.5**（GUARDRAIL-20 渲染验证）。
  4. 状态以**图标形状 + 颜色**共同表达，终态弱化。
  5. 列表行高 **40 / 48** 两档；标题单行省略。
  6. 空态只保留必要说明与动作。
  7. 表单**标签在上、错误在字段下**；保存反馈必须说明**生效时机**。
  8. 危险操作**二次确认**。
  9. 全部交互**键盘可达**，focus 可见。
  10. 动效 **150–200ms**，尊重系统减弱设置。
- **官方优先**：用 AntD 6 既有组件与 token 装配，不自建平行组件；业务样式走语义 token 与 AntD API（`Flex`/`Space`/`Typography`/`theme.useToken()`），清零内联硬编码。
- **成套可修改**：配色由基参数派生（§3.6），改一个基参数重生成协调全套，可存预设、运行时切换。

## 2. 工程结构（一个工程两套业务）

目标目录（现 `src/pages/*` 迁入 `src/domains/platform/*`）：

```
uwork-console/src/
├── theme/            设计 token(浅/深两套)+基参数派生+预设+ThemeProvider
│   ├── tokens.ts     种子 token 与中性预设(浅/深)、基参数派生函数
│   ├── presets.ts    可切换预设(默认 petrol-graphite；预留改主色/中性/圆角/密度)
│   └── ThemeProvider.tsx  ConfigProvider(theme+cssVar)+App+三态切换+持久化
├── components/       共享设计系统组件(两域共用，见 §6)
├── layout/           AdminLayout 壳 + 域导航配置 + 入口域门控(见 §5)
├── domains/
│   ├── platform/     平台运营 pages/api/routes(现有页迁入 + overview 概览页)
│   └── enterprise/   企业管理(阶段4按本文规范建，现占位)
├── api/              共享 client(RFC9457 错误体解析)+各域 api
└── App.tsx           路由按域 React.lazy 懒加载 + 入口域门控（双入口）；/ 按已持有的域令牌回落
```

- **懒加载**：路由按域 `React.lazy` 分包，按所属域只加载对应域 chunk（解单包体积）。
- **双入口与会话域分离（2026-11-23 运营端双入口裁定；后端口径见 software-design §7.10）**：

  | 入口 | 路由 | 登录端点 | 成功落地 | 令牌存储 |
  |---|---|---|---|---|
  | 企业入口 | `/login` | `POST /api/v1/auth/login/email`（公共登录方式） | `/ent`（无组织归属→开通向导） | `console_access_token` |
  | 运营入口 | `/ops/login` | `POST /api/v1/admin/auth/login`（独立运营登录端点，签发 admin 会话域） | `/ops/overview` | `console_ops_access_token` |

  - 两域令牌**分储互不串用**：HTTP 封装按当前所在域（URL 是否 `/ops` 前缀）携带对应令牌；**两域无互链**（operator 兼任组织成员时须分别经两入口登录，不设域切换器）。
  - `/` 与未匹配路径按已持有的域令牌回落：有运营域令牌→`/ops/overview`，否则有企业域令牌→`/ent`，否则→`/login`。旧无前缀运营路由（`/overview`、`/catalog` 等）**删除，不留兼容重定向**（未发布）。
- **入口域门控**：运营入口组仅持运营域令牌可达（服务端校验 `platform_role='operator'`＋会话域 `admin`）；企业管理域仅持企业域令牌可达（管理组按组织角色门控，见 §5.2；无组织归属显示开通入口）；持错域令牌或无令牌访问 → 前端路由守卫引导至对应入口登录页。前端门控是呈现层，**越权兜底靠后端鉴权**（ADR-022 后端真源）。**前端路由守卫**（无 token 跳登录、过期处理）属本文视觉/交互整改，会话语义本身见 T02。
- **依赖方向**：domains → components/theme/api/layout 单向；禁反向引用（GUARDRAIL-14）。

## 3. 色彩系统

### 3.1 种子 token（浅色，defaultAlgorithm）

| 种子 token | 值 | 说明 |
|---|---|---|
| `colorPrimary` | `#0E7490` | 深青 petrol，白字对比 5.36:1 |
| `colorSuccess` | `#047857` | 翡翠绿，与主色拉开色相（绿 vs 青） |
| `colorWarning` | `#B45309` | 琥珀棕，白字 5.02:1（取深档保 AA） |
| `colorError` | `#DC2626` | 红，白字 4.83:1 |
| `colorInfo` | `= colorPrimary` | 信息复用主色族，不引入竞争蓝 |
| `colorTextBase` | `#101828` | 石墨微冷近黑，派生文本梯度 |
| `colorBgBase` | `#FFFFFF` | 白底派生 |
| `borderRadius` | `6` | 控件圆角 |
| `fontSize` | `14` | 正文基准 |
| `controlHeight` | `32` | 控件高度 |

主色/语义色阶由官方 `@ant-design/colors` `generate(seed)` 派生（算法已用 AntD 默认蓝板逐位校验一致）；中性表面/边框用 §3.4 显式 map token（graphite 预设）。

### 3.2 主色阶（petrol，浅色，已量测）

| 序 | token | 值 | 用途 |
|---|---|---|---|
| 0 | `colorPrimaryBg` | `#BACECF` | 选中/悬停面淡染（非中性灰） |
| 1 | `colorPrimaryBgHover` | `#8FBEC2` | 淡染面悬停 |
| 2 | `colorPrimaryBorder` | `#69ACB5` | 主色描边 |
| 3 | `colorPrimaryBorderHover` | `#479AA8` | 描边悬停 |
| 4 | `colorPrimaryHover` | `#28869C` | 主色按钮悬停 |
| 5 | `colorPrimary` | `#0E7490` | 主操作/链接/焦点 |
| 6 | `colorPrimaryActive` | `#055069` | 主色激活；**Menu 选中文字**（见 §3.7） |
| 7 | `colorPrimaryTextHover` | `#003042` | 主色文字悬停 |
| 8 | `colorPrimaryText` | `#00131C` | 主色文字 |
| 9 | `colorPrimaryTextActive` | `#000000` | 主色文字激活（末位钳制） |

### 3.3 语义色阶（浅色，已量测）

| 序 | 成功 | 警告 | 危险 |
|---|---|---|---|
| 0 Bg | `#A5B8AF` | `#F5EBDC` | `#FFF2F0` |
| 1 BgHover | `#72AB93` | `#E8C9A0` | `#FFD5CF` |
| 2 Border | `#519E80` | `#DBAB74` | `#FFAFA6` |
| 3 BorderHover | `#339170` | `#CF8D4C` | `#F58078` |
| 4 Hover | `#198563` | `#C27029` | `#E8524D` |
| 5 基色 | `#047857` | `#B45309` | `#DC2626` |
| 6 Active | `#00523D` | `#8F3900` | `#B5161B` |
| 7 TextHover | `#002B22` | `#692600` | `#8F0A13` |
| 8 Text | `#000504` | `#421600` | `#69020C` |
| 9 TextActive | `#000000` | `#1C0800` | `#420109` |

> 语义浅背景（Alert/Tag）用各色 `*Bg`（序0）+ 正常文本色 + 图标表达状态（§13.5：状态靠图标+tint，不靠低对比彩色正文）。
>
> **T17 实测口径修正（2026-11-21，落地为准）**：AntD map 算法对 `colorPrimaryText` 族的实派生为 Text=`colorPrimary`(#0E7490)、TextHover=`colorPrimaryHover`(#28869C)、TextActive=`colorPrimaryActive`(#055069)，与上表序 7–9 行（#003042/#00131C/#000000）不一致；§3.7 所引「主色文字/白底 5.36」配对与实派生一致（即 `colorPrimaryText`=#0E7490）。上表序 7–9 保留为 `generate()` 色板参考值，非 AntD token 实派生；对比度断言以 `theme.getDesignToken` 实派生为准（contrast.test 已锁定）。

### 3.4 中性石墨 token（graphite 预设，显式 map token）

| token | 浅色 | 深色 | 用途 |
|---|---|---|---|
| `colorBgLayout` | `#F6F7F9` | `#0B0E14` | 页面布局底（B1 层） |
| `colorBgContainer` | `#FFFFFF` | `#12161F` | 卡片/表格/表单容器 |
| `colorBgElevated` | `#FFFFFF` | `#1A1F2B` | 浮层（modal/drawer/menu） |
| `colorBorder` | `#E4E7EC` | `#2A3140` | 默认边框 |
| `colorBorderSecondary` | `#EEF1F4` | `#232838` | 次级边框/分割 |
| `colorSplit` | `#EEF1F4` | `#232838` | 分割线 |
| `colorFillAlter` | `#F9FAFB` | `#161B26` | 表头/替代底 |
| `colorFillTertiary` | `#F2F4F7` | `#1A1F2B` | 默认填充块 |
| `colorFillSecondary` | `#E4E7EC` | `#232838` | 二级填充 |
| `colorText` | `#101828` | `#E6E9EF` | 正文 |
| `colorTextSecondary` | `#475467` | `#A0A8B8` | 次要/标签 |
| `colorTextTertiary` | `#667085` | `#8A92A6` | 描述（暗色提亮保浮层 ≥4.5） |
| `colorTextQuaternary` | `#98A2B3` | `#565E70` | 占位/禁用 |
| `colorTextLightSolid` | `#FFFFFF` | `#FFFFFF` | 实色按钮上的文字 |
| `colorBgMask` | `rgba(16,24,40,0.45)` | `rgba(0,0,0,0.55)` | 浮层蒙层 |

### 3.5 深色主题

- `theme.algorithm = darkAlgorithm`（与浅色同种子，主色/语义按官方暗色算法派生，**不手工反色**）。
- 中性用 §3.4 深色列（graphite-dark 预设）。
- 已量测暗色主色派生（底 `#0B0E14`）：`colorPrimary`≈`#0E657D`（白字 6.61:1 ✓）、`colorPrimaryText`≈`#66A7B0`（配容器 `#12161F` 6.65:1 ✓）、`colorPrimaryBg`≈`#09131B`（选中面）。
- 暗色中性文本已量测：`colorTextTertiary` 取 `#8A92A6`（配浮层 `#1A1F2B` 5.28:1 ✓、配容器 `#12161F` ✓）；原 `#7A8296` 配浮层仅 4.28 不达 AA，已提亮。终态弱化文字用 `colorTextTertiary`（暗 4.71 ✓），不用 `colorTextQuaternary`（暗 2.78 ✗）。落地仍按 GUARDRAIL-20 逐页渲染验证。

### 3.6 基参数派生与预设（可修改机制）

整套配色由下列**基参数**派生，改其一即重生成协调全套（仍 AntD token 单源，非第二套主题）：

| 基参数 | 默认 | 改动效果 |
|---|---|---|
| `primarySeed` | `#0E7490` | `generate()` 重生成主色阶 0–9 |
| `successSeed` / `warningSeed` / `errorSeed` | §3.1 | 重生成各语义色阶 |
| `neutralPreset` | `graphite`（浅/深两套 map token） | 切换中性冷暖（如改暖灰则换一组 map token） |
| `radius` | `6`（控件）/`8`（浮层）/`4`（标签） | 圆角档 |
| `density` | `default`（行高48）/`compact`（行高40，可叠 compactAlgorithm） | 密度档 |
| `algorithm` | `default` / `dark` / `compact`（可组合） | 浅/深/紧凑 |

- `presets.ts` 导出默认预设 `petrol-graphite`；预留改主色/中性/圆角/密度的派生入口。
- 运行时经 `ThemeProvider` 改 `ConfigProvider.theme` 切换；嵌套 ConfigProvider 继承未改 token。
- **边界**：客户端「强调色与主题包」属 US-CLI-70 P2 演进位，与本文 console 开发侧 token 预设是不同面，不混用。

### 3.7 对比度验证（GUARDRAIL-20，浅色已量测）

| 配对 | 值 | 对比 | 判定 |
|---|---|---|---|
| 白字 / 主色按钮 | `#FFFFFF` / `#0E7490` | 5.36 | ✓ |
| 主色文字 / 白底 | `#0E7490` / `#FFFFFF` | 5.36 | ✓ |
| 主色文字 / 布局底 | `#0E7490` / `#F6F7F9` | 5.00 | ✓ |
| 白字 / 成功 | `#FFFFFF` / `#047857` | 5.48 | ✓ |
| 白字 / 警告 | `#FFFFFF` / `#B45309` | 5.02 | ✓ |
| 白字 / 危险 | `#FFFFFF` / `#DC2626` | 4.83 | ✓ |
| 正文 / 白底 | `#101828` / `#FFFFFF` | 17.75 | ✓ |
| 次要 / 白底 | `#475467` / `#FFFFFF` | 7.69 | ✓ |
| 描述 / 白底 | `#667085` / `#FFFFFF` | 4.97 | ✓ |
| 正文 / 布局底 | `#101828` / `#F6F7F9` | 16.56 | ✓ |
| **Menu 选中文字 / 选中面** | `#055069` / `#BACECF` | **5.44** | ✓（override 后） |

**关键裁定**：AntD 默认 Menu 选中文字用 `colorPrimary`(#0E7490) 配 `colorPrimaryBg`(#BACECF) 仅 **3.27:1（不达 AA）**。故 **Menu 组件 token `itemSelectedColor` override 为 `colorPrimaryActive`(#055069)**，得 5.44:1 且保留青调身份。同类「主色文字配主色淡染面」的组件（Tabs/Segmented 等）一律用 `colorPrimaryActive`/`colorPrimaryText` 而非 `colorPrimary` 作文字色，落地逐处验对比。

**暗色分档（已量测）**：AntD Menu 有独立暗色 token。**T17 实测（2026-11-21）**：`darkAlgorithm` 实派生的 `colorPrimaryText`(#0F667D) 配 `colorPrimaryBg`(#123139) 仅 **2.11:1 ✗**（比下述按暗色板推算的 3.80 更差，红验结论不变），且 `colorPrimaryBg` 实派生≠暗色板 `generate(dark)[0]`——故暗色 Menu 选中对**直接取官方暗色板**：`darkItemSelectedBg=generate(seed,{theme:'dark'})[0]`（#11181B）、`darkItemSelectedColor=[8]`（#66A7B0），得 **≈6.89:1 ✓**（tokens.ts `deriveDarkPalette` 派生，非抄常量）。即 Menu 选中文字/面：浅=`colorPrimaryActive`/`colorPrimaryBg`（getDesignToken 派生）、深=官方暗色板 Text[8]/Bg[0]。

**终态弱化文字**：用 `colorTextTertiary`（浅 4.97 ✓ / 暗 4.71 ✓），**不用 `colorTextQuaternary`**（浅配填充 2.34 ✗ / 暗 2.78 ✗）；弱化靠减号图标 + 低饱和，不靠跌破 AA 的浅文字。

### 3.8 数据可视化色板（6–8 色，可区分）

`['#0E7490'(petrol), '#2563EB'(蓝), '#047857'(翡翠), '#B45309'(琥珀), '#DB2777'(玫红), '#06B6D4'(青), '#65A30D'(柠檬), '#475569'(石板)]`

- 靠**色相 + 明度 + 图案 + 直接标签**共同区分，不单靠颜色；**不含紫**。
- 用于概览/对账/用量等图表（现无图表库，引入时按此色板，见 §12）。

## 4. 字体 / 间距 / 圆角 / 阴影 / 动效

| 维度 | token / 值 | 说明 |
|---|---|---|
| 字体族 | `fontFamily`：`-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', 'Helvetica Neue', Arial, sans-serif` | OS 栈 + 中文 |
| 等宽 | `fontFamilyCode`：`'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace` | ID/sha256/JSON/代码 |
| 字号 | 正文 `fontSize`14/400；页标题 20/600；节标题 16/600；说明 `fontSizeSM`12；标题梯度 `fontSizeHeading1..5`=38/30/24/20/16 | 仅 400/600 两档字重（`fontWeightStrong`600） |
| 行高 | `lineHeight` 按 AntD 派生（正文 22） | — |
| 间距 | 4px 网格：`marginXXS`4/`XS`8/`SM`12/`MD`16/`LG`24/`XL`32；内容 padding 24、卡片间 16、表单 16/24 | **清零 89 处内联魔法数**，全走 token |
| 圆角 | `borderRadius`6（控件）/`borderRadiusLG`8（卡片/浮层）/`borderRadiusSM`4（标签） | 相邻元素圆角不混档 |
| 阴影 | flat-first：卡片细边框 + `boxShadowTertiary`；浮层 `boxShadowSecondary`；不用重投影 | 层次靠边框+tint |
| 动效 | `motionDurationMid`0.2s 为主、`Fast`0.15s（微态）、`Slow`0.3s（浮层）；缓动用 `motionEaseInOut` 等命名曲线 | 150–200ms；`prefers-reduced-motion` 时 `motion:false` |
| 焦点 | `focusOutline:true`、`lineWidthFocus`、`controlOutline` 主色淡染 | 键盘焦点可见 |

### 4.1 栅格规则（2026-11-29 系统栅格裁定）

- 表格、迁移向导、登录页保持单列；不套两列栅格。
- 表单类页面与抽屉（套餐编辑、渠道连接、能力/智能体定义、模型抽屉、系统设置表单）使用共享 `FormGrid` 薄装配：桌面（≥768）两列、窄屏单列；说明文字、TextArea、名单表等长字段用 `FormGridFull` 通栏。
- 指标卡使用共享 `MetricGrid` 固定等宽栅格（3 或 4 列，`xs=24 sm=12 lg=6/8`），不随容器自然宽度漂移。
- 模型配置抽屉：基础信息 `Descriptions column={2}` 两列、长字段通栏；上架状态与默认思考档两列；用户价格 2×2 四字段；高级价格与供应商成本独立折叠、默认收起。
- 栅格间距只取间距 token（如 `marginMD`），不写裸数值。

## 5. 布局壳（AdminLayout 重设计，显式分域）

### 5.1 Sider（宽 240，浅色，可折叠）
- 弃默认深 Sider + 白 Header 拼色；改**浅色 Sider**（`colorBgContainer`）+ 右侧 `colorBorderSecondary` 细边框。
- 顶部品牌区：petrol 品牌标识 + 「UWork 控制台」字标（`fontWeightStrong`）。
- **入口域单一菜单（2026-11-23 运营端双入口裁定，替代原「域切换器」）**：布局壳按入口域只渲染所属域的分组菜单——运营入口（`/ops*`）只渲染平台运营组，企业入口（`/ent*`）只渲染企业管理组；**不设域切换器**（两域无互链，operator 兼任组织成员须分别经两入口登录）；持错域令牌进入时守卫引导至对应入口登录页（§2）。
- 下方为**当前域扁平分组菜单**：分组只显示标签，菜单项直接平铺，不展开二级、不维护 openKeys；选中态＝`colorPrimaryBg` 淡染 pill + 选中文字（浅 `itemSelectedColor=colorPrimaryActive`、深 `darkItemSelectedColor=colorPrimaryText`，§3.7）；折叠态留图标 + Tooltip。
- 全局重置 `html/body/#root` 的 margin、width、height 与 body 背景，消除浏览器默认 8px 白边；布局根使用 `height:100vh; overflow:hidden`，Sider 与 Header 固定在视口内，不随主内容滚动。Sider 菜单与 `Layout.Content` 分别独立滚动，布局高度由 `#root` 单源承载。

### 5.2 菜单信息架构（平台运营域：1 个顶级项＋4 组）

- 未实现入口不占有效导航；已实现入口保持可达，不用占位页冒充功能。

> 重做依据 [platform.md](platform.md) §1.1 平台供给侧叙事「有货/有价/有规则/有账/有退路」，按运营心智模型分组，而非平铺功能清单。每组配图标，概览为域首页。

**平台运营域**（运营入口；`platform_role='operator'`；路由统一 `/ops` 前缀——2026-11-23 运营端双入口裁定，旧无前缀运营路由删除、不留兼容）：
| 分组 | 菜单项 → 路由 |
|---|---|
| （顶级项） | 运营概览 `/ops/overview`（域首页，`/ops` 重定向至此） |
| 供给 | 能力市场 `/ops/capability-market`（插件／技能／连接器三 Tab）、专家定义 `/ops/experts` |
| 模型 | 模型渠道 `/ops/model/channels`、模型配置 `/ops/models`、套餐管理 `/ops/plan` |
| 运营 | 运营账号 `/ops/accounts`、对账看板 `/ops/reconcile`、模型不生效率 `/ops/ineffectiveness` |
| 系统 | 系统设置 `/ops/settings`（左侧分节：登录与注册 `/ops/settings/auth`、邮件服务 `/ops/settings/mail`）、智能体定义导入 `/ops/migration/experts`、组织迁入 `/ops/orgs/migration` |

分组标题与菜单项图标共用同一条左线（内边距 12），分组内条目不再额外缩进；企业端菜单套用同一规则，分组不动。

**企业管理域**（组织 admin/owner；4 组，阶段 4 落地；路由命名已随 2026-11-22 阶段 4 Q-1/P-9 裁定落定，接口登记见 software-design §7.8/§5.3/§5.9/§5.12/§8.8）：
| 分组 | 菜单项 → 路由 |
|---|---|
| 工作台 | 组织工作台 `/ent`（域首页＝组织总览：组织信息/席位三数/额度水位/快捷入口；未加入组织时空态=开通向导——选固定席位套餐→组织信息→支付，US-ENT-15 建团首购） |
| 成员与额度 | 成员管理 `/ent/members`（含邀请管理子视图：单个/CSV 向导/四态/重发撤销，不另立顶层路由）、额度管理 `/ent/quota` |
| 治理 | 组织策略 `/ent/policy`、组织空间 `/ent/spaces` |
| 套餐与用量 | 组织套餐 `/ent/plan`（当前订阅卡/席位变更/续费/自动续费开关/支付跳转回跳）；组织用量与审计**菜单不展示**（US-ENT-12 P1） |

> 企业管理 IA 源 [enterprise.md](enterprise.md) §1.2；本文定视觉/布局/组件/工作台规范，路由与接口以 software-design 登记为准（2026-11-22 Q-1 落定）。

### 5.3 Header（`colorBgContainer`，细底边框）
- 左：折叠触发 + **面包屑**（域 / 分组 / 页）。
- 右：**主题切换**（浅 / 深 / 跟随系统，图标下拉，持久化 localStorage）+ 用户头像/名/角色下拉（**退出登录为正经菜单项**，弃裸 `<a>`；logout 语义见 T02）。**运营入口的用户下拉另含「修改密码」**（2026-11-23 运营端双入口 T7：Modal 三字段=旧密码/新密码/确认新密码 → `PUT /api/v1/admin/me/password`；成功反馈后引导重新登录；旧密码错误的 401 在弹层内原样呈现，不按会话失效登出），企业入口不提供该项。用户区名随入口域显示「平台运营」/「企业管理」。

### 5.4 Content
- padding 24（`paddingLG`），全宽（后台不约束最大宽）；Content 使用 `flex:1; min-height:0; overflow:auto`，是主内容唯一纵向滚动容器。
- 每页以 **`PageHeader`** 开头（标题 20/600 单行省略 + 描述 + 右侧主操作），弃长 Card title。
- 配置页不再套整页 Card：用分区标题、分隔线与表单组承载；状态摘要置顶，危险操作与测试结果就近展示。概览页用指标卡网格（§5.5、§7.1）。

### 5.5 页面形态规范（什么页面用什么布局）

| 形态 | 适用页面 | 容器与结构 |
|---|---|---|
| **概览/工作台** | 平台运营概览、企业工作台 | 指标卡网格（MetricCard）+ 健康/待办列表卡 + 快捷入口；不放大表格 |
| **能力市场** | 插件/技能/连接器 | 单入口三 Tab；每 Tab 独立筛选＋卡片网格＋首位新建卡；详情走 Drawer |
| **管理列表** | 专家/成员/审计/对账名单 | PageHeader（主操作）+ 筛选区 + DataTable；详情走 Drawer |
| **商业配置** | 模型渠道/模型配置/套餐管理 | PageHeader + 筛选 + 卡片或模型表格；创建与编辑走单个 Drawer |
| **配置** | 系统设置/组织策略/公告 | 系统设置使用左侧分节＋三段式（状态摘要、设置卡片两列栅格、分节底部固定操作条）；其它配置页保留状态摘要与分区 Form；不套整页 Card，保存反馈说明生效时机 |
| **详情/版本/diff** | 版本历史、定义 diff、轮次下钻 | **Drawer**（保留列表上下文）或页内 Descriptions；弃页内追加 Card |
| **向导** | 上传能力版本、旧智能体导入 | 多步 Modal（≤720）或独立页；步骤态完整 |
| **只读看板** | 对账看板 | Tabs + DataTable/指标卡 + JsonDetail |

### 5.6 浮层选型规范（Modal / Drawer / 页内）

| 场景 | 选型 | 宽度 | 理由 |
|---|---|---|---|
| 二次确认 / 破坏性操作 | **Modal**（ConfirmChange） | ≤480 | 聚焦阻断，展示 impact + diff |
| 短表单创建/编辑 | **Modal** | ≤720 | 非商业域的短任务；不承载模型目录或多步策略 |
| 商业配置创建/编辑 | **Drawer** | 720 | 渠道三步、模型配置与套餐共用任务内单抽屉，不叠 Modal |
| 详情查看 / 长编辑 / 版本 diff | **Drawer**（右侧滑出） | 480–720 | 保留列表上下文，可对照；一次只打开一个操作层 |
| 复杂配置 / 多 Tab 详情 | **页内** | 全宽 | 空间充足，非浮层 |
| 商业多步向导 | **Drawer 内 Steps** | 720 | 渠道新建使用一个抽屉；不在 Modal 上再叠确认 Modal |

- 规则：查看/编辑详情**优先 Drawer**；密钥轮换、停用、批量删除等高风险动作才用 ConfirmChange；普通编辑在 Drawer/页内展示变更摘要并单次提交，不叠浮层。原生 JSON 仅作为高级逃生口，默认界面必须由强类型结构化控件承载。
- 浮层表面 `colorBgElevated` + `boxShadowSecondary`；蒙层 `colorBgMask`；焦点管理走 AntD 既有能力。

### 5.7 系统设置域
- 侧栏仅一个「系统设置」入口；路由为 `/ops/settings`，子路由 `/ops/settings/auth`、`/ops/settings/mail`；旧 `/ops/collaboration*` 路由直接删除，不保留兼容。
- 页内只有一个 h1「系统设置」；桌面端左侧 200px 分节导航，右侧为当前分节内容，当前项由 URL 推导，刷新与未知子路径回退不破坏深链；窄屏折叠为顶部 `Segmented`，分节内容改单列。
- 每个分节采用三段式：顶部状态摘要（现有指标卡组件）→ 若干设置卡片（标题＋一句说明，卡片内两列表单栅格，控件统一最大宽度）→ 分节底部固定操作条（「保存」＋未保存提示）。破坏性开关沿用二次确认。
- 子页标题使用 h2，设置卡片标题与说明同行；两页共享状态摘要、保存反馈与风险确认样式，但接口与数据模型不变，不合成一个后端大接口。视觉全部走现有主题令牌，浅色与深色主题同时校验。
- 邮件服务预设只填非密钥默认值；实际凭证始终单独输入、加密存储、永不回显。

## 6. 共享组件规范（两域共用，单源）

| 组件 | 职责与规范 | 关键 token / API | 验收 |
|---|---|---|---|
| `PageHeader` | 页标题+描述+右侧操作区+可选返回；标题单行省略 | `Typography` title 20/600；`Flex` justify | 每页统一页头，无长 Card title |
| `StatusTag` | **统一状态注册表**（替换 6 处重复 STATUS_TAG）：枚举→图标+颜色 Tag | 见 §6.1 | 全站状态色/图标单源，终态弱化 |
| `DataTable` | 标准表格：行高 48/40、表头 `colorFillAlter`+title-md、仅悬停高亮无斑马、标题列省略、sticky 头、标准分页、loading 骨架、空态 | `Table` size/`components`；`colorFillAlter` | 行高两档；无斑马；标题省略 |
| `MetricCard` | 概览指标卡：标签+数值（等宽）+趋势/状态+可选图标；点击钻取 | `Card`+`Statistic`+`fontFamilyCode` | 概览指标统一卡式 |
| `DetailDrawer` | 详情/版本/diff 抽屉：标题+内容+操作；保留列表上下文 | `Drawer` 480–720；`colorBgElevated` | 详情走 Drawer 非页内追加 Card |
| `Form` 规范 | 竖排标签在上、错误在字段下；数字用 `InputNumber`、数组用多选/`Select mode=tags`、JSON 用带校验结构化编辑；保存反馈说明生效时机 | `Form layout="vertical"`；`Form.Item` | 无裸 JSON TextArea/逗号串/数字 Input |
| `ConfirmChange` | 危险变更二次确认（impact Alert + diff Table）；**所有危险变更真经过它** | `Modal` okButton danger；`Alert title`（v6） | 价格/导入等不再直存 |
| `EmptyState` | 精简空态：必要说明 + 动作 | `Empty` + token | 无冗余装饰 |
| `SecretConfiguredTag` | 凭证已配置/未配置 Tag + Tooltip 更新时间，**永不回显明文** | `Tag`/`Tooltip` | 明文零回显 |
| `Feedback` | 全局 mutation 成功/失败反馈，**失败不静默**、展示 RFC9457 detail；成功说明生效时机 | `App.useApp()` message/notification（主题化，hook 版） | 无静默失败 |
| `JsonDetail` | 结构化/等宽代码块呈现 JSON（替换对账裸 `<pre>`） | `fontFamilyCode`+`colorFillAlter`+`borderRadiusSM` | 无裸 pre 硬编码色 |
| `ThemeProvider` | ConfigProvider(theme+cssVar)+App+三态切换+持久化 | `theme.algorithm`/`cssVar` | 浅/深/跟随可用且持久 |

> **官方优先边界（复审裁定）**：AntD 6 **无 PageHeader**（v5 已移至 pro-components，**禁引 pro-components**），PageHeader 为 Typography+Flex 薄装配；EmptyState 折进官方 `Empty` + `Table locale.emptyText`，不另建平行空态；DataTable 行高走 `cellPaddingBlock` token，**不用 `components` 覆写平行渲染**；JsonDetail 用官方 `Typography` code/pre；MetricCard=Card+Statistic、DetailDrawer=Drawer、Feedback=App.useApp 均为薄装配，非平行实现。**禁静态 `message.*`/`Modal.confirm`/`notification.*`**（不吃主题 context），一律 hook 版。

### 6.1 StatusTag 统一状态注册表（图标 + 颜色，终态弱化）

| 语义状态 | 图标形状 | 颜色 token | 适用 |
|---|---|---|---|
| 草稿 / 默认 | 圆点/编辑形 | 中性 `colorTextTertiary` + `colorFillTertiary` | draft/default |
| 已发布 / 生效 / 已接受 | 对勾形 | `colorSuccess` + `colorSuccessBg` | published/active/accepted；账号 `platform_role=operator`（账号页以 label 覆盖显示「平台运营」） |
| 待处理 / 待接受 | 时钟形 | `colorWarning` + `colorWarningBg` | pending；账号临时锁定 `locked`（锁定期满自动解除，2026-11-23 登记） |
| 失败 / 冻结 / 超限 | 叉/警示形 | `colorError` + `colorErrorBg` | error/frozen/over-limit |
| 已退役 / 下架 / 停用 / 已过期 / 已撤销 / 已关闭 / 已归档（终态） | 减号形，**弱化** | 中性 `colorTextTertiary`（低饱和，≥4.5） | retired/disabled/expired/revoked/closed/archived（2026-11-22 整改登记扩适用） |

- 状态＝图标形状 + 颜色共同表达（§13.5），不单靠颜色；终态（退役/停用）弱化。
- 各页一律消费本注册表，禁再各自抄色映射。

## 7. 逐页规格（平台运营域）

> 每页：PageHeader + 业务内容；表格走 DataTable，商业配置卡片/模型表格配单个 DetailDrawer；高风险变更走 ConfirmChange + Feedback；状态走 StatusTag；形态按 §5.5/§5.6。
> **功能接线整改**（创建入口可达/编辑目标ID/专家版本/套餐发布/导入全文/GET body→POST/邮件GET预填）已由整改计划 **T13/T12** 承载，本表只定**视觉与形态**，不重复其功能验收。US 回指 [platform.md](platform.md)。

### 7.1 运营概览页 `/ops/overview`（新增，域首页）

- **形态**：概览（指标卡网格 + 健康/待办 + 快捷入口），指标按「市场供给 / 模型商业化 / 治理风险」三组排列，异常组使用状态色与更强数值，不再十卡等权。`/ops` 重定向至此（`/` 与未匹配路径按已持有的域令牌回落，§2）。
- **内容（元数据级，禁会话正文/提示词/文件正文，REQ-QUALITY-04；指标均须有现成只读源，无源不放）**：
  - 市场供给：已发布能力数、草稿能力数（`listCapabilities` 按 status，插件/技能/连接器汇总）、已发布专家数、草稿专家数（`listExperts` 按 status）。
  - 模型商业化：模型渠道总数、启用渠道数（`listChannels` 按 status）；生效价格版本（`getPricing`）、在售套餐数（`listPlans`）、公告提前天数（`getPricingConfig`）。
  - 治理风险：最近每日对账恒等结果（reconcile daily GET）、冻结主体数（reconcile frozen GET）、未配对告警数（reconcile unpaired GET）；差异口径以 daily 恒等为准，不混 hourly 事件口径。
  - 待办列表：待发布能力草稿（capability-market/experts status=draft，能力项标注具体类型）、对账差异主体（reconcile daily）、冻结主体（reconcile frozen）。
  - 快捷入口：上传能力版本、发布专家、调整价格、打开对账。
- **数据来源约束**：只调**列表/只读 GET**（capability-market/experts/channels/plans/pricing/pricing-config/reconcile daily·frozen·unpaired/trial-metrics）；**禁调能力/专家 detail（含人设/bindings 正文）与 POST 探活（有副作用）**；不新增后端聚合接口。reconcile 现无 console api 模块（页面内联 request），T17 补 `src/api/reconcile.ts` 只读封装（消费 T09 已登记 GET），属前端不属新后端接口。
- **本轮不放（无只读源，复审裁定）**：探活失败渠道数（探活为 POST 有副作用）、待重发邀请（需 org ID、无全局列表端点，经组织迁入页查询）、待发布公告数（无明确只读源）。如需这些指标，另登记只读投影接口（演进），不在本轮诱导读正文或造假数据。
- **交互**：指标卡/待办项点击钻取到对应管理页（带筛选）；loading 骨架；空态精简；失败 Feedback。
- **验收**：US-PLT-15/16 元数据级口径；渲染真实数据非占位；浅/深对比度达标。

### 7.2 其余页面

| 路由 / 文件 | US | 形态 | 布局与关键组件 | 视觉/形态整改（功能接线见 T13/T12） |
|---|---|---|---|---|
| `/ops/capability-market` CapabilityMarketPage | PLT-02/03 | 能力市场 | PageHeader + Tabs（插件/技能/连接器，URL `?tab=`）+ 各 Tab 独立筛选与卡片网格 | 弃通用类型下拉与混合表；卡片显示名称/发布者/状态/版本/摘要；首位虚线新建卡；空态/错误态分离 |
| └ PluginPanel / SkillPanel / ConnectorPanel | PLT-02/03 | 能力列表 | 固定 `kind` 查询；状态筛选＋分页；卡片操作与详情 Drawer | 仅展示后端已有字段，不虚构类别/健康/算子数；创建固定类型 |
| └ CapabilityDetailDrawer / VersionUploadWizard | PLT-02/03 | 详情/向导 | Drawer 展示能力信息与版本表；上传沿用 Modal 720 + Steps 4 步（semver 校验）+ Upload.Dragger；成功 Alert 扫描结论 + sha256/签名等宽 | 版本操作走 ConfirmChange；「制品 zip」文案仅用于文件 |
| `/ops/experts` ExpertsPage | PLT-04 | 管理列表 | PageHeader + DataTable（名称/类型/发布者/状态/版本数/操作） | 状态走 StatusTag |
| └ VersionHistory | PLT-04 | 详情 | **DetailDrawer**：版本 DataTable + 双 Select 结构化 diff | 弃页内追加 Card；diff 可读化 |
| └ DefinitionEditor | PLT-04 | 详情/编辑 | **DetailDrawer** 720 + Alert 披露 + Tabs（人设 TextArea；bindings/permissions/authorization/team 带校验结构化编辑）；kind 用 Select | 裸 JSON→结构化/带校验 |
| `/ops/model/channels` ChannelsPage | PLT-05 | 卡片列表 | PageHeader + 新建动作 + Card 网格；卡片显示供应商/名称/启停/密钥已配置/模型数/最近探活；空态只提供新建 | 状态走 StatusTag，密钥零回显 |
| `/ops/models` ModelsPage | PLT-06/07/08 | 模型列表 | 固定列：模型/状态/默认思考/当前价格摘要/可路由渠道/操作；配置走单 Drawer | 五态文字＋图标＋颜色；无旧覆盖/价格/分时路由 |
| `/ops/plan` PlansPage | PLT-09/10 | 卡片列表 | PageHeader + 个人/组织/体验筛选 + Card 网格；编辑走单 Drawer；体验筛选上方 MetricCard×3 | 无版本号、限额键值与独立体验页 |
| `/ops/settings/auth` AuthConfigPage | PLT-11 | 系统设置 | 左侧分节导航＋三段式：状态摘要、登录方式/注册规则/登录页设置卡片（两列栅格）、底部固定操作条；域名白名单与方式顺序用结构化控件；影响预览后就地展示差异并发布 | 单一 h1；子页 h2；高风险发布保留确认 |
| `/ops/settings/mail` EmailConfigPage | PLT-19 | 系统设置 | 左侧分节导航＋三段式：状态摘要、服务商与连接/发件身份/凭证/诊断设置卡片、底部固定操作条；服务商预设联动 host/port/security_mode；完整发件邮箱＋显示名；连接测试与测试邮件分离；结果显示阶段、耗时、trace_id 与可重试性 | 成功只称「服务商已受理」；无原始异常堆栈 |
| `/ops/migration/experts` ExpertImportPage | PLT-13 | 向导 | Steps 4（步骤态完整）+ Upload.Dragger + 每项 Card（人设 Tag + 绑定 DataTable + 缺件 warning/未映射 info Alert + 导入按钮） | 导入补二次确认 |
| `/ops/orgs/migration` OrgMigrationPage | PLT-12 | 管理列表 | Input 组织 ID 查询 + MetricCard×4 + 名单 DataTable（邮箱/状态 StatusTag/已加入/重发计数≥3 危险 Tag）；重发/完成 ConfirmChange | 状态走 StatusTag |
| `/ops/reconcile` ReconcilePage | PLT-16 | 只读看板 | Tabs 4：每日恒等（HealthTag + violations 结构化列表）/每小时 frozen DataTable + SubjectActions/未配对分页 DataTable/轮次下钻 JsonDetail；SubjectActions 恢复消费 ConfirmChange + 正向调整 Modal | 裸 pre/ul→结构化；硬编码色清零 |
| `/login` 企业入口登录 | PLT-11 | 配置（公开） | 全屏居中品牌 Card（petrol 标识 + 字标「UWork 企业管理」+ 副题）+ Form（邮箱/密码）+ error Alert + loading Button；登录调公共端点 `POST /api/v1/auth/login/email`，成功落 `/ent`（无组织归属→开通向导）；**按公开 auth-config 渲染登录方式**；前端路由守卫 | 补品牌视觉；按配置渲染（现 380 白卡无品牌）；2026-11-23 双入口：原统一登录页收敛为企业入口 |
| `/ops/login` 运营入口登录 | PLT-01 | 配置（公开可达；建议仅内网，部署项） | 与企业入口同构的全屏居中品牌 Card（字标「UWork 平台运营」+ 副题）+ Form（邮箱/密码）+ error Alert + loading Button；登录调独立运营登录端点 `POST /api/v1/admin/auth/login`（**仅邮箱密码**，不按 auth-config 渲染其他登录方式），成功落 `/ops/overview`；非 operator 的 403 `ADMIN_FORBIDDEN` 以 Alert 呈现「仅平台运营可登录」；两入口无互链 | 2026-11-23 双入口新增 |
| `/ops/accounts` 运营账号管理 | PLT-18 | 管理列表 | PageHeader + 邮箱前缀检索 + DataTable（邮箱/姓名/状态 StatusTag/platform_role/创建时间）+ 行操作授权/回收/停用/恢复；变更一律 ConfirmChange（impact + 前后值）；负例错误码（`OPERATOR_SELF_REVOCATION_FORBIDDEN`/`LAST_OPERATOR_PROTECTED`）经 RFC 9457 `detail`＋`code` 透传展示；数据源 `GET /api/v1/admin/accounts` | 2026-11-23 由占位转实现（T6） |
| `/ent` 企业域（原 `/orgs` 占位收回） | US-ENT(阶段4) | 工作台 | 企业管理域入口，按 §5.2 企业 IA（`/ent`、`/ent/members`、`/ent/quota`、`/ent/policy`、`/ent/spaces`、`/ent/plan`，2026-11-22 Q-1 落定）+ §7.1 工作台规范阶段 4 建（T12） | — |

### 7.3 模型商业化三页规格（2026-11-25 重构）

#### 7.3.1 模型渠道 `/ops/model/channels`

- **卡片**：供应商与渠道名、已启用/已停用、密钥「已配置」、渠道模型数量、最近探活时间/结果/HTTP 状态；零模型显示「待完善」。不显示未配置密钥渠道，不展示优先级、权重、重试或参数映射。
- **新建抽屉**：`Steps` 依次为「选择供应商 → 配置连接 → 添加渠道模型」。供应商卡片仅名称与简短能力说明；预设只填名称与密钥，自定义另填供应商标识、地址与协议。
- **连接动作**：「测试连接」为一次性预检，不创建渠道、不保存密钥、不显示原始异常；创建按钮在服务端再次预检。密钥创建必填、不支持删除，编辑留空表示不变更。
- **模型选择**：支持搜索、全选、批量添加；每个候选提供「新增平台模型」或「关联已有平台模型」。新增时平台 ID 创建前可改，创建后只读；已添加项不可重复选择。
- **编辑复用**：直接进入渠道模型区，顶部为连接摘要，支持重命名、轮换密钥、探活、启停、同步、编辑上游 ID 与移除。响应必须提供非敏感的 `custom_base_url/custom_protocol/model_catalog`。

#### 7.3.2 模型配置 `/ops/models`

- **列表状态**：已下架、待配置、缺渠道、缺价格、可用；状态同时使用文字、图标与颜色，不能只靠颜色。列表不展示默认窗口或模型能力字段。
- **单抽屉分区**（栅格见 §4.1）：
  1. 基础配置：上架开关与可编辑显示名称；模型标识、供应商只读；`Descriptions column={2}` 两列，长字段通栏。
  2. 默认体验：上架状态与默认思考档两列；默认档只提供平台枚举 `off/low/medium/high/max`，实际支持档位由客户端官方模型卡裁决；不提供默认窗口控件或“恢复系统默认”。
  3. 用户价格：四维价格 2×2、最低计费、立即/指定时间生效；参考结构单价由服务端计算且只读；定时价格显示「待生效」；首屏必须出现「用户价格」。
  4. 高级价格与财务选项：独立折叠、默认收起；已有分时价规则常显，新增分时价表单默认收起并按需展开；支持时段/星期/折扣系数或四维绝对价，以及按供应商维护的四维成本价与生效时间。
- **禁止编辑**：`level_map`、思考风险、展示分组、排序、渠道技术字段；普通默认值直接保存，下架、用户价格与成本价变更显示影响确认。
- **默认体验保存契约**：`PUT /api/v1/admin/models/{id}/defaults` 提交 `is_available/default_level`，显示名变更时附 `display_name`；空字符串清空覆盖并恢复自动命名；`default_window_ratio` 为已删除字段，携带即 400。

#### 7.3.3 套餐管理 `/ops/plan`

- **卡片与筛选**：个人/组织/体验三个筛选；卡片显示名称、受众、在售状态、价格/周期、包含积分/赠送/有效期，仅组织显示固定席位。
- **编辑抽屉**：通用字段为名称、受众、价格、周期、积分、赠送、有效期、在售开关；组织增加固定席位，个人/体验隐藏席位；体验隐藏价格、周期、赠送与席位，只保留积分、有效期、在售开关与「新注册自动发放一次」说明。
- **当前配置**：新建默认下架；保存携带 `expected_config_version`，409 `PLAN_CONFIG_CHANGED` 时刷新并重新确认。确认文案说明只影响新订单与后续续费。
- **体验摘要**：体验筛选上方显示发放中批次、累计发放积分、获发账号数；数据来自套餐快照批次。
- **删除概念**：不显示版本号、`limit_key`、限额键值行、草稿、发布、退役、版本 diff 或任意 `seats` 输入。

#### 7.3.4 企业组织套餐 `/ent/plan` 与开通向导

- 组织套餐卡只展示当前在售 organization 套餐及固定席位；不同席位通过不同套餐选择。
- 开通向导提交 `plan_id/config_version/organization_name/可选 credit_code`，不提交 `seats`；配置冲突时刷新套餐。
- 当前订阅卡显示 `plan_snapshot_id`、快照席位/积分/周期/自动续费/到期时间；续费与升级使用当前在售套餐，权益历史不读取当前套餐。

## 8. 状态与反馈总则

- **loading**：表格骨架/Spin；按钮 loading；概览指标卡骨架；禁白屏等待。
- **empty**：EmptyState（必要说明 + 动作）。
- **error**：页面级 ErrorBoundary + Result；mutation 失败经 Feedback 展示 RFC9457 `detail`/`code`，**不静默**（现多数 mutation 无 catch，须补）。
- **success**：Feedback 成功提示**说明生效时机**（如「下一轮生效」「对后续邮件立即生效」，回指各 US 判据）。
- **危险变更**：一律 ConfirmChange（impact + diff），okButton danger。

## 9. 无障碍与键盘

- 全部交互键盘可达；focus 可见（`focusOutline`）；菜单/表格/弹窗/抽屉焦点管理走 AntD 既有能力。
- 对比度 ≥4.5（§3.7 浅色已量测；深色落地渲染验证）。
- 状态不单靠颜色（图标形状 + 颜色，§6.1）。
- 动效尊重 `prefers-reduced-motion`（`motion:false`）。
- 语义化标题层级（PageHeader h1/节 h2）；表格表头语义。

## 10. 落地约束

- **零内联硬编码样式**：现 89 处/22 文件内联 style 清零，改 token 驱动 AntD props / `theme.useToken()` / `Flex`/`Space`。
- **零自定义 CSS 文件**：不新增 css/less/scss（§13.5）；必要 CSS 变量经 `theme.cssVar` 桥接。
- **token 单源**：所有颜色/间距/圆角/字体/动效读 token，禁硬编码 `#fff`/`#fafafa`/魔法数。
- **三态主题持久化**：浅/深/跟随存 localStorage，刷新保持。
- **术语**：遵守 glossary 标准词（参考结构单价／组织／专家／积分），A.5 禁用词零命中；设计词汇沿 §13.5 用 token／主题，不引入未登记复合词。
- **依赖方向**：domains→共享层单向；GUARDRAIL-14 脚本现未含 console 域分层规则，T17 扩脚本或靠域目录约定 + 审查兜底（登记 T17）。
- **禁静态反馈**：无静态 `message.*`/`Modal.confirm`/`notification.*` 残留（现 33 处静态调用、main.tsx 无 antd `App`），一律 `App.useApp()` hook 版，确保吃主题。

## 11. 验收判据（T17 验收，进阶段4解禁门）

| 编号 | 判据 | 验证方式 |
|---|---|---|
| UI-1 | GUARDRAIL-20：token 单源 + 浅/深各页关键配对渲染对比度 ≥4.5（浅 Menu=Active、深 Menu=PrimaryText；终态文字=Tertiary；暗描述提亮）；对比度断言用 `theme.getDesignToken` 派生，**不抄色阶常量**（避免第二 token 源） | 自动化对比度脚本 + 逐页走查（浅/深各一遍） |
| UI-2 | 零内联硬编码样式；自定义 CSS 仅限全局重置文件，其余样式走 token/组件 | grep 内联 style/硬编码色 + 文件扫描 |
| UI-3 | 浅/深/跟随三态可用且持久化 | 切换 + 刷新走查 |
| UI-4 | 菜单扁平分组 + 入口域门控（双入口：两域令牌分储、持错域令牌被引导至对应登录页、无域切换器；2026-11-23 改判）+ 图标 + 清标签 | 走查 + 两入口分别登录 |
| UI-5 | 概览页指标/健康/待办/快捷入口渲染真实数据（元数据级，无正文），钻取可达 | 真实 dev 走查 |
| UI-6 | 形态/浮层规范：列表 DataTable、长编辑 Drawer、配置页内、高风险确认 Modal；不得 Modal 套 Modal；行高 40/48、标题省略、空态精简、表单标签在上/错误在下/保存反馈说明生效时机 | 逐页走查 |
| UI-7 | 键盘可达 + focus 可见 + reduced-motion | 键盘走查 + 系统减弱设置 |
| UI-8 | 状态色/图标单源（StatusTag），6 处重复映射清零 | grep STATUS_TAG 残留 |
| UI-9 | mutation 失败不静默、展示 RFC9457 detail | 断网/错误注入走查 |
| UI-10 | `make console-check`（typecheck + vitest）绿；共享组件（StatusTag/DataTable/PageHeader/MetricCard/DetailDrawer/ThemeProvider/OverviewPage）有组件测试 | 门禁 + 测试 |
| UI-11 | 术语禁用词零命中 | `make guardrails` terms |
| UI-12 | 逐页验收回指 US-PLT 编号 | 走查记录对回 platform.md GWT |
| UI-13 | 无静态 message/Modal.confirm/notification 残留 | grep 扫描 |
| UI-14 | 系统设置为单入口＋左侧分节导航，两分节均为状态摘要/设置卡片/底部固定操作条三段式；邮件预设/完整发件邮箱/分阶段测试可用；渠道预设/模型同步/选择性添加/结构化策略可用；无裸 JSON 主编辑面 | 真实接口 + 浏览器走查 |

## 12. 依赖与缺口登记

| 项 | 性质 | 处置 |
|---|---|---|
| `@ant-design/icons` | 补直接声明（现为 antd 传递依赖已锁，菜单未显式用图标） | package.json 补直接依赖声明（与 antd 6 兼容版）；本文图标体系依赖它 |
| AntD 6 `Alert` 用 `title`（非 `message`） | v6 API 现状 | 现有代码已符合，新组件沿用 |
| 邮件配置摘要 GET | **已覆盖** | 整改计划 T01 登记 / T12 实现（F35）；本文引用，不重复登记 |
| 登录接线/会话/三态走查 | **已覆盖** | T02（会话/刷新/logout）/ T13（三态走页面）/ T14（浏览器复验）；本文只定登录页视觉/前端门控/按配置渲染 |
| 页面功能接线缺陷 | **已覆盖** | T13（F36）/ T12；本文只定视觉/形态 |
| 视觉/IA/概览/形态重设计 | **缺口 → T17** | 整改计划新增 T17 承载，进阶段4解禁门；依据本文 |
| 概览聚合接口 | 不新增 | 概览由现有只读接口组合（§7.1）；性能优化聚合接口另议另登记 |
| 图表库 | 现无（概览/对账/用量可视化） | 引入时按 §3.8 色板；本轮概览先用 MetricCard/结构化列表，图表另议 |
| 企业管理域路由/接口/工作台 | 阶段4 | 路由已落定本文 §5.2（2026-11-22 Q-1）；接口已登记 software-design（§7.8/§5.3/§5.9/§5.12/§8.8）；T12 按此实施 |

## 13. 与既有文档关系

- **§13.5 是界面规范真源**，本文为 console 落地细化，不推翻；新增 console 特有规则（如 Menu 选中文字 override）属细化，冲突回写 §13.5。
- **接口唯一登记 software-design.md**：本文不定义接口；邮件 GET 引 T01/T12，概览组合现有接口不新增。
- **需求判据真源＝三端故事 GWT**：逐页验收回指 US-PLT（platform.md）/US-ENT（enterprise.md）。
- **执行载体＝整改计划 T17**：本文视觉/IA/概览/形态由 [../plans/phase-0-3-foundation-remediation-2026-11.md](../plans/phase-0-3-foundation-remediation-2026-11.md) T17 执行，进阶段4解禁门；功能接线/会话/邮件 GET 由 T02/T12/T13/T14 承载，本文不重复。
- **本目录 README §0 设计正文表**登记本文；术语沿 glossary，无新增业务术语。