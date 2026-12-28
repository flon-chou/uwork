# console 统一界面设计（平台运营 + 企业管理）

> 元信息：角色=uwork-console 界面设计落地细化｜状态=基线 v6（2026-11-30 审查闭环：能力包、来源幂等、钥匙串前置、深色链接与单层浮层）｜更新=2026-12-28（能力市场 `--mk-*` 收敛为 AntD cssVar 单源映射，§3.9；能力市场交互收敛：卡片只开抽屉、抽屉唯一操作 hub、元信息统一 EditInfoModal，§7.4）
> 上游真源：[architecture.md](architecture.md) §13.5（界面规范）、[glossary.md](../specs/glossary.md)（术语）、[README.md](../specs/README.md) §1（分端与工程结构）
> 关联：[software-design/](software-design/README.md) §7（接口唯一登记）、[platform.md](../specs/platform.md)（US-PLT 判据）、[enterprise.md](../specs/enterprise.md)（US-ENT 判据）（历史整改载体：阶段 0–3 基础整改轮）
> 本文是 §13.5 在 console 的**落地细化**，不推翻 §13.5；如有冲突以 §13.5 为准并回写正文，不另立平行口径。

## 0. 文档角色与范围

- **范围**：uwork-console 全量现有页重设计 + 平台运营/企业管理**双域共用设计系统** + **平台运营概览页**。企业管理域已实现工作台、成员、额度、策略、空间、套餐六个路由，沿用本文外壳与组件规范，不另建独立前端包。
- **工程结构裁定**：一个工程两套业务（AGENTS.md、uwork-console/README.md、本目录 README §1 三处一致），**不拆独立前端包**；边界靠域目录 + **双入口**（企业入口与运营入口各自登录、会话域分离）+ 入口域门控路由 + 后端鉴权表达。
- **与整改计划分工（去重）**：本文承载当前视觉/IA/概览/能力市场规范；历史整改计划只作为实施证据，不再作为当前范围或开工授权。下列已由整改计划覆盖，本文引用不重复：
  - 登录接线/会话/刷新/logout 加固 → T02；operator/普通/过期三态走页面 → T13；真实浏览器复验 → T14。
  - 邮件配置摘要 GET → T01 登记 / T12 实现（F35）。
  - 页面功能接线缺陷（创建入口/编辑丢ID/专家版本/套餐发布/导入全文/GET body→POST）→ T13（F36）/ T12。
- **不在范围**：客户端前端（延后到工作台实现前单独设计）；官网（独立顶层 `uwork-site/`、Astro、独立发布，另轮）；企业域新增业务功能与客户端工作台；后端接口实现（目标契约登记在 software-design，缺口见 §12）。
- **交付形态**：本设计规格为落地真源，实施须严格遵守；完整 token 表/组件规范/形态规范/逐页规格/验收判据均在本文。

## 1. 设计基线与原则

- **视觉方向**：深海蓝 `#1F4FA6` + 冷灰中性，现代智能平台气质。**无 AI 味**：不用紫/靛套路色、不用霓虹渐变、不用玻璃拟态/壁纸、不用无数据源趋势图与装饰 Hero（§13.5 硬禁）。性格靠中性层次 + 一个克制主色 + 清晰排版取胜。
- **页面文案**：不展示 REQ/US/ADR/Task 等需求设计编号；内部字段名只在详情、错误诊断或复制场景出现。页面描述只写用户任务与数据口径，不写“只读源指标、不含正文”等设计约束。
- **治理硬约束（§13.5，逐条承接）**：
  1. AntD ConfigProvider token 是**唯一主题来源**，经 `theme.cssVar`（`key=uwork-console`）桥接 CSS 变量（实际 `--ant-*`）；`market.css` 的 `--mk-*` 仅是语义别名映射（§3.9），不维护并列色板；不引入第二套主题系统，不写自定义 CSS。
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
│   ├── presets.ts    可切换预设(默认 deep-sea-graphite；预留改主色/中性/圆角/密度)
│   └── ThemeProvider.tsx  ConfigProvider(theme+cssVar)+App+三态切换+持久化
├── components/       共享设计系统组件(两域共用，见 §6)
├── layout/           AdminLayout 壳 + 域导航配置 + 入口域门控(见 §5)
├── domains/
│   ├── platform/     平台运营 pages/api/routes(现有页迁入 + overview 概览页)
│   └── enterprise/   企业管理（已实现路由，沿用本文规范）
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
| `colorPrimary` | `#1F4FA6` | 深海蓝，白字对比 7.70:1 |
| `colorSuccess` | `#047857` | 翡翠绿，与主色拉开色相（绿 vs 蓝） |
| `colorWarning` | `#B45309` | 琥珀棕，白字 5.02:1（取深档保 AA） |
| `colorError` | `#DC2626` | 红，白字 4.83:1 |
| `colorInfo` | `= colorPrimary` | 信息复用主色族，不引入竞争蓝 |
| `colorTextBase` | `#101828` | 石墨微冷近黑，派生文本梯度 |
| `colorBgBase` | `#FFFFFF` | 白底派生 |
| `borderRadius` | `6` | 控件圆角 |
| `fontSize` | `14` | 正文基准 |
| `controlHeight` | `32` | 控件高度 |

主色/语义色阶由官方 `@ant-design/colors` `generate(seed)` 派生（算法已用 AntD 默认蓝板逐位校验一致）；中性表面/边框用 §3.4 显式 map token（graphite 预设）。

### 3.2 主色阶（深海蓝，浅色，已量测）

| 序 | token | 值 | 用途 |
|---|---|---|---|
| 0 | `colorPrimaryBg` | `#D8DFE6` | 选中/悬停面淡染（非中性灰） |
| 1 | `colorPrimaryBgHover` | `#B4C6D9` | 淡染面悬停 |
| 2 | `colorPrimaryBorder` | `#89A7CC` | 主色描边 |
| 3 | `colorPrimaryBorderHover` | `#6289BF` | 描边悬停 |
| 4 | `colorPrimaryHover` | `#3E6BB3` | 主色按钮悬停 |
| 5 | `colorPrimary` | `#1F4FA6` | 主操作/链接/焦点 |
| 6 | `colorPrimaryActive` | `#123580` | 主色激活；**Menu 选中文字**（见 §3.7） |
| 7 | `colorPrimaryTextHover` | `#081F59` | 主色文字悬停 |
| 8 | `colorPrimaryText` | `#020E33` | generate 色板参考；AntD map token 实派生为 `colorPrimary` |
| 9 | `colorPrimaryTextActive` | `#00030D` | generate 色板参考 |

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
> **2026-11-30 实测口径修正**：AntD map 算法对 `colorPrimaryText` 族的实派生为 Text=`colorPrimary`(#1F4FA6)、TextHover=`colorPrimaryHover`(#3E6BB3)、TextActive=`colorPrimaryActive`(#123580)，与上表序 7–9 行（#081F59/#020E33/#00030D）不一致；§3.7 所引「主色文字/白底 7.70」配对与实派生一致（即 `colorPrimaryText`=#1F4FA6）。上表序 7–9 保留为 `generate()` 色板参考值，非 AntD token 实派生；对比度断言以 `theme.getDesignToken` 实派生为准。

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
- 已量测暗色主色派生（底 `#0B0E14`）：`colorPrimary`=`#1D4690`（白字 9.01:1 ✓）、`colorPrimaryBg`=`#172640`、`colorPrimaryText` 默认=`#1D4690`（配容器 `#12161F` 仅 2.01:1 ✗、配布局底 2.14:1 ✗）。深色主题必须显式覆盖 `colorLink/colorPrimaryText=暗色板 Text[8]`（`#85A3C6`，配容器 6.94:1、配布局底 7.41:1）；Menu/Tabs/Segmented 选中态使用更亮档 Text[9] 或官方选中面对，不沿用默认 `colorPrimaryText`。
- 暗色中性文本已量测：`colorTextTertiary` 取 `#8A92A6`（配浮层 `#1A1F2B` 5.28:1 ✓、配容器 `#12161F` ✓）；原 `#7A8296` 配浮层仅 4.28 不达 AA，已提亮。终态弱化文字用 `colorTextTertiary`（暗 4.71 ✓），不用 `colorTextQuaternary`（暗 2.78 ✗）。落地仍按 GUARDRAIL-20 逐页渲染验证。
- **自定义暗色补丁算法的合并契约**（2026-12-01 修复）：`colorLink/colorPrimaryText` 的覆盖算法排在 `darkAlgorithm` 之后，必须合并派生链第二参——`(_seed, mapToken) => ({...mapToken, colorLink, colorPrimaryText})`。只展开第一参（种子）会把 `darkAlgorithm` 的整份派生结果丢掉，深色下间距/字号等全部 token 缺失、组件样式塌陷。

### 3.6 基参数派生与预设（可修改机制）

整套配色由下列**基参数**派生，改其一即重生成协调全套（仍 AntD token 单源，非第二套主题）：

| 基参数 | 默认 | 改动效果 |
|---|---|---|
| `primarySeed` | `#1F4FA6` | `generate()` 重生成主色阶 0–9 |
| `successSeed` / `warningSeed` / `errorSeed` | §3.1 | 重生成各语义色阶 |
| `neutralPreset` | `graphite`（浅/深两套 map token） | 切换中性冷暖（如改暖灰则换一组 map token） |
| `radius` | `6`（控件）/`8`（浮层）/`4`（标签） | 圆角档 |
| `density` | `default`（行高48）/`compact`（行高40，可叠 compactAlgorithm） | 密度档 |
| `algorithm` | `default` / `dark` / `compact`（可组合） | 浅/深/紧凑 |

- `presets.ts` 导出默认预设 `deep-sea-graphite`；预留改主色/中性/圆角/密度的派生入口。
- 运行时经 `ThemeProvider` 改 `ConfigProvider.theme` 切换；嵌套 ConfigProvider 继承未改 token。
- **边界**：客户端外观主题库已实施（2026-12，US-CLI-70）：默认浅/深两套中性灰＋四款内置壁纸主题，与本文 console 开发侧 token 预设是不同面，不混用；客户端不消费 console 主题令牌。

### 3.7 对比度验证（GUARDRAIL-20，浅色已量测）

| 配对 | 值 | 对比 | 判定 |
|---|---|---|---|
| 白字 / 主色按钮 | `#FFFFFF` / `#1F4FA6` | 7.70 | ✓ |
| 主色文字 / 白底 | `#1F4FA6` / `#FFFFFF` | 7.70 | ✓ |
| 主色文字 / 布局底 | `#1F4FA6` / `#F6F7F9` | 7.17 | ✓ |
| 白字 / 成功 | `#FFFFFF` / `#047857` | 5.48 | ✓ |
| 白字 / 警告 | `#FFFFFF` / `#B45309` | 5.02 | ✓ |
| 白字 / 危险 | `#FFFFFF` / `#DC2626` | 4.83 | ✓ |
| 正文 / 白底 | `#101828` / `#FFFFFF` | 17.75 | ✓ |
| 次要 / 白底 | `#475467` / `#FFFFFF` | 7.69 | ✓ |
| 描述 / 白底 | `#667085` / `#FFFFFF` | 4.97 | ✓ |
| 正文 / 布局底 | `#101828` / `#F6F7F9` | 16.56 | ✓ |
| **Menu 选中文字 / 选中面** | `#123580` / `#D8DFE6` | **8.46** | ✓（override 后） |

**关键裁定**：AntD 默认 Menu 选中文字用 `colorPrimary`(#1F4FA6) 配 `colorPrimaryBg`(#D8DFE6) 为 **5.73:1**，虽达 AA，但选中态与普通链接差异偏弱。因此 **Menu 组件 token `itemSelectedColor` override 为 `colorPrimaryActive`(#123580)**，得 8.46:1，位置感知更明确。同类「主色文字配主色淡染面」的组件（Tabs/Segmented 等）统一用 `colorPrimaryActive` 作选中文字；浅色普通链接用 `colorPrimaryText`，深色普通链接必须用暗色板 Text[8] `#85A3C6`，不得使用默认 `#1D4690`。

**暗色分档（已量测）**：`darkAlgorithm` 实派生的 `colorPrimaryText`(#1D4690) 配 `colorPrimaryBg`(#172640) 仅 **1.68:1 ✗**，配容器也只有 **2.01:1 ✗**。深色普通链接统一覆盖为官方暗色板 Text[8]=`#85A3C6`；Menu 选中对取 Text[8]/Bg[0]（6.95:1），Tabs/Segmented 选中面对使用 Text[9] 或更亮档并逐处量测。即浅色：普通链接=`colorPrimaryText`、选中=`colorPrimaryActive`；深色：普通链接=暗色板 Text[8]、选中=暗色板更亮档。

**终态弱化文字**：用 `colorTextTertiary`（浅 4.97 ✓ / 暗 4.71 ✓），**不用 `colorTextQuaternary`**（浅配填充 2.34 ✗ / 暗 2.78 ✗）；弱化靠减号图标 + 低饱和，不靠跌破 AA 的浅文字。

### 3.8 数据可视化色板（6–8 色，可区分）

`['#1F4FA6'(深海蓝), '#2563EB'(蓝), '#047857'(翡翠), '#B45309'(琥珀), '#DB2777'(玫红), '#06B6D4'(青), '#65A30D'(柠檬), '#475569'(石板)]`

- 靠**色相 + 明度 + 图案 + 直接标签**共同区分，不单靠颜色；**不含紫**。
- 用于概览/对账/用量等图表（现无图表库，引入时按此色板，见 §12）。

### 3.9 市场域 `--mk-*` 单源映射（2026-12-28）

- **单源**：`ThemeProvider` 的 `ConfigProvider` 启用 `cssVar.key='uwork-console'`，AntD v6 按 `--ant-<token>` 命名在 `.uwork-console` 作用域类（`App` 根与各组件/portal 根自带）声明全部 CSS 变量；同一作用域内 `market.css` 只保留 `--mk-*: var(--ant-*)` 语义别名与 `.mk-*` recipe，**删除并列字面量色板**，页面组件零改动。
- **暗色**：不再以 `[data-mk-theme='dark']` 手工反色；浅/暗变量由 `defaultAlgorithm`/`darkAlgorithm`（§3.5）自动派生并在 `.uwork-console` 切换。`data-mk-theme` 属性保留为作用域/测试标记，不参与配色。
- **映射口径**（`market.css` 顶部为真源）：
  - 主色/文本/表面/描边/悬停/选中 → `colorPrimary*`、`colorText*`、`colorBg*`、`colorBorder*`、`colorFillTertiary` 等 AntD 语义 token；主色 `#1F4FA6` 仅由 `presets.ts` 种子单源派生。焦点环 `--mk-ring` 取 `colorPrimaryText`（`colorPrimaryBorder` 在暗色对比不足 3:1）。AntD 无独立强描边档，`--mk-border-strong` 收编 `colorBorder`。
  - 圆角/控件高 → `borderRadiusLG`（卡片 8）/`borderRadius`（控件 6）/`controlHeight`（32），与 §4 及 `controls.ts` 口径一致；`--mk-gap`/`--mk-ease`/`--mk-t-fast` 为零主题感知版式/动效常量保留。
  - 状态 chip（`--mk-success/warning/error-{fg,bg,border}`）→ AntD 预设色板 `--ant-{green,gold,red}-{9,1,3}`。原因：语义状态 token（`colorSuccessText/Bg` 等）在浅色 2.63、暗色 2.71，不达 11px chip 的 AA 4.5；预设色板由同一主题算法浅/暗自动派生且实测 ≥4.5（对比度断言见 `theme/__tests__/marketChipContrast.test.ts`，从 `getDesignToken` 实派生解析，不抄色值）。
  - 骨架底 → `colorFillTertiary`/`colorFillAlter`；阴影 → `boxShadowTertiary`。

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
- 模型列表页平台价列：主显示「输入 X / 输出 Y 积分/百万 token」（X/Y 为 `*_credits_per_mtok` 格式化值），展开/详情显示四维平台价（积分/百万 token），不再出现「积分/千 token」文案；`decision_input` 等仅输入适用的形态只显示实时输入价，其余维度显示「不适用」，Batch 未接入只读提示同型。
- 模型配置抽屉：基础配置以单行状态元信息（当前状态、供应商、模型标识省略）＋显示名称与默认思考档同一行两列（上架开关在模型列表行内，不进入抽屉）；供应商原价（币种与单位只读显示在标题右侧）与平台价格设置（系数/兑换比例（平台级只读）/最低计费/生效方式四列＋五格平台价预览栅格）分区，分区以细分隔线与紧凑间距衔接；高级价格选项独立折叠、默认收起；`model_purpose=decision` 不显示向量维度，`billing_profile=decision_input` 价格表单只显示实时输入原价与平台价、其余维度「不适用」（与 `embedding_input`/`rerank_input` 同型）。
- 栅格间距只取间距 token（如 `marginMD`），不写裸数值。

## 5. 布局壳（AdminLayout 重设计，显式分域）

### 5.1 Sider（宽 240，浅色，可折叠）
- 弃默认深 Sider + 白 Header 拼色；改**浅色 Sider**（`colorBgContainer`）+ 右侧 `colorBorderSecondary` 细边框。
- 顶部品牌区（2026-12-01 视觉整改）：64px 高、左右 16 内边距，30px 深海蓝圆角标识块（`borderRadiusLG`）+ 「UWork 控制台」字标（`fontSizeHeading4`/`fontWeightStrong`），底部 `colorBorderSecondary` 细分隔线；折叠态只留居中标识块。
- **入口域单一菜单（2026-11-23 运营端双入口裁定，替代原「域切换器」）**：布局壳按入口域只渲染所属域的分组菜单——运营入口（`/ops*`）只渲染平台运营组，企业入口（`/ent*`）只渲染企业管理组；**不设域切换器**（两域无互链，operator 兼任组织成员须分别经两入口登录）；持错域令牌进入时守卫引导至对应入口登录页（§2）。
- 下方为**当前域扁平分组菜单**：分组只显示标签，菜单项直接平铺，不展开二级、不维护 openKeys；折叠态留图标 + Tooltip。
- 菜单度量（2026-12-01，参考工作台）：菜单项行高 44、字号 15、左右内边距 16、图标 16 + 间距 12，**选中态＝全幅色带（无圆角，铺满 Sider 宽度）**，选中文字 `fontWeightStrong` 加粗（浅 `itemSelectedColor=colorPrimaryActive`、深 `darkItemSelectedColor=官方暗色板 Text[8]`，§3.7）；分组标题 13px/`colorTextTertiary`，组间留白 12，与菜单项共用 16 左侧基线（`layout/AdminLayout.tsx` + `styles/global.css` 单源）。
- 折叠触发（2026-12-01）：Sider 自带 trigger 关闭（`trigger={null}`），改为骑在 Sider 右边框上的 28px 圆形按钮（`MenuFold/MenuUnfold`，主色图标 + `colorBgContainer` 面 + `colorBorder` 边 + `boxShadowTertiary`），纵向位于顶栏之下 12px；键盘可达，`aria-expanded` 表达开合态。
- 全局重置 `html/body/#root` 的 margin、width、height 与 body 背景，消除浏览器默认 8px 白边；布局根使用 `height:100vh; overflow:hidden`，Sider 与 Header 固定在视口内，不随主内容滚动。Sider 菜单与 `Layout.Content` 分别独立滚动，布局高度由 `#root` 单源承载。

### 5.2 菜单信息架构（平台运营域：1 个顶级项＋4 组）

- 未实现入口不占有效导航；已实现入口保持可达，不用占位页冒充功能。

> 重做依据 [platform.md](../specs/platform.md) §1.1 平台供给侧叙事「有货/有价/有规则/有账/有退路」，按运营心智模型分组，而非平铺功能清单。每组配图标，概览为域首页。

**平台运营域**（运营入口；`platform_role='operator'`；路由统一 `/ops` 前缀——2026-11-23 运营端双入口裁定，旧无前缀运营路由删除、不留兼容）：
| 分组 | 菜单项 → 路由 |
|---|---|
| （顶级项） | 运营概览 `/ops/overview`（域首页，`/ops` 重定向至此） |
| 供给 | 能力市场 `/ops/capability-market`（插件／技能／连接器三 Tab）、能力类别 `/ops/capability-categories`（字典维护，平台专属）、专家定义 `/ops/experts` |
| 模型 | 模型渠道 `/ops/model/channels`、模型配置 `/ops/models`、套餐管理 `/ops/plan` |
| 运营 | 运营账号 `/ops/accounts`、对账看板 `/ops/reconcile`、模型不生效率 `/ops/ineffectiveness` |
| 系统 | 系统设置 `/ops/settings`（左侧分节：登录与注册 `/ops/settings/auth`、邮件服务 `/ops/settings/mail`、计费设置 `/ops/settings/billing`、默认模型 `/ops/settings/model-defaults`）、组织迁入 `/ops/orgs/migration` |

分组标题与菜单项图标共用同一条左线（内边距 12），分组内条目不再额外缩进；企业端菜单套用同一规则，分组不动。

**企业管理域**（组织 admin/owner；4 组，路由已实现；路由命名见 2026-11-22 Q-1/P-9 裁定，接口登记见 software-design §7.8/§5.3/§5.9/§5.12/§8.8）：
| 分组 | 菜单项 → 路由 |
|---|---|
| 工作台 | 组织工作台 `/ent`（域首页＝组织总览：组织信息/席位三数/额度水位/快捷入口；未加入组织时空态=开通向导——选固定席位套餐→组织信息→支付，US-ENT-15 建团首购） |
| 成员与额度 | 成员管理 `/ent/members`（含邀请管理子视图：单个/CSV 向导/四态/重发撤销，不另立顶层路由）、额度管理 `/ent/quota` |
| 治理 | 组织策略 `/ent/policy`、组织空间 `/ent/spaces` |
| 套餐与用量 | 组织套餐 `/ent/plan`（当前订阅卡/席位变更/续费/自动续费开关/支付跳转回跳）；组织用量与审计**菜单不展示**（US-ENT-12 P1） |

> 企业管理 IA 源 [enterprise.md](../specs/enterprise.md) §1.2；本文定视觉/布局/组件/工作台规范，路由与接口以 software-design 登记为准（2026-11-22 Q-1 落定）。

### 5.3 Header（`colorBgContainer`，细底边框，64px 高）
- 左：**面包屑**（域 / 分组 / 页）；非末级 `colorTextDescription`、末级 `colorText`，分隔符 `/`。折叠触发已移到 Sider 右边框（§5.1），顶栏不再重复放置。
- 右：**主题切换**（浅 / 深 / 跟随系统，单一图标圆形 text 按钮下拉，持久化 localStorage；**不再并排 Switch**，同一能力只留一个入口）+ 用户头像/名/角色下拉（实色主色头像 + 入口域名；**退出登录为正经菜单项**，弃裸 `<a>`；logout 语义见 T02）。**运营入口的用户下拉另含「修改密码」**（2026-11-23 运营端双入口 T7：Modal 三字段=旧密码/新密码/确认新密码 → `PUT /api/v1/admin/me/password`；成功反馈后引导重新登录；旧密码错误的 401 在弹层内原样呈现，不按会话失效登出），企业入口不提供该项。用户区名随入口域显示「平台运营」/「企业管理」。

### 5.4 Content
- padding 24（`paddingLG`），全宽（后台不约束最大宽）；Content 使用 `flex:1; min-height:0; overflow:auto`，是主内容唯一纵向滚动容器。
- 每页以 **`PageHeader`** 开头（标题 20/600 单行省略 + 描述 + 右侧主操作），弃长 Card title。
- 配置页不再套整页 Card：用分区标题、分隔线与表单组承载；状态摘要置顶，危险操作与测试结果就近展示。概览页用指标卡网格（§5.5、§7.1）。

### 5.5 页面形态规范（什么页面用什么布局）

| 形态 | 适用页面 | 容器与结构 |
|---|---|---|
| **概览/工作台** | 平台运营概览、企业工作台 | 健康摘要 + 4 个核心指标 + 待办/快捷操作 + 可收起明细；不再十卡等权平铺 |
| **能力市场** | 插件/技能/连接器 | 单入口三 Tab；每 Tab 独立筛选＋图标卡片网格＋新建方式入口；详情走 Drawer，第三方同步/导入走 Modal |
| **管理列表** | 专家/成员/审计/对账名单 | PageHeader（主操作）+ 筛选区 + DataTable；详情走 Drawer |
| **商业配置** | 模型渠道/模型配置/套餐管理 | PageHeader + 筛选 + 卡片或模型表格；创建与编辑走单个 Drawer |
| **配置** | 系统设置/组织策略/公告 | 系统设置使用左侧分节＋三段式（状态摘要、设置卡片两列栅格、分节底部固定操作条）；其它配置页保留状态摘要与分区 Form；不套整页 Card，保存反馈说明生效时机 |
| **详情/版本/diff** | 版本历史、定义 diff、轮次下钻 | **Drawer**（保留列表上下文）或页内 Descriptions；弃页内追加 Card |
| **向导** | 上传能力版本 | 多步 Modal（≤720）或独立页；步骤态完整 |
| **只读看板** | 对账看板 | Tabs + DataTable/指标卡 + JsonDetail |

### 5.6 浮层选型规范（Modal / Drawer / 页内）

| 场景 | 选型 | 宽度 | 理由 |
|---|---|---|---|
| 二次确认 / 破坏性操作 | **Modal**（ConfirmChange） | ≤480 | 聚焦阻断，展示 impact + diff |
| 短表单创建/编辑 | **Modal** | ≤720 | 非商业域的短任务；不承载模型目录或多步策略 |
| 第三方目录/同步/导入 | **Modal** | 880（目录）/ 720（配置） | 搜索、多选、行内预览与逐项结果在同一任务流内完成；不再叠 Drawer |
| 商业配置创建/编辑 | **Drawer** | 720（渠道模型管理 1120） | 渠道三步、模型配置与套餐共用任务内单抽屉，不叠 Modal；渠道抽屉承载候选模型批量表格与多列编辑控件，列宽合计须等于内容区宽，故单列 1120 档 |
| 详情查看 / 长编辑 / 版本 diff | **Drawer**（右侧滑出） | 440–1120；窄屏 `100%` | 保留列表上下文，可对照；一次只打开一个操作层 |
| 复杂配置 / 多 Tab 详情 | **页内** | 全宽 | 空间充足，非浮层 |
| 商业多步向导 | **Drawer 内 Steps** | 720 | 渠道新建使用一个抽屉；不在 Modal 上再叠确认 Modal |

- 规则：查看/编辑详情**优先 Drawer**；第三方目录预览必须在 Modal 内以 `Collapse` 或 `Card` 行内展开，不叠 Drawer。密钥轮换、停用、批量删除等高风险动作才用 ConfirmChange；普通编辑在 Drawer/页内展示变更摘要并单次提交，不叠浮层。原生 JSON 仅作为高级逃生口，默认界面必须由强类型结构化控件承载。
- 浮层表面 `colorBgElevated` + `boxShadowSecondary`；蒙层 `colorBgMask`；焦点管理走 AntD 既有能力。
- **浮层内表格**：列宽合计＝浮层内容区宽（表头容器 `overflow hidden`、表体可见溢出，宽度不等即表头与表体错位）；长列表自带滚动区（`scroll={{x,y}}`），只有列表滚动，表头随列表固定、不做整层吸顶（吸顶表头会脱离表格悬停在浮层内容上）；浮层体不因表格产生横向滚动。窄屏浮层全宽，表格在其自身区域内横向滚动。

### 5.7 系统设置域
- 侧栏仅一个「系统设置」入口；路由为 `/ops/settings`，子路由 `/ops/settings/auth`、`/ops/settings/mail`、`/ops/settings/billing`、`/ops/settings/model-defaults`；旧 `/ops/collaboration*` 路由直接删除，不保留兼容。
- 页内只有一个 h1「系统设置」；桌面端左侧 200px 分节导航，右侧为当前分节内容，当前项由 URL 推导，刷新与未知子路径回退不破坏深链；窄屏折叠为顶部 `Segmented`，分节内容改单列。
- 每个分节采用三段式：顶部状态摘要（现有指标卡组件）→ 若干设置卡片（标题＋一句说明，卡片内两列表单栅格，控件统一最大宽度）→ 分节底部固定操作条（「保存」＋未保存提示）。页头与桌面分节导航固定，只有右侧分节内容区滚动；底部操作条由分节外壳页脚承载，贴视口底边、无外边距、不与滚动内容重叠。状态与字段说明不直接平铺长文本：问题与说明以图标（异常为警告图标）置于对应位置，悬浮或聚焦显示详情，图标键盘可达。破坏性开关沿用二次确认。
- 子页标题使用 h2，设置卡片标题与说明同行；各分节共享状态摘要、保存反馈与风险确认样式，但接口与数据模型不变，不合成一个后端大接口。视觉全部走现有主题令牌，浅色与深色主题同时校验。
- 邮件服务预设只填非密钥默认值；实际凭证始终单独输入、加密存储、永不回显。

## 6. 共享组件规范（两域共用，单源）

| 组件 | 职责与规范 | 关键 token / API | 验收 |
|---|---|---|---|
| `PageHeader` | 页标题+描述+右侧操作区+可选返回；标题单行省略 | `Typography` title 20/600；`Flex` justify | 每页统一页头，无长 Card title |
| `StatusTag` | **统一状态注册表**（替换 6 处重复 STATUS_TAG）：枚举→图标+颜色 Tag | 见 §6.1 | 全站状态色/图标单源，终态弱化 |
| `DataTable` | 标准表格：行高 48/40、表头 `colorFillAlter`+title-md、仅悬停高亮无斑马、标题列省略、sticky 头、标准分页、loading 骨架、空态；自带纵向滚动区时不叠加吸顶（浮层内表头不得脱离表格） | `Table size/sticky/scroll/ellipsis`；`colorFillAlter` | 行高两档；无斑马；标题省略 |
| `MetricCard` | 概览核心指标卡：标签+数值+状态/说明+可选图标；点击钻取；不放无数据源趋势 | `Card`+`Statistic`+`fontVariantNumeric` | 仅核心指标使用，数值不换行 |
| `DetailDrawer` | 详情/版本/diff 抽屉：标题+内容+操作；保留列表上下文 | `Drawer size/footer/styles/destroyOnHidden`；`size` 支持 `440/480/560/640/720/880/1120/100%`；`colorBgElevated` | 桌面定宽，窄屏全宽；详情走 Drawer 非页内追加 Card |
| `Form` 规范 | 竖排标签在上、错误在字段下；数字用 `InputNumber`、数组用多选/`Select mode=tags`、JSON 用带校验结构化编辑；保存反馈说明生效时机 | `Form layout="vertical"`；`Form.Item` | 无裸 JSON TextArea/逗号串/数字 Input |
| `ConfirmChange` | 危险变更二次确认（impact Alert + diff Table）；**所有危险变更真经过它** | `Modal` okButton danger；`Alert title`（v6） | 价格/导入等不再直存 |
| `EmptyState` | 精简空态：必要说明 + 动作 | 官方 `Empty` + `Table locale.emptyText` | 无冗余装饰 |
| `CapabilityIcon` | 能力图标**单源组件**（2026-12-02 收敛 MarketIconTile，D1）：40px 实色容器；解析 能力级 icon_key→版本 icon_key→品牌→类型默认；经图标资产读取面取本地资产，图片 `contain`，失败回退类型默认；禁文字图标 | `Avatar`/`img` + `@ant-design/icons` | 三类能力无破图、无文字图标；全仓无平行兜底组件 |
| `ExternalMarketModal` | 第三方目录：搜索、多选、行内预览、配置、逐项结果 | `Modal`+`Input`+`Checkbox`+`Pagination`+`Collapse`/`Card` | 单层浮层；前端不直连外部源，单项失败不中断 |
| `SecretConfiguredTag` | 凭证已配置/未配置 Tag + Tooltip 更新时间，**永不回显明文** | `Tag`/`Tooltip` | 明文零回显 |
| `Feedback` | 全局 mutation 成功/失败反馈，**失败不静默**、展示 RFC9457 detail；成功说明生效时机 | `App.useApp()` message/notification（主题化，hook 版） | 无静默失败 |
| `JsonDetail` | 结构化/等宽代码块呈现 JSON（替换对账裸 `<pre>`） | `fontFamilyCode`+`colorFillAlter`+`borderRadiusSM` | 无裸 pre 硬编码色 |
| `ThemeProvider` | ConfigProvider(theme+cssVar)+App+三态切换+持久化 | `theme.algorithm`/`cssVar` | 浅/深/跟随可用且持久 |

> **官方优先边界（复审裁定）**：AntD 6 **无 PageHeader**（v5 已移至 pro-components，**禁引 pro-components**），PageHeader 为 Typography+Flex 薄装配；EmptyState 折进官方 `Empty` + `Table locale.emptyText`，不另建平行空态；DataTable 行高走官方 `size` 与 token padding，**不用 `components` 覆写平行渲染**；JsonDetail 用官方 `Typography` code/pre；MetricCard=Card+Statistic、DetailDrawer=Drawer、Feedback=App.useApp 均为薄装配，非平行实现。**禁静态 `message.*`/`Modal.confirm`/`notification.*`**（不吃主题 context），一律 hook 版。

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
> **功能接线整改**（创建入口可达/编辑目标ID/专家版本/套餐发布/导入全文/GET body→POST/邮件GET预填）已由整改计划 **T13/T12** 承载，本表只定**视觉与形态**，不重复其功能验收。US 回指 [platform.md](../specs/platform.md)。

### 7.1 运营概览页 `/ops/overview`（域首页）

- **形态**：健康摘要 → 4 个核心经营指标 → 需要处理/快捷操作 → 可收起对账明细。`/ops` 重定向至此；不再把十张指标卡按三组等权平铺。
- **首屏结构**：
  1. 页头「运营概览」+ 一句「查看市场供给、模型商业化与治理风险」+ 数据截至时间。
  2. 健康状态带：每日对账、冻结主体、未配对告警；正常时中性呈现，异常才使用语义色。
  3. 核心指标：已发布能力、已发布专家、启用渠道、在售套餐。
  4. 主内容区：左侧「需要处理」，右侧「快捷操作」；治理风险优先于供给草稿。
  5. 对账差异明细默认收起，有异常时显示数量并自动展开。
- **内容与来源**：
  - 核心指标沿用 `listCapabilities/listExperts/listChannels/listPlans` 只读列表。
  - 治理信号沿用 reconcile daily/hourly/unpaired 只读 GET；差异口径以 daily 为准，不混 hourly 事件口径。
  - 待办沿用能力/专家草稿、daily 差异、冻结主体；快捷入口沿用能力市场、专家、模型、对账路由。
  - 草稿数、价格版本等降为待办说明或次级信息，不再单独占卡。
- **数据约束**：只调列表/只读 GET；禁调能力/专家 detail（含人设/bindings 正文）与 POST 探活；不新增聚合接口、趋势、环比或热力图。
- **状态**：loading 用骨架；部分源失败时仅受影响指标显示 `—` 与「数据不可用」，其余继续可用；空态只保留必要说明和动作。
- **文案**：删除“只读源指标、不含正文”等设计约束；“恒等”改为“正常”，描述用“账目一致”；内部 `owner_type/owner_id` 只在风险详情出现。
- **交互与验收**：指标/待办可钻取；风险摘要用 480 Drawer；US-PLT-15/16 元数据级口径；浅/深对比度达标。

### 7.2 其余页面

| 路由 / 文件 | US | 形态 | 布局与关键组件 | 视觉/形态整改（功能接线见 T13/T12） |
|---|---|---|---|---|
| `/ops/capability-market` CapabilityMarketPage | PLT-02/03 | 能力市场 | PageHeader + Tabs（插件/技能/连接器，URL `?tab=`）+ 状态筛选 + 图标卡片网格 | 卡片显示图标/名称/状态/来源/版本/两行摘要；整卡点击打开详情 Drawer，卡片不承载操作按钮与下拉菜单 |
| └ CapabilityCreateChooser / ExternalMarketModal | PLT-02 | 新建/同步/导入 | 插件：创建草稿/上传；技能：创建/上传/SkillHub/魔搭；连接器：创建/MCP/魔搭，OpenAPI 目标且阻塞 | 第三方目录搜索、多选、预览、逐项结果；凭证只生成 key_ref，客户端钥匙串授权 |
| └ CapabilityDetailDrawer / VersionUploadWizard | PLT-02/03 | 详情/向导 | Drawer 展示图标、来源、信息与版本表，底部操作条为能力唯一操作 hub（编辑/编辑连接、编辑信息、上传新版、发布、下架/回滚、从上游刷新、删除）；上传沿用 Modal 720 + Steps 4 步 + Upload.Dragger，根目录须含 `capability.json` 与类型入口文件 | 操作条与禁用原因由 `capabilityMeta.ts` 单源 gating 决定；版本操作走 ConfirmChange；步骤说明用 `items[].content`；表单关闭用 `clearOnDestroy`/`preserve={false}` |
| └ CapabilityCategoryPage / CategorySelect / CapabilityCategoryRail | PLT-02 | 分类字典维护/选择/侧栏 | 维护页新建/编辑(code 禁改)/逻辑下架/restore/referenceCount；选择器与侧栏只读 published 字典 | 单选；appliesTo 过滤；存量豁免；<2 类隐藏侧栏 |
| └ PluginUploadModal / SkillImportModal / SkillEditorPage | PLT-02 | 插件两阶段/技能导入/在线编辑 | 插件 select→confirm；技能 zip/单 md 导入；Monaco 编辑器＋文件树＋revert＋发布闸 | 编辑器路由 `/ops/capability-market/skills/:id/edit`；预览净化 |
| └ EditInfoModal / McpRegisterModal / ModelscopeMcpImportModal | PLT-02/03 | 编辑信息/连接器注册/魔搭导入 | 编辑信息仅能力级展示字段＋分类；MCP 表单/JSON 双模式；魔搭导入 EnvSchema 键名 chips | 密钥值零收集；resetHeaders 开关防脱敏值回写 |
| `/ops/experts` ExpertsPage | PLT-04 | 管理列表 | PageHeader + DataTable（名称/类型/发布者/状态/版本数/操作） | 状态走 StatusTag |
| └ VersionHistory | PLT-04 | 详情 | **DetailDrawer**：版本 DataTable + 双 Select 结构化 diff | 弃页内追加 Card；diff 可读化 |
| └ DefinitionEditor | PLT-04 | 详情/编辑 | **DetailDrawer** 720 + Alert 披露 + Tabs（人设 TextArea；bindings/permissions/authorization/team 带校验结构化编辑）；kind 用 Select | 裸 JSON→结构化/带校验 |
| `/ops/model/channels` ChannelsPage | PLT-05 | 卡片列表 | PageHeader + 新建动作 + 供应商 Logo Card 网格；卡片显示供应商/名称/启停/密钥已配置/模型数/最近探活；空态只提供新建 | Logo 本地官方资产，未知供应商用 CloudServerOutlined；状态走 StatusTag，密钥零回显 |
| `/ops/models` ModelsPage | PLT-06/07/08 | 模型列表 | 固定列：模型/状态/默认思考/当前价格摘要/可路由渠道/操作；配置走单 Drawer | 状态文字＋图标＋颜色（含价格版本待重发、价格维度未补齐、系数未填、向量维度未补齐告警态），状态原因经状态标签悬浮或聚焦展示；无旧覆盖/价格/分时路由 |
| `/ops/plan` PlansPage | PLT-09/10 | 卡片列表 | PageHeader + 个人/组织/体验筛选 + Card 网格；编辑走单 Drawer；体验筛选上方 MetricCard×3 | 无版本号、限额键值与独立体验页 |
| `/ops/settings/auth` AuthConfigPage | PLT-11 | 系统设置 | 左侧分节导航＋三段式：状态摘要、登录方式/注册规则/登录页设置卡片（两列栅格）、底部固定操作条；域名白名单与方式顺序用结构化控件；影响预览后就地展示差异并发布 | 单一 h1；子页 h2；高风险发布保留确认 |
| `/ops/settings/mail` EmailConfigPage | PLT-19 | 系统设置 | 左侧分节导航＋三段式：状态摘要、服务商与连接/发件身份/凭证/诊断设置卡片、底部固定操作条；服务商预设联动 host/port/security_mode；完整发件邮箱＋显示名；连接测试与测试邮件分离；结果显示阶段、耗时、trace_id 与可重试性 | 成功只称「服务商已受理」；无原始异常堆栈 |
| `/ops/settings/billing` BillingSettingsPage | PLT-20/21 | 系统设置 | 左侧分节导航＋三段式：状态摘要（当前比例「1 元 = N 积分」、版本、最近变更人；未设置态显式提示影响）、兑换比例设置卡片（正数输入＋释义说明）、平台用量画像卡片（四组非负权重输入：输入/输出/缓存读/缓存写，实时显示权重和，和不为 1 禁保存；说明「仅用于计算客户端的相对消耗参考（比较用），不影响模型平台价、套餐积分与历史扣费」，初始值 60%/40%/0%/0）、底部固定操作条；比例保存二次确认展示影响面（将重发的模型数、跳过的模型清单、将重算的派生套餐数、保留的手工优惠套餐数），提交即全量重估、立即生效，返回结果就地展示报告；画像单独保存（携带 `expected_version`，只写画像、不触发重估），保存后就地回显新版本 | 不设默认值；变更写审计；无原始异常堆栈；画像改动不重估平台价 |
| `/ops/settings/model-defaults` ModelDefaultsPage | —（ADR-034，2026-12-23 增补） | 系统设置 | 左侧分节导航（页头与分节导航固定）＋右侧内容区独立滚动＋底部置底操作条：状态摘要（记忆模型、向量模型、默认重排模型与默认决策模型当前默认项的名称、来源「平台模型」与就绪状态、配置版本与最近更新时间；未配置、不在目录或不可用等状态经卡片标题旁状态图标以悬浮或聚焦详情呈现缺失原因与影响，不平铺顶部告警条；异常状态为警告图标）、默认模型设置卡片（记忆模型、向量模型、重排模型、决策模型四个下拉字段，标签在上并在标签旁提供提示图标，字段说明、候选限制与维度缺失影响经悬浮或聚焦显示，不在字段下平铺说明；可清空为未配置；候选来自管理端模型列表 `GET /api/v1/admin/models`，读写 `GET/PUT /api/v1/admin/model-defaults`，请求体仅 `memory_model_id`/`embedding_model_id`/`rerank_model_id`/`decision_model_id`（字符串或 `null`），响应 `{version, memory_model_id, embedding_model_id, rerank_model_id, decision_model_id, updated_at}`（另含只读状态投影））；底部操作条由分节外壳页脚承载（贴视口底边、无间距、不与内容重叠；有改动才可保存、重置恢复已保存值）；来源固定标为平台模型（与客户端本地档区分）；切换向量模型提示既有知识库保持旧模型、记忆侧需重建索引 | 候选筛选按 `model_purpose` 与 `billing_profile`：记忆模型候选＝`model_purpose=chat` 且 `billing_profile=chat_token`；向量模型候选＝`model_purpose=embedding` 且维度规格有效（`dimension_options` 非空、`effective_dimension` 非空）；重排模型候选＝`model_purpose=rerank` 且 `billing_profile=rerank_input`；决策模型候选＝`model_purpose=decision` 且 `billing_profile=decision_input`；`unknown` 模型不进入任何候选，`rerank`/`decision` 候选不显示向量维度；未补齐维度规格的向量模型不进入候选并在字段下说明须先在模型配置补齐维度；`capabilities` 不参与默认模型候选筛选；候选/就绪状态与保存校验按 `default_state`（默认用途就绪状态：启用渠道、生效平台价与供应商原价完整、向量模型维度已补齐），不要求模型已上架；显式下架（`disabled`）不可选；每个选项展示模型名称与模型 ID（向量模型另展示向量维度），未就绪模型标注状态（已下架/缺渠道/缺价格/价格版本待重发/价格维度未补齐/系数未填/向量维度未补齐/待配置）；空态：无候选时下拉空态与字段提示图标说明原因与前置动作，未配置默认项不显示假模型名，只显式展示缺失状态与影响（经图标详情）；错误态：读取失败显式报错并禁用保存，保存失败就地展示服务端真实原因与错误码语义（`MODEL_NOT_READY`＝所选模型不在目录或未就绪（含向量模型维度未补齐），`GATEWAY_PARAM_REJECTED`＝请求被拒，`MODEL_DEFAULTS_VERSION_CONFLICT`＝默认模型配置版本冲突：映射文案「默认模型配置已被他人更新，请刷新后重试」并给刷新引导——重新读取 `GET /api/v1/admin/model-defaults` 回显最新版本，保留本次未保存选择供确认后重试、不静默覆盖）及 trace_id，不静默成功；保存即版本递增、立即生效，成功后回显新版本与更新时间；加载、空态、错误、保存中、未改动禁用与 hover/focus 态齐全；问题状态在对应卡片与字段标签旁显示警告图标（悬浮/聚焦展示详情，含就绪状态、后端 `default_reason` 原因与影响），卡片与字段提示图标键盘可达、状态图标以 aria-label 标明状态 |
| `/ops/migration/experts` ExpertImportPage | PLT-13 | **已退役**（2026-12 基础设置轮，US-PLT-13/14） | 页面、菜单、路由与服务端旧定义导入端点全部下线；正常专家创建与组织迁入不变 | — |
| `/ops/orgs/migration` OrgMigrationPage | PLT-12 | 管理列表 | Input 组织 ID 查询 + MetricCard×4 + 名单 DataTable（邮箱/状态 StatusTag/已加入/重发计数≥3 危险 Tag）；重发/完成 ConfirmChange | 状态走 StatusTag |
| `/ops/reconcile` ReconcilePage | PLT-16 | 只读看板 | Tabs 4：每日恒等（HealthTag + violations 结构化列表）/每小时 frozen DataTable + SubjectActions/未配对分页 DataTable/轮次下钻 JsonDetail；SubjectActions 恢复消费 ConfirmChange + 正向调整 Modal | 裸 pre/ul→结构化；硬编码色清零 |
| `/login` 企业入口登录 | PLT-11 | 配置（公开） | 全屏居中品牌 Card（深海蓝标识 + 字标「UWork 企业管理」+ 副题）+ Form（邮箱/密码）+ error Alert + loading Button；登录调公共端点 `POST /api/v1/auth/login/email`，成功落 `/ent`（无组织归属→开通向导）；**按公开 auth-config 渲染登录方式**；前端路由守卫 | 补品牌视觉；按配置渲染（现 380 白卡无品牌）；2026-11-23 双入口：原统一登录页收敛为企业入口 |
| `/ops/login` 运营入口登录 | PLT-01 | 配置（公开可达；建议仅内网，部署项） | 与企业入口同构的全屏居中品牌 Card（字标「UWork 平台运营」+ 副题）+ Form（邮箱/密码）+ error Alert + loading Button；登录调独立运营登录端点 `POST /api/v1/admin/auth/login`（**仅邮箱密码**，不按 auth-config 渲染其他登录方式），成功落 `/ops/overview`；非 operator 的 403 `ADMIN_FORBIDDEN` 以 Alert 呈现「仅平台运营可登录」；两入口无互链 | 2026-11-23 双入口新增 |
| `/ops/accounts` 运营账号管理 | PLT-18 | 管理列表 | PageHeader + 邮箱前缀检索 + DataTable（邮箱/姓名/状态 StatusTag/platform_role/创建时间）+ 行操作授权/回收/停用/恢复；变更一律 ConfirmChange（impact + 前后值）；负例错误码（`OPERATOR_SELF_REVOCATION_FORBIDDEN`/`LAST_OPERATOR_PROTECTED`）经 RFC 9457 `detail`＋`code` 透传展示；数据源 `GET /api/v1/admin/accounts` | 2026-11-23 由占位转实现（T6） |
| `/ent` 企业域 | US-ENT | 工作台 | 企业管理域入口，按 §5.2 企业 IA（`/ent`、`/ent/members`、`/ent/quota`、`/ent/policy`、`/ent/spaces`、`/ent/plan`）；沿用本文外壳、组件与工作台规范 | 已实现路由，视觉持续收敛 |

### 7.3 模型商业化三页规格（2026-11-25 重构）

#### 7.3.1 模型渠道 `/ops/model/channels`

- **卡片**：40–44px 供应商 Logo + 渠道名 + 启停状态；正文显示供应商、密钥已配置、模型数量、最近探活结果；零模型显示「待完善」。Logo 使用本地官方资产，OpenAI 为 512×512 PNG；未知供应商回退 `CloudServerOutlined`，不用文字图标。
- **卡片操作**：「管理」为唯一主按钮；探活与启停为链接按钮；停用保留二次确认。不显示优先级、权重、重试或参数映射。
- **新建抽屉**：`Steps` 依次为「选择供应商 → 配置连接 → 添加渠道模型」，编辑已有渠道时不显示步骤条。供应商卡片显示 Logo、名称与简短能力说明；预设只填名称与密钥，自定义另填供应商标识、地址与协议。
- **连接动作**：「测试连接」为一次性预检，不创建渠道、不保存密钥、不显示原始异常；创建按钮在服务端再次预检。密钥创建必填、不支持删除，编辑留空表示不变更。
- **模型选择**：抽屉内以 Tabs 切换「已添加模型」（默认）与「所有可用模型」；候选支持搜索、全选、批量添加与手动添加，不再区分新增或关联方式——平台模型 ID 按 `{provider}/{upstream_model_id}` 生成（`{provider}` 为渠道供应商标识），创建后只读，候选表与手动添加区不展示平台模型 ID（2026-12-22 验收整改）。「所有可用模型」优先读取服务端内存候选缓存（`GET /api/v1/admin/channels/{id}/models/candidates`，按渠道连接指纹校验，连接变更即失效），无缓存才自动向供应商同步一次，点击「同步模型」才重新请求上游；候选表分页（每页 20）并展示能力标签、上下文窗口与最大输出（来自上游同步快照，「上游未提供」与「上游明确不支持」需可区分）。「已添加模型」表为**本地草稿 + 独立「保存修改」按钮**批量提交（上游模型 ID、能力标签、窗口、向量维度、思考档位改动不再即时保存；保存失败的行回到已保存值，其余行保留草稿；关闭抽屉存在未保存修改时二次确认放弃）；平台统一能力标签多选标注（14 项：文本模型／深度思考／视觉理解／全模态／语音识别／语音合成／实时语音交互／图像生成／视频生成／3D 生成／世界模型／音频理解／向量模型／重排模型）随渠道目录保存，仅用于展示、筛选与识别，不代表新增调用或计费能力，不参与路由、计费与就绪判定。渠道模型区提供「重新同步」入口，仅列出存在差异的模型并逐项列出差异（价格、窗口、能力），无差异模型不生成待确认差异也不展示空行，运营确认后才生效（上游无变化时提示「上游无变化」）；差异弹窗正文限高滚动（不随差异条数无限拉高），提供「全选 / 全选该模型」一次勾选全部或单个模型的差异项，差异值以可读摘要展示（原价摘要、支持档位与默认档）；运营维护过的字段（档位、补齐的价格等）不被覆盖。移除模型须二次确认（提示上架状态、默认档与价格配置将一并删除，历史账单不受影响）。候选表与已添加模型表均只在表格数据行内滚动（抽屉体不滚动，表体纵向自适应剩余高度、无横向滚动）：已添加模型表不展示平台模型 ID 列，行数据单行不换行；默认以只读文本展示（上游模型 ID、能力标签、上下文窗口/最大输出、向量维度（仅向量模型；未补齐显示「未补齐」并告警）、思考档位，长值省略并用 Tooltip 展示全文与来源），行操作默认仅「移除」两字按钮——单击任一可编辑单元格进入该行行内编辑态（同一时刻仅一行，操作列额外出现「完成」；上游模型 ID 输入、能力多选、窗口/向量维度（仅向量模型）/档位覆盖控件与「跟随预置」，改动先入本地草稿并由「保存修改」统一提交），「移除」触发二次确认（提示上架状态、默认档与价格配置将一并删除，历史账单不受影响）；展示态思考档位以中文显示（低、中、高、极高、最大；`null` 与空数组分别显示「上游未提供」「明确无档位」），Tooltip 中来源、默认档与推断提示同样使用中文档名。候选表列宽合计＝抽屉内容区宽（1120 档 → 内容区 1072），列表自带滚动区并占满抽屉剩余高度，不带动抽屉其余内容。
- **编辑复用**：直接进入渠道模型区，顶部为连接摘要卡片——供应商、生效 API 地址、密钥状态、渠道状态两列排布，探活与启停置于卡片内，右上角编辑图标以弹窗编辑连接（名称与密钥，自定义渠道含地址与协议）。响应必须提供非敏感的 `base_url/custom_base_url/custom_protocol/model_catalog`。
- **响应式**：桌面三列、平板两列、窄屏单列；抽屉窄屏全宽（表格在其自身区域内横向滚动，抽屉体不横向滚动）。

#### 7.3.2 模型配置 `/ops/models`

- **列表状态**：已下架、待配置、缺渠道、缺价格、价格版本待重发、价格维度未补齐、系数未填、向量维度未补齐、可用；状态同时使用文字、图标与颜色，不能只靠颜色；告警态（价格版本待重发、价格维度未补齐、系数未填、向量维度未补齐）模型不可用，其中向量维度未补齐仅适用于 `model_purpose=embedding` 且有效维度缺失的模型；状态标签悬浮或聚焦展示后端 `state_reason`；价格版本待重发（历史价格版本计价形态与当前描述不一致）引导按当前描述重新发布平台价。列表不展示默认窗口或模型能力字段。「上架」列提供行内开关（`Switch`，关闭下架需二次确认并说明影响，开启直接生效）；非 `chat` 模型不参与上架（`model_purpose=embedding/rerank/decision`），该列展示 `—` 不渲染开关，状态按渠道/价格/维度规格推导（不因缺上架覆盖层显示待配置）；`unknown` fail-closed 不可用且不提供上架；价格摘要按 `billing_profile` 展示（`embedding_input`/`rerank_input`/`decision_input` 仅显示实时输入价与「Batch 未接入」只读提示）。「默认思考」列以中文档名展示（低/中/高/极高/最大，无档位显示 `—`）。
- **单抽屉分区**（栅格见 §4.1）：
  1. 基础配置：以单行状态元信息展示当前状态、供应商与模型标识（长 ID 省略，Tooltip 全文）；提供「模型用途」运营覆盖字段（`Select`：对话/向量/重排/决策，留空清除覆盖并跟随供应商登记；未登记模型须先选择用途保存后才能配置价格与上架，回显 `operator_overrides` 是否已设置覆盖）；显示名称与默认思考档同一行两列。默认档取模型支持档位（平台统一五档 低/中/高/极高/最大，即 `low/medium/high/xhigh/max`；由上游档位适配或供应商官方文档预置，运营可改，前端一律中文显示），无深度思考能力的模型不设档位；不提供默认窗口控件或“恢复系统默认”。上架状态不在抽屉内，统一在模型列表行内维护（2026-12-22 四轮验收）。`model_purpose=embedding` 模型展示「向量维度」选择字段（`Select`，options 来自 descriptor `dimension_options`，默认显示 `dimension_default`，当前值 `effective_dimension`；运营只能从允许值中选择，无 options 时显示「未登记维度规格」并禁止自由输入，同时提供「维度允许值」（逗号分隔正整数）与「默认维度」字段由运营补齐（已有运营规格覆盖时同样可改，留空清除覆盖并回落登记）；未知模型未补齐维度规格时字段与列表状态显示「向量维度未补齐」告警，不可用于向量用途）；`rerank`/`decision` 模型不显示向量维度；`chat` 模型不显示维度。维度字段旁标明来源（登记/运营）。补齐保存沿用渠道模型编辑契约（`PATCH /api/v1/admin/channels/{id}/models` 受理 `model_purpose`、`billing_profile`、`embedding_dimension_options`、`embedding_dimension_default`、`embedding_dimensions`，覆盖写入快照 `operator_overrides`，`embedding_dimensions` 必须属于允许值，§6.9）。
  2. 供应商原价：原价录入在首步——按真实币种与单位录入输入（缓存未命中）、缓存命中、缓存写入、输出四维绝对单价（可来自上游同步；**不设「状态」字段**，每维仅一个原价输入框：留空＝未提供待补齐且告警、填 0＝不收费、正数＝有价；三态由输入推导）；**币种与原价单位随上游同步，只读展示在分区标题右侧，不提供可编辑输入框也不单独占行**（未同步时提示先重新同步上游价目）；四维在桌面四列一行排布，思考模式输出价独立一行。
  3. 平台价格设置：区块标题统一为「平台价格设置」，避免与「模型系数」混淆；模型系数（必填，无缺省值、无全局默认系数）、兑换比例（**平台级只读**：展示系统设置「计费设置」的当前比例，不提供逐模型输入；比例变更会批量重估全部模型，通常与该只读值一致——仅当该模型存在更晚待生效版本而被跳过重估时，展示冻结比例并提示「重新发布后按新比例生效」）、最低计费、生效方式四列栅格；供应商原价与平台价表单按 `billing_profile` 分型：`chat_token` 保持现有四维/思考/阶梯/忙闲表单与五格预览；`embedding_input`/`rerank_input`/`decision_input` 只显示实时输入原价（`embedding_token`/决策输入 type 映射）与输入平台价，缓存读/缓存写/输出显示「不适用」（提交 `not_applicable`，不得提交 `declared_free`），思考/阶梯/忙闲隐藏；Batch 价格（`embedding_token_batch`）显示「Batch 未接入」只读说明，不可编辑、不进入当前平台价；未知价格 type 显式报错并列出未知项。平台价预览为五格等宽栅格（输入/缓存命中/缓存写入/输出/思考模式输出，非适用维度显示「不适用」而非 0），数值为积分/百万 token，与供应商原价「每百万 tokens」可直接对照；右上角标注「平台价预览（积分/百万 token）」与当前生效版本/未发布；保留系数未填、价格版本待重发（点「保存」即按当前描述重新发布平台价且无需改系数）、价格维度未补齐告警与待生效提示；原价计价形态与当前描述不一致时提示重新发布供应商原价；删除「参考结构单价（服务端计算）」；分区之间以细分隔线与紧凑间距衔接。
  4. 高级价格选项：独立折叠、默认收起；已有阶梯/忙闲时段规则常显，新增表单默认收起并按需展开；支持阶梯价（按单次请求输入长度分档）、忙闲时段价（按北京时间 UTC+8 匹配时段/星期；法定节假日按空闲未实现，另立事项）与思考模式输出价；供应商原价按真实币种与单位维护。上层「思考档位」预置按上游接口字段或官方文档按模型族匹配（2026-12-22 百炼文档口径：qwen4-max `low/high/xhigh` 默认 `high`；kimi-k3.1-pro（百炼部署）`low/medium/high/max` 默认 `max`；MiniMax-M4/M3.1-Flash 五档默认 `max`；deepseek-v4.1-flash `low/high/max` 默认 `high`）；支持档位为 `null`（上游未提供/未知）与空数组（明确无档位）在文案上区分。
- **禁止编辑**：`level_map`、思考风险、展示分组、排序、渠道技术字段；普通默认值直接保存，下架、供应商原价与模型系数（平台价）变更显示影响确认。
- **默认体验保存契约**：`PUT /api/v1/admin/models/defaults?model_id=<编码后的平台模型 ID>` 提交 `is_available/default_level`，显示名变更时附 `display_name`；平台模型 ID 不出现在路径或请求体中，缺失或空白 `model_id` 返回 400 标准错误体；空字符串清空覆盖并恢复自动命名；`default_window_ratio` 为已删除字段，携带即 400。

#### 7.3.3 套餐管理 `/ops/plan`

- **卡片与筛选**：个人/组织/体验三个筛选；卡片显示名称、受众、在售状态、价格/周期、包含积分/赠送/有效期，仅组织显示固定席位。
- **编辑抽屉**：通用字段为名称、受众、价格、周期、包含积分、赠送、有效期、在售开关；组织增加固定席位，个人/体验隐藏席位；体验隐藏价格、周期、赠送与席位，只保留积分、有效期、在售开关与「新注册自动发放一次」说明。包含积分默认按「价格 × 当前兑换比例」（系统设置「计费设置」）派生：非体验套餐新建填写价格即带出折算值，派生态随价格联动；运营可手工覆盖以表达优惠（记为 `manual`，覆盖后不随价格或比例自动改写，行内提示「按当前比例折算 X」与差异，重填折算值即回到派生态）；比例未设置时禁用非体验套餐创建/编辑并引导先到「计费设置」维护；体验套餐无价格，积分手工输入。赠送积分是独立让利字段（手工配置）。
- **当前配置**：新建默认下架；保存携带 `expected_config_version`，409 `PLAN_CONFIG_CHANGED` 时刷新并重新确认。确认文案说明只影响新订单与后续续费。
- **体验摘要**：体验筛选上方显示发放中批次、累计发放积分、获发账号数；数据来自套餐快照批次。
- **删除概念**：不显示版本号、`limit_key`、限额键值行、草稿、发布、退役、版本 diff 或任意 `seats` 输入。

#### 7.3.4 企业组织套餐 `/ent/plan` 与开通向导

- 组织套餐卡只展示当前在售 organization 套餐及固定席位；不同席位通过不同套餐选择。
- 开通向导提交 `plan_id/config_version/organization_name/可选 credit_code`，不提交 `seats`；配置冲突时刷新套餐。
- 当前订阅卡显示 `plan_snapshot_id`、快照席位/积分/周期/自动续费/到期时间；续费与升级使用当前在售套餐，权益历史不读取当前套餐。

### 7.4 能力市场交互规格（2026-11-30；2026-12-02 AgentCore 移植整改）

**六屏 Flow**：市场列表 → 新建方式 → 第三方目录 → 导入配置 → 能力详情 → 版本上传。

- **图标**：每张插件/技能/连接器卡都有 40px 图标。解析顺序为 能力级 `icon_key` → 最新版本 `capability_json.icon_key` → 已知发布者品牌图标 → 类型默认图标（2026-12-02 D1/D5）。`icon_key` 只命中本地动态注册表（`business_capability_icon`），禁远程 URL、禁文字图标；资产经图标资产读取面（`GET /api/v1/capability-icons/{key}`）三端同源消费；图片失败自动回退类型默认。**四类默认图标（2026-12-04 D3）**＝用户提供的内置静态 SVG（插件/技能/MCP 连接器/OpenAPI 连接器），与原图形完全一致；判定口径：`source_type=openapi` → OpenAPI 图标，其余连接器 → MCP 图标；连接器 Tab 固定 MCP 图标（不新增第四 Tab）。全管理端不再保留能力类型的 AntD 图标兜底。**暗色前景适配（2026-12-04 F1/O-2）**：浅色主题保持原 SVG 颜色（黑 / `#595959`）与品牌前景；暗色主题图形路径不变、`fill` 改为 `currentColor`，默认图标砖容器前景取 `colorText`（#E6E9EF，与 Tab/客户端 #EDEDED 同档的浅色前景；不使用 `colorPrimary`），Tab 仍用文字前景，保证暗色下可见且与客户端观感一致。**资产图标直渲（2026-12-04 F2）**：解析到资产/品牌图标时 `<img>` 直接占满图标位，无背景、无内边距、不强制圆角或裁切（图片自身形状保留）；仅回退四类默认 SVG 时保留主题软底图标砖。图标选择器预览同口径（有图直渲，空态仍是虚线＋框）。
- **图标控件（2026-12-04 R1–R7）**：注册/导入/编辑表单内嵌于基本信息区；空态为 40×40 虚线「＋」框并提示「支持 PNG/JPG/SVG，最大 512KB」；有图时 40×40 预览＋右上角红色圆形删除角标（真实按钮，`aria-label="删除图标"`，视觉 16×16、命中区 ≥24×24），点击预览可替换。预览一律本地对象 URL 或资产读取面 URL 经 `<img>` 渲染，绝不内联 SVG/HTML。选择文件只做本地校验与预览，**表单保存时才上传注册**（取消零孤儿资产）；保存时先注册图标再随创建/导入/confirm/编辑信息请求提交 `icon_key`。非法类型/超限在控件附近可读报错并保留原图；服务端隐藏约束（栅格单边 ≤1024px、SVG 白名单）拒绝时展示可读原因。表单内不显示类型默认图标（空态就是＋框），卡片/列表才回退四类默认。
- **空态（D2）**：保留新建虚线卡常驻；空目录空态收为栅格内一行弱提示（去除整行虚线空态区，避免与新建卡双虚线叠加）；筛选无结果另给「清除筛选」恢复动作；加载/失败/空三态分离不变。
- **卡片**：固定四段——head（36px 图标砖＋名称＋标签行：类型/来源/状态/vX/需授权）、desc（两行摘要）、foot（`制品 {sha256前8}…` Tooltip＋发布者）。需授权标签仅连接器、读 `requires_credential`。整卡为唯一交互目标（`role=button`，Enter/Space 可达）打开详情 Drawer；卡片不渲染编辑/发布/上传/下架/删除/更多操作按钮，操作统一收口在抽屉底部操作条。
- **筛选与排序**：搜索 Input＋来源 Segmented（all/manual/skillhub/modelscope/mcp/openapi）＋状态 Segmented（retired 文案「已下架」）；排序仅技能 Tab（latest/name）。全部进 URL 命名空间键（`pl_/sk_/cn_`，replace）。左侧「能力类别」侧栏读 published 字典，命中 <2 类整栏隐藏、单选再点取消、不渲染「未分类」入口。
- **新建方式**：`Modal + 2x2 Card grid`。插件＝上传 zip/目录（两阶段）；技能＝从空白创建（表单含图标＋展示名称，保存后进在线编辑器）/导入已有 Skill（zip 或单 SKILL.md，含图标入口）/SkillHub 同步/魔搭同步；连接器＝OpenAPI 导入（禁用）/注册 MCP/魔搭导入/SkillHub 导入（禁用，静态 reason）。disabled 卡渲染「暂不可用」Tag 并拦截点击。空白技能创建与 MCP 注册的图标均随表单一次保存（不再创建后二次 PUT）。
- **插件两阶段上传**：select（Upload.Dragger zip 或 webkitdirectory 目录，前端 JSZip 打包、剔除 `.DS_Store/__MACOSX/Thumbs.db`、≤200MB）→upload 回 staging 解析预览**不落库**→confirm 补录 publisher（必填）/图标/分类/名称/摘要→存草稿。同版本拒覆盖（版本不可变）。上传新版复用同弹窗：沿用态回填既有图标，删除角标可清除，未改动则保持原图标。
- **技能在线编辑器**：Monaco＋左文件树；SKILL.md 全文含 frontmatter 即事实源；保存写草稿文件；「更新技能」弹窗改能力级展示字段＋分类；published 进入须先 revert；发布＝版本号＋changelog→扫描→签名→发布→清草稿。导入单 SKILL.md 客户端解析 frontmatter 预填。**文件管理（D7）**：文件树支持新建文件/文件夹、上传单个文件（multipart）、上传文件夹（前端逐文件）、删除文件；二进制经 multipart 单文件端点字节无损。**动作条单落点（D6）**：保存/发布仅保留底部固定栏；顶栏移除保存/发布，仅留编辑/预览分段＋单一编辑信息入口；标题改名并入编辑信息弹窗（去除标题旁独立铅笔）。
- **分类录入**：全部表单手选单选（CategorySelect 只读 published 字典＋appliesTo 过滤，禁硬编码兜底）；上传不自动解析分类。平台专属字典维护页（新建/编辑 code 禁改/逻辑下架/restore/referenceCount）。
- **编辑信息**：三类共用 EditInfoModal，运营面仅改能力级 display_name/summary（写 `summary_override`）/category_code/icon_key（D5；icon_key 须命中注册表）；身份锚点与派生 `name/summary` 禁改（2026-12-28）。版式（2026-12-04 R5）：图标左上，只读身份「名称」（2026-12-28 起显示能力声明名 `name`，如 `skill-creator`，随机能力 ID 不进弹窗）与「展示名称」（运营可改，必填）同排；字段标签「描述」对应有效 `summary`（预填 `COALESCE(summary_override, summary)`，运营可编辑写覆盖；存在覆盖时提供「恢复自动描述」按钮清除覆盖）＋能力类别；图标与字段随同一次保存提交。详情抽屉（2026-12-28）展示「名称 / 展示名称 / 能力 ID」三行＋描述。编辑信息统一由抽屉与技能编辑器进入 EditInfoModal（唯一元信息入口，`name` 只读）；空白创建技能/注册 MCP/插件确认/技能导入仍随创建表单提供图标入口；连接器编辑弹窗只改连接声明、版本上传向导只上传 zip 制品（2026-12-28 交互收敛）；注册 MCP 增「名称」（可选，缺省回退展示名称）与「展示名称」（可选）；插件确认预览显示声明名。
- **删除（D3）**：入口＝详情抽屉操作条（卡片无操作按钮）；纯草稿或已下架可物理删、含 published 版本禁用并说明须先下架；危险操作经 ConfirmChange 展示影响面（版本数/草稿/已安装提示）；删除不触碰客户端已安装实体。
- **从上游刷新（2026-12-04）**：详情抽屉操作条提供「从上游刷新」——仅第三方来源显示（技能来源 SkillHub/魔搭；连接器来源魔搭且身份为 `mcp/{publisher}`）；已下架禁用。技能重同步：上游新版本→新增草稿版本并弹发布确认（ConfirmChange），无新版本→刷新元信息（图标等）；魔搭 MCP 仅刷新元信息。结果沿用「已更新/已刷新/无变化」口径，每次点击新建 `Idempotency-Key`；手动/MCP 注册/OpenAPI 无上游，不显示。
- **第三方目录**：`Modal width=880`，搜索、来源切换、多选、分页与已选摘要；条目详情在 Modal 内用 `Collapse` 或 `Card` 行内展开，不叠 Drawer。缺连接配置、形态不受支持的条目禁选并说明原因；单批 ≤20。已导入条目可再次选择执行更新/刷新（2026-12-04 D2）：技能有上游新版本→新增草稿版本，无新版本→刷新元数据（图标等）；MCP 执行元数据刷新。结果逐项显示「已导入/已更新/已刷新/无变化」（`result` 字段）；只有产生新版本的结果进入「发布所选」。同步弹窗 browse→settings（批次分类）→done 逐项结果。
- **导入配置**：只收集目标名称、非敏感连接元数据、权限与环境变量键名。**认证声明（D9）**：MCP 注册/编辑连接提供 `auth_type`＝none/bearer/custom-header（oauth2 置灰预留，说明客户端授权流程另期）；每凭证键携元数据（header/env 名、description、isRequired、isSecret）；bearer 默认 Authorization 头＋Bearer 前缀，custom-header 自定头名＋可选前缀。环境变量值不在管理端收集；服务端按 `uwork:connector:{capability_id}:{credential_key}` 生成 `env_key_refs/headers_key_refs`（**name→key_ref 映射**，§3.10），实际密钥由客户端钥匙串授权。魔搭 MCP 导入的 EnvSchema 键渲染为待授权键名 chips（只读）。钥匙串桥、授权界面与 `secret_fetch` 注入链路未完成前，连接器第三方入口保持 blocker。第三方 Markdown/Readme 渲染前必须净化。
- **结果**：默认导入为草稿，逐项显示成功/失败/警告；单项失败不中断整批，已成功项不被回滚；结果页提供「发布所选」批量动作（ConfirmChange 二次确认，2026-12-02 裁定）。`Idempotency-Key` 必填；同 key 同请求哈希返回首次结果，不同哈希或处理中重放显示明确错误。
- **详情**：显示图标、名称、状态、发布者、来源、摘要、能力 ID 与版本历史；来源用独立 Tag，不混入状态。
- **版本上传**：`Modal width=720 + Steps + Upload.Dragger`，四步为上传 zip、解析扫描、草稿、发布；zip 根目录须含 `capability.json` 与类型入口文件。步骤说明使用 `items[].content`，弹窗关闭使用 `destroyOnHidden`，表单使用 `clearOnDestroy` 或 `preserve={false}`。向导只上传制品版本，不承载图标/展示名/分类等元信息（2026-12-28 交互收敛：元信息统一 EditInfoModal，连接声明统一 ConnectorEditModal）。
- **安全**：所有第三方请求经后端代理；上游地址仅部署配置注入；平台不执行安装命令；请求、`capability.json`、响应、日志与审计不含凭证值。来源字段与幂等记录只存非敏感元数据。
- **响应式**：桌面三列、平板两列、窄屏单列；目录/配置弹窗与详情抽屉窄屏全宽。

## 8. 状态与反馈总则

- **loading**：表格骨架/Spin；按钮 loading；概览指标卡骨架；第三方目录与导入配置保持布局，禁白屏等待。
- **empty**：官方 `Empty`（必要说明 + 动作）；能力市场空列表仍保留新建入口，空目录空态收为栅格内一行弱提示（D2，不叠整行虚线区），筛选无结果时额外提供「清除筛选」。
- **error**：页面级 ErrorBoundary + Result；mutation 失败经 Feedback 展示 RFC9457 `detail`/`code`，**不静默**；第三方批量导入逐项返回成功/失败/警告。
- **success**：Feedback 成功提示说明生效时机；同步/导入默认落草稿，不伪装成已发布。
- **危险变更**：一律 ConfirmChange（impact + diff），okButton danger。
- **响应式**：`≥1280` 桌面、`768–1279` 平板、`<768` 窄屏；侧栏窄屏折叠，概览单列，渠道/能力卡 3→2→1 列，浮层不超过视口 90%，窄屏全宽。

## 9. 无障碍与键盘

- 全部交互键盘可达；focus 可见（`focusOutline`）；菜单/表格/弹窗/抽屉焦点管理走 AntD 既有能力。
- 对比度 ≥4.5（§3.7 浅色已量测；深色普通链接使用暗色板 Text[8]，Menu/Tabs/Segmented 选中态使用更亮档，落地逐页渲染验证）。
- 状态不单靠颜色（图标形状 + 颜色，§6.1）；能力图标有 alt，加载失败回退默认图标。
- 动效尊重 `prefers-reduced-motion`（`motion:false`）。
- 语义化标题层级（PageHeader h1/节 h2）；表格表头语义；能力卡整卡作为单一可交互目标（`role=button`，Enter/Space 可达）且内部不嵌套其他可交互元素，操作按钮集中在抽屉/弹窗内分别可达。

## 10. 落地约束

- **零内联硬编码样式**：业务页不写色值与魔法数，改 token 驱动 AntD props / `theme.useToken()` / `Flex`/`Space`。
- **零自定义 CSS 文件**：不新增 css/less/scss（§13.5）；必要 CSS 变量经 `theme.cssVar` 桥接；`market.css` 只承载 `--mk-*` 语义别名映射与 `.mk-*` recipe（§3.9），不得再写色值字面量或暗色手工反色。
- **token 单源**：所有颜色/间距/圆角/字体/动效读 token（主题 token / `theme.useToken()` / AntD cssVar 或 `--mk-*` 别名），禁硬编码 `#fff`/`#fafafa`/魔法数；市场面零改动仍只消费 `--mk-*`/`.mk-*`。
- **三态主题持久化**：浅/深/跟随存 localStorage，刷新保持。
- **去 AI 味**：禁紫靛渐变、玻璃拟态、装饰 Hero、无数据源趋势图、文字图标占位与无意义大数字。
- **去设计痕迹**：页面不展示 REQ/US/ADR/Task 等编号，不把内部字段名当主文案，不展示“只读源指标、不含正文”等设计约束。
- **第三方边界**：前端不直连外部源、不执行安装命令；连接器密钥只生成 `key_ref`，实际值走客户端钥匙串。
- **术语**：遵守 glossary 标准词（平台价／供应商原价／模型系数／组织／专家／积分），A.5 禁用词零命中；设计词汇沿 §13.5 用 token／主题，不引入未登记复合词。
- **依赖方向**：domains→共享层单向；GUARDRAIL-14 脚本现未含 console 域分层规则，实施时扩脚本或靠域目录约定 + 审查兜底。
- **禁静态反馈**：无静态 `message.*`/`Modal.confirm`/`notification.*` 残留，一律 `App.useApp()` hook 版，确保吃主题。

## 11. 验收判据（当前设计基线）

| 编号 | 判据 | 验证方式 |
|---|---|---|
| UI-1 | GUARDRAIL-20：token 单源 + 浅/深各页关键配对渲染对比度 ≥4.5（浅 Menu=Active；深普通链接=暗色板 Text[8]、Menu/Tabs/Segmented 选中=更亮档；终态文字=Tertiary；暗描述提亮）；对比度断言用 `theme.getDesignToken` 派生，**不抄色阶常量** | 自动化对比度脚本 + 逐页走查（浅/深各一遍） |
| UI-2 | 零内联硬编码样式；自定义 CSS 仅限全局重置文件，其余样式走 token/组件 | grep 内联 style/硬编码色 + 文件扫描 |
| UI-3 | 浅/深/跟随三态可用且持久化 | 切换 + 刷新走查 |
| UI-4 | 菜单扁平分组 + 入口域门控（双入口：两域令牌分储、持错域令牌被引导至对应登录页、无域切换器；2026-11-23 改判）+ 图标 + 清标签 | 走查 + 两入口分别登录 |
| UI-5 | 概览页指标/健康/待办/快捷入口渲染真实数据（元数据级，无正文），钻取可达 | 真实 dev 走查 |
| UI-6 | 形态/浮层规范：列表 DataTable、长编辑 Drawer、配置页内、高风险确认 Modal；第三方预览在 Modal 内行内展开，不叠 Drawer；行高 40/48、标题省略、空态精简、表单标签在上/错误在下/保存反馈说明生效时机 | 逐页走查 + 键盘焦点检查 |
| UI-7 | 键盘可达 + focus 可见 + reduced-motion | 键盘走查 + 系统减弱设置 |
| UI-8 | 状态色/图标单源（StatusTag），6 处重复映射清零 | grep STATUS_TAG 残留 |
| UI-9 | mutation 失败不静默、展示 RFC9457 detail（detail／code／trace_id）；响应非 ProblemDetail（空体、HTML、默认错误 JSON）时至少展示 HTTP 状态码 | 断网/错误注入走查 |
| UI-10 | `make console-check`（typecheck + vitest）绿；共享组件（StatusTag/DataTable/PageHeader/MetricCard/DetailDrawer/ThemeProvider/OverviewPage/CapabilityIcon/ExternalMarketModal）有组件测试 | 门禁 + 测试 |
| UI-11 | 术语禁用词零命中 | `make guardrails` terms |
| UI-12 | 逐页验收回指 US-PLT 编号 | 走查记录对回 platform.md GWT |
| UI-13 | 无静态 message/Modal.confirm/notification 残留 | grep 扫描 |
| UI-14 | 系统设置为单入口＋左侧分节导航，各分节均为状态摘要/设置卡片/底部固定操作条三段式；邮件预设/完整发件邮箱/分阶段测试可用；平台兑换比例设置与模型抽屉只读展示可用；平台用量画像可查看与保存且保存后平台价版本不变；渠道预设/模型同步/选择性添加/结构化策略可用；无裸 JSON 主编辑面 | 真实接口 + 浏览器走查 |
| UI-15 | 插件/技能/连接器卡片均有图标；解析 能力级 icon_key→版本 icon_key→外部上游 icon_url 直渲→品牌→类型默认（D1/D5；远程直渲层 2026-12-05 裁定），缺失或加载失败回退类型默认图标，无破图、无文字图标；CapabilityIcon 单源（MarketIconTile 收敛，无平行兜底）；资产经读取面三端同源 | 组件测试 + 三类卡片走查 + 平行兜底检索断言 |
| UI-16 | 能力包统一为 `capability.json` + 类型入口文件；后台上传→市场下载→客户端安装真实跑通。技能 SkillHub/魔搭同步、连接器 MCP/魔搭导入按 §7.4 与 software-design §3.17 执行；来源唯一、幂等重放、逐项结果真实，OpenAPI 未适配前无可点击入口 | 包结构测试 + 端到端安装 + 契约/并发/重放走查 |
| UI-17 | 管理端连接器导入不收集、不存储、不回显密钥；只生成 `key_ref`，`capability.json`/响应/日志/审计无凭证值；客户端钥匙串桥、授权界面、轮换/撤销与 `secret_fetch` 注入未完成前入口保持 blocker | 静态扫描 + 请求/响应检查 + 客户端授权/撤销走查 |
| UI-18 | 页面无 REQ/US/ADR/Task 等设计编号，无内部字段名主标签，无“只读源指标、不含正文”等设计约束文案 | 页面文案扫描 + 逐页走查 |
| UI-19 | 第三方目录预览始终为 Modal 内行内面板；任意状态不叠 Drawer。DetailDrawer 在 375px 视口 `size="100%"`，关闭按钮与底部操作可达 | 桌面/375px 键盘与视觉走查 |

## 12. 依赖与缺口登记

| 项 | 性质 | 处置 |
|---|---|---|
| `@ant-design/icons` | 已是直接依赖 | 继续使用官方图标；能力默认图标与供应商 Logo 注册表保持单源 |
| AntD 6 `Alert` 用 `title`（非 `message`） | v6 API 现状 | 现有代码已符合，新组件沿用 |
| 邮件配置摘要 GET | **已覆盖** | 整改计划 T01 登记 / T12 实现（F35）；本文引用，不重复登记 |
| 登录接线/会话/三态走查 | **已覆盖** | T02（会话/刷新/logout）/ T13（三态走页面）/ T14（浏览器复验）；本文只定登录页视觉/前端门控/按配置渲染 |
| 页面功能接线缺陷 | **已覆盖** | T13（F36）/ T12；本文只定视觉/形态 |
| 视觉/IA/概览/形态重设计 | **本文 v5 已定义，实施待批** | 深海蓝主题、三页标杆与能力第三方流程已回写；未获开工授权前不改生产代码 |
| 能力包契约 | **已统一，待实施** | `capability.json` + 类型入口文件；服务端扫描、第三方转换与客户端安装共用同一结构 |
| 能力图标 | **目标契约已登记（V15）** | 能力级 `icon_key` 列＋动态注册表 `business_capability_icon`（V15；V17 起资产 base64 入库）＋类型默认图标；解析 能力级→版本→上游远程直渲→品牌→类型默认，禁文字图标（D1/D5；远程直渲层 2026-12-05 裁定） |
| 第三方来源与幂等 | **目标结构已登记，待迁移** | `business_capability.source_*`、来源/名称唯一键与 `business_capability_import_request`；目标迁移 V12，实施时新增 SQL |
| 技能第三方同步 | **目标契约已登记，未实现** | software-design §3.17；实施前完成后端代理、包转换、扫描、幂等与逐项结果 |
| 连接器第三方导入 | **目标契约已登记，未实现** | software-design §3.17；只生成 `key_ref`，密钥走客户端钥匙串 |
| 客户端钥匙串桥 | **blocker** | 主进程 `secret_fetch`、授权界面、key_ref 轮换/撤销未完成前，不开放连接器第三方可用入口 |
| OpenAPI 连接器 | **阻塞** | 内核当前仅 MCP stdio/http；先补适配与制品契约，管理端不开放假入口 |
| 概览聚合接口 | 不新增 | 概览由现有只读接口组合（§7.1）；性能优化聚合接口另议另登记 |
| 图表库 | 现无（概览/对账/用量可视化） | 引入时按 §3.8 色板；本轮概览先用 MetricCard/结构化列表，图表另议 |
| 企业管理域路由/接口/工作台 | **已实现路由，持续演进** | `/ent`、members、quota、policy、spaces、plan 已注册；接口见 software-design §7.8/§5.3/§5.9/§5.12/§8.8 |

## 13. 与既有文档关系

- **§13.5 是界面规范真源**，本文为 console 落地细化，不推翻；新增 console 特有规则（如 Menu 选中文字 override）属细化，冲突回写 §13.5。
- **接口唯一登记 software-design/**：本文不定义接口；邮件 GET 引 T01/T12，概览组合现有接口不新增。
- **需求判据真源＝三端故事 GWT**：逐页验收回指 US-PLT（platform.md）/US-ENT（enterprise.md）。
- **实施授权**：本文只定义设计基线，不构成生产代码、测试、分支、提交或部署授权；后续实施须单独确认。
- **本目录 README §0 设计正文表**登记本文；术语沿 glossary，无新增业务术语。