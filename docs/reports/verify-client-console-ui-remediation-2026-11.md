# 客户端与运营端 UI 系统整改验证报告（2026-11）

> 状态：自动化门全绿（除注明既有项）；运营端浏览器审计与真实 Electron/BYOK/SMTP/Windows 验收**未执行/阻断**（见 §5）。
> 分支 `feat/client-console-ui-remediation-2026-11`（worktree `uwork-worktrees/client-console-ui-remediation-2026-11`），基线 main `a3e49f1`。**未提交、未推送。**

## 1. 任务与门禁执行记录

| Task | 内容 | 结果 |
|---|---|---|
| T0 | 设计回写（§2.7.1 V8 登记、§6.9 两字段契约、§9.4 公式、三端故事、glossary 两术语、导航登记） | ✅ `make terms/doc-links/guardrails` EXIT 0 |
| T1 | FormGrid/MetricGrid 薄装配 | ✅ LayoutGrids 2/2＋typecheck |
| T2 | 云端 tokens＋V8 迁移（ModelWindowPolicy、视图、OverlayAdminService、AdminModelController 拒绝旧字段） | ✅ 单测 2+7+1；ModelAdminIT 4/4（测试库 Flyway 至 V8） |
| T3 | 内核 model_window＋合并视图＋custom_models tokens | ✅ 42/42＋ruff＋mypy |
| T4 | 客户端 api/ModelManagementModal/PreferenceCells tokens | ✅ 50/50＋typecheck |
| T5 | 运营端模型抽屉去比例控件＋FormGrid | ✅ 62/62＋typecheck |
| T6 | PlanDrawer/ChannelConnectionForm/CapabilitiesPage/DefinitionEditor 两列化 | ✅ 63/63 |
| T7 | 组织迁入显式查询状态机＋Policy/Workspace 栅格 | ✅ 14/14 |
| T8 | 概览 MetricGrid＋数据截至时间 | ✅ 17/17 |
| T9 | DataTable scroll/SaveBarSpacer/邮件摘要两行 | ✅ 68/68 |
| T10 | placeholder AA/深色 Menu/登录画布/键盘可达 | ✅ 26/26 |
| T11 | HelpDrawer/术语（思考风险等）/空态语境/行操作 32px | ✅ 46/46 |
| T11A | styleGuard（29 处几何入 CONTROLS）/SectionTitle 抽取/Alert title/Space orientation/Tag 语义化/DataTable 收敛 | ✅ 全量 232/232 |
| T12 | 分组标题单行＋热区 24 | ✅ 21/21 |
| T12A | 画廊/WorkspaceMeta/ModelPicker 键盘＋settings.css px 棘轮（25→16）＋删两 CSS | ✅ 42/42 |
| T13 | 模型页搜索筛选分页＋弹窗限高 sticky＋壳层首帧缓存＋QueryState aria-busy | ✅ 50/50 |
| T14 | QueryState 空态扩展/错误产品文案/知识库排障/组织空态步骤/注册聚焦 | ✅ 35/36→全绿（详见 §2） |
| T15 | Credits→积分/关于页标题唯一/SettingsNav title | ✅ 30/30 |
| T16 | show:false＋ready-to-show＋冷启动门 3000ms | ✅ 2/2；实测 510/320/292ms，gate passed |
| T17 | dom-audit 路由升级＋console-dom-audit 新增＋Makefile 门 | ✅ node --test 3/3；client-ui-audit 32 路由通过 |
| T18 | 全量回归（本文档） | ✅/阻断 见下 |

## 2. 全量门结果（T18 Step 1）

| 门 | 命令 | 结果 |
|---|---|---|
| guardrails | `make guardrails` | ✅ EXIT 0（退役 pattern 收窄归因见 §3） |
| kernel-test | `UWORK_DATA_ROOT=<tmp> make kernel-test` | ⚠️ 336 通过＋3 失败＝**既有失败**（见 §3 归因） |
| kernel-lint | `make kernel-lint` | ✅ ruff＋mypy 全过 |
| client-check | `make client-check` | ✅ typecheck 0 错＋vitest 502/502 |
| console-check | `make console-check` | ✅ vitest 232/232 |
| cloud-test | `make cloud-test` | ✅ 30 类 159 用例 0 失败（schema V8） |
| client-ui-audit | `make client-ui-audit` | ✅ 32 路由×亮暗通过（JSON 见 assets/client-ui-systematic-remediation-2026-11/） |
| 两端构建 | `pnpm build` ×2 | ✅ 均成功 |
| git diff --check | — | ✅ 干净 |

## 3. 归因与门禁修订（本次改动 vs 既有）

- **kernel-test 3 失败＝既有**：`test_e2e_l5_client` 2 例＋并发噪音 1 例。对照验证：stash 本次内核改动后基线同样失败（依赖真实链路环境）。未修（非本次责任范围）。
- **退役门误伤修订**：`client-retirement-check` 旧 pattern 将 `uw-sidebar-collapsed` 一律视为退役项；T13 计划明确要求同名 localStorage 首帧缓存键。pattern 收窄为 `width:\s*64px`（退役语义＝64px 双分支形态）并在脚本注释登记。
- **文案棘轮**：Knowledge 排障说明一行含「网关」（禁用词），改「服务端调用通道」。
- **T17 审计暴露的真实回归（修到机制层）**：①Chat 页模型行倍率悬浮在 BYOK 改版中丢失（违反 client-ui.md §5/US-CLI-29），挂回并补 testId 透传；②会话行 8px 内边距真源＝SessionTree 自带 `styles.item` 内联注入，改为 12px；③暗色 tertiary/quaternary 灰阶 4.08/4.33 不达 AA，tokens.css＋solids.ts 同源对齐（tertiary #4f5850/#a2aba4、quaternary #9aa39d）；④space 计数徽标 quaternary→secondary；⑤settings.css raw px 25→16（≤23 棘轮达标）。

## 4. 默认窗口专项（T18 Step 2）

- 云端：`ModelWindowPolicyTest,ModelAdapterServiceTest,AdminModelControllerTest,ModelAdminIT,PricingPublicIT` → **26 用例全过**（1M→200000、128K→115200、未知→null、旧字段 400）。
- 内核：`test_capability_registry/test_model_preference/test_commercial_domain_reset` 42/42。
- 客户端/运营端：ModelManagementModal＋ModelPages tokens 用例全过。
- 生产源码 `default_window_ratio` 残留 grep：仅「删除/拒绝说明」语境（历史迁移与拒绝旧字段测试按约豁免）。

## 5. 阻断与未验证项（不冒充通过）

| 项 | 状态 | 需要的条件 |
|---|---|---|
| 运营端浏览器审计（console-ui-audit 实跑） | **阻断** | `CONSOLE_OPS_TOKEN`（真实本地运营令牌）＋运行中的 `uwork-console pnpm dev`（5180）＋可达的后端 API。脚本与门已就位：无令牌时退出 2 行为已验证 |
| 真实 Electron 登录/会话/滑杆/BYOK 真钥 | **未验证** | 用户提供 OpenAI/Anthropic 真实密钥并人工走查 |
| 生产包冷启动 | 部分验证 | dev 构建 `--cold-start-bench` 3 次均 ≤3000ms（510/320/292）；`pnpm build` 产物未单独实测 |
| Windows 真机 | **未验证** | Windows 环境 |
| 真实 SMTP 连接测试 | **未验证** | 邮件服务真实凭证 |
| 智能体上传预览/真实长列表走查 | **未验证** | 需真实数据与人工走查 |

## 6. 验收矩阵逐项（C/O/L/W/G/A）

- C1（侧栏标题竖排/热区）→ T12 修复，styleGuard 契约＋审计通过（浏览器实测 32 路由含 "/"）。
- C2（骨架位移/aria-busy）→ T13 壳层首帧缓存＋data-ready 门控＋QueryState aria-busy，组件测试过；真实 Electron 走查未验证。
- C3/C4（模型页搜索/分页/弹窗限高/保存条可达）→ T13 修复，组件测试＋client-ui-audit /settings/models 弹窗断言（搜索首屏＋保存条 sticky 可达）通过。
- C5/C11/C12（异常态/空态恢复）→ T14 修复（产品文案＋排障说明＋重试＋组织开通步骤），组件测试过。
- C6（Credits）→ T15 修复，grep 组件测试双确认（接口技术字段豁免）。
- C7（热区）→ T12 新建工作空间 ≥24（--uw-space-6）。
- C8（设置重复标题）→ T15 H1 完整名唯一＋卡片「版本与更新」。
- C9（注册聚焦/禁用无效提交）→ T14 聚焦首个错误字段＋校验拦截（提交中 loading）。
- C10（冷启动）→ T16 门 3000ms 实测通过（dev 口径；生产包未复测）。
- O1–O16 → T5～T11 对应修复；运营端浏览器实测因阻断未跑，自动化组件测试全绿。
- L1–L9（栅格）→ T1/T5～T9 FormGrid/MetricGrid 落地；浏览器量测中 1024/1440×亮暗的概览等分、溢出=0 由 console-ui-audit 脚本就位（实跑阻断）。
- W1（默认窗口 tokens）→ §4 专项全过。
- G1（client-ui-audit 门失效）→ T17 修复：路由随 routes.ts、/library 清零、新断言生效且**实跑通过**。
- A1（运营端样式债务）→ T11A 守卫落地（违规清零）＋废弃 API 清零（grep=0）。
- A2（真实验收缺口）→ §5 如实列阻断。
- A3（客户端 settings.css 债务）→ T12A 棘轮 25→16＋删两份未引用 CSS。
- A4（键盘语义）→ T12A 画廊/图标颜色/模型选择器方向键＋Escape 焦点回触发器＋会话行去嵌套 role=button。

## 7. 未提交状态

全部改动位于隔离 worktree 分支 `feat/client-console-ui-remediation-2026-11`（219 个变更文件），**未 commit、未 push**；main 工作树仅计划复选框更新（未跟踪计划文件原件）。提交/合并须另行授权。
