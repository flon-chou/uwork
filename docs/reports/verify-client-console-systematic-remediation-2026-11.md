# 客户端与管理端系统整改验证（T1～T10）

> 日期：2026-11-28
> 工作树：`/Users/flonchou/Code/GitCode/uwork-worktrees/client-console-systematic-remediation-2026-11`
> 分支：`feat/client-console-systematic-remediation-2026-11`
> 基线：`main@2ecb248`
> 范围：T1～T10、T1b 编码与自动化门、canonical 账号库备份重建、真实 Electron、隔离 Chromium 管理端验收；未提交、未合并。

## 1. 当前结论

- T1～T10 与 T1b 产品代码、自动化测试、两端生产构建及真实窗口 UI 验收均已完成。
- canonical `uwork-client` 账号库已按用户一次性授权完成完整备份、旧目录迁移、新库初始化与结构校验；T9/T10 未再修改账号库或云端业务数据。
- 真实 Electron 已恢复目标账号；会话/空间显示真实空态，模型不可用原因明确，工作台不再无限加载。
- 侧栏指针与键盘 Tab＋Enter 均完成展开/折叠，焦点随按钮切换；`/library`、能力市场、套餐页、亮暗主题与渲染控制台零错误通过。
- 管理端使用隔离 Chromium＋假令牌＋只读 mock 完成 1280/375 固定滚动、系统配置深链、表单焦点、亮暗、概览与渠道页面验收；未读取或代填真实凭证，真实账号登录与云端业务数据走查未执行。
- `make check`、两端构建、29 条客户端 UI 审计与 `git diff --check` 均退出码 0。
- 未提交、未推送、未合并，`main` 仍为 `2ecb248`。

## 2. T1：本地结构兼容保护

### 实施

- `uwork_kernel/db.py` 新增 `LocalSchemaError` 与 `assert_local_schema`。
- `init_databases` 在平台库初始化后校验 `business_space.icon/color`；旧库明确抛出 `LOCAL_SCHEMA_INCOMPATIBLE`，不自动补列或改库。
- 新增 `tests/test_db_compat.py`，覆盖旧结构拒绝与临时新库通过。
- T1 自身保持 `db.py` 74 行、diff 20 增 20 删；T1b 后产品层总预算为 `9645/9650`。

### 验证

| 命令 | 结果 |
|---|---|
| `uv run pytest tests/test_db_compat.py -q` 红灯 | 退出码 1；2 项因缺少保护 API 失败 |
| 同命令绿灯 | 退出码 0；2 passed |
| `uv run pytest tests/test_db_compat.py tests/test_spaces.py -q` | 退出码 0；22 passed |
| `uv run ruff check uwork_kernel tests/test_db_compat.py` | 退出码 0 |
| `uv run mypy uwork_kernel` | 退出码 0 |
| 临时 `UWORK_DATA_ROOT` 下 `make kernel-test` | 退出码 0；325 passed |
| `make kernel-lint` | 退出码 0 |
| `make guardrails` | 退出码 0；产品层 `9645/9650` |

首次直接运行全量内核测试时，既有 fixture 未隔离 `UWORK_DATA_ROOT`，进入真实开发账号库的初始化/结构校验路径并触发保护错误。未执行备份、移动、重建或 `ALTER TABLE`；该路径还包含 `install.db` 初始化，不能承诺该次运行零写入。该段为 T1 当时状态；后续全量测试均改用临时数据根，T10 复跑未再进入真实开发账号库。

## 3. T2：模型目录不可达统一 fail-closed

### 实施

- `Chat.tsx` 将查询失败纳入 `catalogUnavailable`，不可达时 `visibleModels` 取空数组，并在发送入口优先拦截。
- `ChatComposer.tsx` 的 `canSend`、Enter 与 Sender 提交统一使用同一可用性边界。
- `ModelPicker.tsx` 在目录不可达时返回禁用按钮“模型目录暂不可达”，不渲染官方卡选项。
- 查询失败与 `overlay_available=false` 均有组件/页面测试。

### 验证

| 命令/场景 | 结果 |
|---|---|
| 三文件目标测试红灯 | 退出码 1；4 项预期失败 |
| 同命令绿灯 | 退出码 0；36 passed |
| `make client-check` | 退出码 0；433 passed |
| `pnpm build` | 退出码 0 |
| 真实 Electron 停止目标内核后重挂载对话页 | 显示禁用“模型目录暂不可达”与内联原因 |
| 真实 Electron 输入文本后 Enter＋点击发送 | `chat.send` 与 `prepareDraft` 调用次数均为 0，输入保留，未追加用户消息 |

证据：[electron-model-unavailable.png](assets/verify-client-console-systematic-remediation-2026-11/electron-model-unavailable.png)

## 4. T3：侧栏展开按钮

### 实施

- 展开钮移动到 `.uw-main` 之后，避免后续拖拽页头覆盖。
- `.uw-sidebar-expand` 增加 `-webkit-app-region: no-drag`。
- 删除边框、实色底与投影；hover 仅使用 `--uw-nav-item-bg`。
- 保留 28×28 点击目标、`focus-visible` 与红绿灯避让变量。
- 新增 DOM 顺序与样式契约测试。

### 验证

| 命令/场景 | 结果 |
|---|---|
| `AppShell.test.tsx` + `typeLadder.test.ts` 红灯 | 退出码 1；2 项预期失败 |
| 同命令绿灯 | 退出码 0；20 passed |
| `pnpm typecheck` | 退出码 0 |
| 真实 Electron 坐标展开/折叠 | 各三轮成功；展开钮计算样式 `no-drag`，DOM 位于 `.uw-main` 之后 |
| 窗口拖动 | `outerWidth/outerHeight/screenX/screenY` 前后完全一致 |
| 键盘 Tab＋Enter | **通过（T10）**：Tab 可到达折叠按钮，Enter 折叠/展开后焦点分别落在展开/折叠按钮；证据见 §11「真实 canonical Electron」与 [Electron 验收 JSON](assets/verify-client-console-systematic-remediation-2026-11/electron-t9-t10-acceptance.json) |

> T3 当时状态为未通过；后续 T10 已关闭，最终状态以 §7/§11 为准。

证据：[electron-sidebar-collapsed.png](assets/verify-client-console-systematic-remediation-2026-11/electron-sidebar-collapsed.png)、[electron-sidebar-expanded.png](assets/verify-client-console-systematic-remediation-2026-11/electron-sidebar-expanded.png)

## 5. T1b 设备身份链路硬化

- canonical Electron 身份固定为 `uwork-client`，真实 direct-build 元数据冒烟通过。
- 云端设备注册前增加本地指纹预检；冲突时云端注册调用次数为 0。
- 本地 409 保留 `code/message/trace_id`；设备登记失败立即终止账号运行时建立，不签发网关令牌。
- 云端网关令牌签发校验登录会话绑定设备；不一致 403 且不写令牌行。
- 云端设备查询改为账号+指纹联合条件，删除跨账号 `findFirst` 旧实现。
- 前端 433 passed、内核 325 passed、云端默认门与两项隔离 IT 均退出码 0；生产构建、仓库护栏、`smoke:app-identity` 均退出码 0。
- 内核预算净减：`device.py` 107 行，产品层 `9645/9650`。
- 错误 `Electron` 路径产生的 `bky3z223zxic` 及其会话/令牌保持不动，不参与本次 canonical 验收。

## 6. 本次 canonical 数据库重建

### 6.1 停止进程与备份前状态

- 未发现运行中的 UWork Electron 或目标账号内核。
- `lsof +D /Users/flonchou/.uwork-dev/accounts/t35mr2rnnqxc` 无输出。
- 备份前 `platform.db-wal` 为 0 字节，`platform.db-shm` 为 32768 字节。
- 账号目录大小 733243 字节。

### 6.2 完整备份

- 用户于 2026-11-27 会话中一次性授权重建 `t35mr2rnnqxc`；该授权不延伸至 T9/T10。失败回滚路径为停止客户端并从下列 `backup/account` 完整恢复。
- 备份目录：`/Users/flonchou/.uwork-dev/backups/20261127-232232-954141-t35mr2rnnqxc-canonical`
- 账号目录备份：`backup/account`
- 备份前后目录大小均为 733243 字节。
- 备份前后 `platform.db` SHA-256 均为：
  - `6f9af0df965b0f6c4ea8c187303d2e3772c96c0fcf36d10ea00d73af1e14c3af`
- 备份校验通过。

### 6.3 移动旧目录

- 旧目录移动到 `backup/old-account`，未删除。
- 移动后主目录不存在；旧目录主库哈希与备份一致。

### 6.4 构建与 canonical 身份断言

- 从实施工作树执行 `pnpm build`，退出码 0。
- 同一构建先执行 `--smoke-app-identity`，退出码 0：
  - `name=uwork-client`
  - `userData=/Users/flonchou/Library/Application Support/uwork-client`
- 正常 Electron 启动后内核路径为实施工作树，账号参数为 `t35mr2rnnqxc`。

### 6.5 新库校验

- 新 `platform.db` 的 `business_space` 列包含 `icon`、`color`。
- `PRAGMA integrity_check=ok`。
- `install.db` 包含 `business_capability_install`、`business_capability_install_operation`，完整性为 `ok`。
- 新账号目录大小 548864 字节。
- 新 `platform.db` 大小 176128 字节，SHA-256：
  - `321124425696c44564eabdd63cb67474fa6d507354fc6c42bdccdba3e39510a4`

### 6.6 真实恢复与接口

- canonical 会话 `vwiebponazmf` 与网关令牌 `ew2wkwhxzu57` 绑定旧设备 `mkayrz6qu4vl`，本次恢复使用该一致链路。
- Electron 重启后自动恢复目标账号；真实 preload/IPC 验证：
  - 会话列表来源 `/agent/`、`/v1/spaces`、`/v1/sessions/bindings` 均 200。
  - `workspace.list` 200。
- 新库会话与空间为空，页面显示真实空态，不再加载失败。
- 本次正常启动主进程日志：[electron-main-canonical-success.log](assets/verify-client-console-systematic-remediation-2026-11/electron-main-canonical-success.log)

### 6.7 首次失败与回滚（历史记录；后续 canonical 重建与 T10 已关闭）

- 首次默认 `Electron` 身份启动产生设备登记 409 与“设备不存在”，按授权停止新客户端并回滚。
- 历史备份：`/Users/flonchou/.uwork-dev/backups/20261127-152537-746904-t35mr2rnnqxc`
- 新目录保留为 `rebuilt-account`，旧目录从 `account` 备份恢复并核对 SHA-256 一致。
- 失败截图：[electron-restore-failure-light.png](assets/verify-client-console-systematic-remediation-2026-11/electron-restore-failure-light.png)
- 主进程日志：[electron-main-first-launch.log](assets/verify-client-console-systematic-remediation-2026-11/electron-main-first-launch.log)

## 7. 真实环境验收清单

| 项目 | 状态 | 说明 |
|---|---|---|
| canonical 应用身份 | 通过 | `uwork-client` 与 canonical userData 均真实断言 |
| 三项内核接口 200 | 通过 | 真实 Electron preload/IPC，重启后复验 |
| 会话列表与工作空间恢复 | 通过 | 新库真实空态，无加载失败 |
| 模型目录不可达禁用态 | 通过 | 停止目标内核后重挂载对话页验证 |
| Enter/发送不调用 | 通过 | `chat.send`/`prepareDraft` 计数均为 0 |
| 侧栏坐标展开/折叠各三次 | 通过 | 三轮真实指针，窗口坐标不变 |
| 侧栏 `no-drag` 与 DOM 顺序 | 通过 | 计算样式与真实 DOM 断言 |
| 亮暗主题 | 通过 | 真实外观单选卡切换并保存工作台截图 |
| 渲染控制台错误 | 通过 | error/warning/exception 事件为 0 |
| 主进程错误日志 | 通过 | 本次正常启动日志仅 DevTools 监听信息 |
| 键盘 Tab＋Enter | 通过 | T10 真实 Electron 逐项 Tab 到折叠按钮，Enter 折叠/展开后焦点分别落在展开/折叠按钮，宽度稳定为 0/232px |

主题证据：[electron-workspace-light.png](assets/verify-client-console-systematic-remediation-2026-11/electron-workspace-light.png)、[electron-workspace-dark.png](assets/verify-client-console-systematic-remediation-2026-11/electron-workspace-dark.png)

## 8. T4～T5 管理端整改

### T4 固定外壳

- `AdminLayout` 根布局改为 `100dvh + overflow:hidden`，Sider/Header 不随主内容滚动；主导航与 Content 分别使用 `overflow:auto`、`overscroll-behavior:contain`、`scrollbar-gutter:stable`。
- 补 `管理端侧栏`、`主导航`、`管理端顶栏`、`管理端主内容`、`面包屑` 语义名称；全页仅一个 `main`。
- Sider 增加 AntD `breakpoint="lg"` 与 `collapsedWidth={64}`；`onCollapse` 同步品牌区，折叠态移除品牌文字和菜单 group 项，避免只压宽度留下省略文字。
- 隔离 Chromium + 假令牌/只读 mock 实测 1280×720：Sider 240px、主内容 1040px；主内容滚动 400px 后，Sider/Header/主导航坐标完全不变；外壳各层无横向溢出。
- 375×812：Sider 自动折叠为 64px、主内容宽 311px；品牌文字与 7 个分组标题均隐藏，文档/外壳/侧栏/顶栏/主导航/表单均无横向溢出；主内容滚动 200px 后固定坐标不变，系统配置使用顶部 Segmented。
- 证据：[1280 截图](assets/verify-client-console-systematic-remediation-2026-11/console-layout-1280.png)、[375 截图](assets/verify-client-console-systematic-remediation-2026-11/console-layout-375.png)、[量测 JSON](assets/verify-client-console-systematic-remediation-2026-11/console-layout-measurements.json)、[375 系统配置截图](assets/verify-client-console-systematic-remediation-2026-11/console-system-config-375.png)。

### T5 系统配置双栏

- 菜单与页面统一更名“系统配置”，`/ops/collaboration/*` 路由不变。
- 桌面端 200px 左导航＋右内容；窄屏通过 AntD `Grid.useBreakpoint` 切为顶部 Segmented，不用 CSS order 重排交互控件。
- 单一 h1、子页 h2、配置分区 h3；删除子页 PageHeader 与重复长说明，主按钮改为“预览并发布”或“保存”。
- 登录/邮件独立保存、影响预览、二次确认、密钥不回显均保留；两个 form 无嵌套，主表单与测试邮件表单均有可访问名称，凭证提示经 `aria-describedby` 关联。
- 隔离 Chromium 深链刷新验证：1280 保持左侧导航选中，375 使用顶部 Segmented 且选中“邮件服务”；两端均为邮件服务 h2、四区 h3、两个 form 无嵌套、标签/提示/按钮名称正确，控制台零错误。
- 证据：[系统配置截图](assets/verify-client-console-systematic-remediation-2026-11/console-system-config-1280.png)。

### 自动化结果

| 验证 | 结果 |
|---|---|
| T4/T5 目标测试红灯 | 退出码 1；23 项预期失败 |
| 窄屏折叠补充红灯 | 退出码 1；分别复现未折叠与分组标题残留 |
| T4 路由测试 | 退出码 0；24 passed |
| T5 目标测试 | 退出码 0；24 passed |
| `make console-check` | 退出码 0；204 passed |
| `pnpm build` | 退出码 0 |
| `make terms` / `make doc-links` / `make guardrails` | 退出码 0；06/12/14/16 与客户端零双轨门全部通过 |
| `git diff --check` | 退出码 0 |
| 真实 Chromium 1280/375 量测 | 完成；1280 Sider 240/main 1040，375 Sider 64/main 311；外壳无横向溢出，固定滚动不变 |
| 真实 Chromium 系统配置深链刷新 | 完成；1280/375 表单语义保持，控制台 error/warning/exception 为 0 |

非阻断噪音：Vitest 运行打印 jsdom `window.getComputedStyle(elt, pseudoElt)` 未实现告警，但无失败用例且退出码为 0；Vite 构建打印单个 chunk 超过 500 kB 的体积提示，构建成功。

### Modern Web Guidance

- **`css-layout`**：用 flex 外壳与独立滚动容器，嵌套滚动加 `overscroll-behavior:contain` 和 `scrollbar-gutter:stable`；没有用 `overflow:hidden` 掩盖内容溢出（"Do NOT use `overflow: hidden` to mask layout issues"）。
- **`responsive-design`**：根布局使用 `100dvh`，系统配置用 AntD 媒体查询断点切换导航形态（"Use dynamic viewport units (`dvh`, `dvw`)"）。
- **`form-factor-adaptation`**：窄屏侧栏折叠为 64px 并移除品牌/分组文字，外壳各层无横向溢出；局部表格或表单滚动与页面溢出分开验证（"may scroll horizontally inside its own container while the page doesn't"）。
- **`accessibility`**：全页一个 `main`，多个 nav 使用可区分名称，标题按 h1→h2→h3 连续排列（"Use one `<main>` landmark per page"）。
- **`forms`**：主按钮使用 actionable 文案，两个表单保持兄弟关系，提示与错误程序关联（"DON'T nest `<form>` elements inside other `<form>` elements"）。
- **`html`**：使用原生 `header/nav/main` 地标和按钮/链接语义，不额外叠加冗余 ARIA role（"DO use semantic landmarks"）。
- **`content-first-noise-reduction`**：删除重复 PageHeader、套餐页价格表/精算器与审计占位入口，次要信息按需展开；固定顶栏保持单行 64px，占 720px 视口约 8.9%（"Keep every fixed or sticky bar under 12% of the viewport height"）。
- **`tabs`**：我的能力使用手工激活 Tab，方向键只移动焦点，Enter/Space 才写 URL；初始只渲染选中面板（"Selecting a tab has side effects: it changes URL or history"）。
- **`dialog`**：危险确认复用现有 AntD Modal，取消按钮初始聚焦并保留 Esc 取消，不引入第二套弹层（"DO put `autofocus` on the safe action"）。

## 9. T6～T8 信息架构与内容收敛

### T6 我的能力与市场分离

- 新增 `/library`「我的能力」，页内 Tab 为「专家」「能力」，`?type=expert|capability` 为 URL 真源；非法值回退并规范化为 expert。
- Tab 使用可访问 tablist/tabpanel，当前项 `aria-selected=true`，初始只渲染选中面板；方向键仅移动焦点，Enter/Space 激活后才写 URL。
- 新增 `InstalledExpertsPanel`、`InstalledCapabilitiesPanel`，承接已安装查询、停用/移除/卸载、检查更新、详情与失败重试；市场页不再承担管理动作。
- 专家与能力市场保留已安装徽标并跳转对应 `/library` Tab；`AccountMenu` 增加入口，`/library` 不占底部导航。
- 危险确认继续复用 AntD Modal，取消按钮初始聚焦，Esc 不执行确认；未引入第二套弹层机制。

### T7 套餐页减法

- `PlansTab` 只保留「我的套餐」与「套餐」；删除 `PricingTable`、`PricingCalculator` 及专项测试。
- 游客提示改为“登录后可查看余额、Credits 记录与订阅”。
- 模型选择器与模型偏好页的共享定价查询、倍率与分时详情保留。

### T8 内部编号与占位入口清理

- `FolderPanel`、`Experts`、`DefinitionEditor`、`PolicyPage`、`IneffectivenessPage`、`OrgMigrationPage`、`OverviewPage` 的用户文案移除内部编号或字段名；技术详情中的 `trace_id` 保留。
- 删除审计占位菜单、`/ops/audit` lazy 路由与 `PlaceholderPage`；未匹配路径回落运营概览。
- `DefinitionEditor` 移除 `forceRender`，初始只渲染当前页签。

### 自动化结果

| 验证 | 结果 |
|---|---|
| T6 目标测试红灯 | 退出码 1；10 failed |
| T6 目标测试绿灯 | 退出码 0；31 passed |
| T7 目标测试红灯 | 退出码 1；2 failed |
| T7 目标测试绿灯 | 退出码 0；11 passed |
| T8 客户端目标测试红灯/绿灯 | 退出码 1（2 failed）／0（5 passed） |
| T8 控制台目标测试红灯/绿灯 | 退出码 1（7 failed）／0（41 passed） |
| `make client-check` | 退出码 0；443 passed |
| `make console-check` | 退出码 0；206 passed |
| 客户端 `pnpm build` | 退出码 0 |
| 控制台 `pnpm build` | 退出码 0 |
| `make client-ui-audit` | 退出码 0；29 条路由 |
| `make guardrails` | 退出码 0；06/12/14/16 与零双轨门通过 |
| `git diff --check` | 退出码 0 |

### UI 审计证据

- `/library` 覆盖专家/能力双 Tab，以及专家空/错/加载状态；`/billing?tab=plans` 覆盖空/错/加载状态，均记录亮暗截图与控制台错误。
- 审计断言：当前 Tab 正确、仅一个 tabpanel、空/错/加载标记出现、页面非空、明度切换正确、对比度与按钮几何达标、控制台零错误。
- 证据：[DOM 审计 JSON](assets/client-ui-systematic-remediation-2026-11/dom-audit.json)、[我的能力·专家](assets/client-ui-systematic-remediation-2026-11/library-type-expert-light.png)、[我的能力·能力](assets/client-ui-systematic-remediation-2026-11/library-type-capability-light.png)、[套餐页](assets/client-ui-systematic-remediation-2026-11/billing-tab-plans-light.png)、[套餐页错误态](assets/client-ui-systematic-remediation-2026-11/billing-tab-plans-qa-error-light.png)。
- 审计归因修复：账本行键加入时间/积分/精度以消除重复 key；发放 Tag 改用 success 语义色；暗色分页当前页使用 `--uw-action-primary-text` 提升对比度。

非阻断噪音：客户端 Vitest 仍打印 Vite native config、XNotification 环境与 jsdom canvas 告警；两端构建打印模块指令或 chunk 体积提示；均无失败用例且退出码为 0。

## 10. T9 视觉层级、组件与 token

### 实施

- 新增 `CardTitleButton`，统一专家/能力卡片标题按钮的 24×24 最小目标、焦点环与禁用态；已安装专家“停用”改为默认按钮，“移除”保留危险态。
- `PageHeader` 默认垂直居中，多行描述可显式顶对齐；管理端数值列统一右对齐并使用 `tabular-nums`。
- 运营概览按“市场供给 / 模型商业化 / 治理风险”三个语义 section 分组，治理异常同时使用状态标签与强调数值，不再只靠颜色。
- 客户端字号统一为 rem/token，字重 `650` 收敛为 `600`，共享区域使用 4/8/12/16/24/32 间距阶梯；文本控件保留内容驱动高度。
- 控制台 `boxShadowTertiary` 改为 petrol/graphite 双层环境色；浏览器实测该 token 进入 CSS 变量并被窄屏 Segmented 选中项消费。
- 侧栏折叠/展开后焦点随按钮迁移；真实 Electron 验证 Tab 可到达折叠按钮，Enter 可完成双向切换。
- 浏览器复核顺带修复三项本轮页面问题：概览固定 `minWidth` 导致 375px 内部横向溢出；概览使用已弃用 `List`/Table 索引行键；DetailDrawer 使用已弃用 `width`。分别改为 `min(320px, 100%)`、`Listy`＋稳定行键、`size`。

### 验证

| 验证 | 结果 |
|---|---|
| T9 目标组件测试红灯 | 退出码 1；预期失败 |
| Drawer/概览弃用警告回归红灯 | 退出码 1；2 项准确复现 List、Table、Drawer 告警 |
| 同批目标测试绿灯 | 退出码 0；15 passed |
| `make client-check` | 退出码 0；88 files / 449 tests passed |
| `make console-check` | 退出码 0；24 files / 209 tests passed |
| 客户端 `pnpm build` | 退出码 0 |
| 控制台 `pnpm build` | 退出码 0 |
| 真实 Chromium 概览/渠道/系统配置 | 1280 与 375 均无控制台 error/warning/exception；窄屏概览主内容无横向溢出 |
| 阴影 token 消费 | 选中 Segmented 计算阴影为 `rgba(14,116,144,.04) 0 1px 2px, rgba(16,24,40,.06) 0 2px 6px` |

证据：[概览·亮](assets/verify-client-console-systematic-remediation-2026-11/console-overview-light.png)、[概览·375](assets/verify-client-console-systematic-remediation-2026-11/console-overview-narrow.png)、[渠道](assets/verify-client-console-systematic-remediation-2026-11/console-channels-light.png)、[系统配置·深](assets/verify-client-console-systematic-remediation-2026-11/console-system-config-dark.png)、[T9/T10 浏览器 JSON](assets/verify-client-console-systematic-remediation-2026-11/console-t9-t10-acceptance.json)。

### Modern Web Guidance（T9）

- **`color`**：状态同时使用图标/文字，forced-colors 下补系统色边界；对比度按 4.5:1 文本、3:1 大文本/图标/控件边界验收（"Don't use color alone to indicate the presence of a user interface component or its state"）。
- **`typography`**：字号使用 rem，行高使用无单位值，文本控件不设固定高度；保留 200% 缩放与内容重排（"DON'T use `px` for font-size"、"DON'T set a fixed `height` or `block-size` on elements that contain text"）。
- **`fluid-scaling`**：窄屏概览卡片用 `min(320px, 100%)` 收窄，而不是固定 320px 撑破容器；没有为现有布局额外引入 cqi（"DON'T make the container smaller when zooming in with the browser"）。
- **`precise-text-alignment`**：只在共享标题按钮使用 `text-box: trim-both cap alphabetic`，没有扩散到正文（"DO NOT use it on long-form body text"）。
- **`visual-effects`**：环境色阴影只进 token，并使用双层柔影（"Layer multiple shadows for realistic soft depth effects"）。
- **`accessibility`**：焦点环使用 `:focus-visible`，交互目标最小 24×24，真实窗口用 Tab/Enter 复验（"always style the `:focus-visible` state"）。

## 11. T10 全量回归与真实环境验收

### 自动化门禁

| 命令 | 退出码 | 结果 |
|---|---:|---|
| `make guardrails` | 0 | 06/12/14/16 与客户端零双轨门通过；产品层 `9645/9650` |
| 临时 `UWORK_DATA_ROOT` 下 `make kernel-test` | 0 | 325 passed |
| `make kernel-lint` | 0 | ruff 通过；mypy 40 files 无问题 |
| `make client-check` | 0 | 449 passed |
| `make console-check` | 0 | 209 passed |
| `make cloud-test` | 0 | Maven 默认测试门通过 |
| 临时 `UWORK_DATA_ROOT` 下 `make check` | 0 | 上述全链复跑通过 |
| 客户端 `pnpm build` | 0 | main/preload/renderer 生产构建通过 |
| 控制台 `pnpm build` | 0 | 生产构建通过 |
| `make client-ui-audit` | 0 | 29 条路由；亮暗、空/错/加载、侧栏键盘与控制台检查通过 |
| `git diff --check` | 0 | 无空白或冲突标记问题 |

非阻断噪音：jsdom pseudo-element/canvas、XNotification 环境、Vite native config、模块级 `use client` 与大 chunk 提示仍存在；无失败用例，构建退出码均为 0。

### 真实 canonical Electron

- 启动前确认无 UWork Electron/内核进程；从实施工作树生产构建启动，使用 `UWORK_DATA_ROOT=/Users/flonchou/.uwork-dev` 与既有云端 `127.0.0.1:8080`。
- 工作台会话/空间查询不再卡 loading：会话与空间显示真实空态，模型控件显示“暂无可用模型”及原因“平台尚未配置可用模型”。
- 修复 `file://` 下 BrowserRouter 将产物路径当业务路由的问题：按协议选择 HashRouter，新增路由回归测试。
- 修复登录恢复时查询生命周期误删新账号查询的问题：清理范围收窄到上一账号，新增“换号只清旧账号”回归测试。
- 指针折叠/展开后焦点正确迁移，稳定宽度分别为 0/232px；键盘 Tab 逐项到达折叠按钮，Enter 折叠/展开后焦点分别落在展开/折叠按钮。
- `/library`、能力市场、`/billing?tab=plans` 均实际渲染；外观切到深色后恢复浅色；renderer error/warning/exception 为 0。
- 证据：[Electron 验收 JSON](assets/verify-client-console-systematic-remediation-2026-11/electron-t9-t10-acceptance.json)、[工作台·亮](assets/verify-client-console-systematic-remediation-2026-11/electron-workspace-light.png)、[侧栏·折叠](assets/verify-client-console-systematic-remediation-2026-11/electron-sidebar-collapsed.png)、[我的能力](assets/verify-client-console-systematic-remediation-2026-11/electron-library.png)、[套餐](assets/verify-client-console-systematic-remediation-2026-11/electron-billing-plans.png)、[外观·深](assets/verify-client-console-systematic-remediation-2026-11/electron-appearance-dark.png)。

### 管理端真实 Chromium

- 使用隔离 Chrome、假运营域令牌与只读 mock；未读取或代填真实凭证，未访问真实账号业务数据。
- 1280×720：Sider 240px、主内容 1040px；主内容滚动 400px 后侧栏/顶栏/主导航坐标不变，外壳各层无横向溢出。
- 375×812：Sider 自动折叠为 64px、主内容 311px；品牌与分组文字隐藏，系统配置使用顶部 Segmented；概览卡片改为内在最小宽度后主内容无横向溢出。
- `/ops/collaboration/mail` 深链刷新后仍选中“邮件服务”；两个 form 无嵌套，键盘 Tab 焦点环可见，亮暗切换后布局背景分别为 `#F6F7F9` 与 `#0B0E14`。
- 概览三组指标、渠道“管理/探活/停用”层级、阴影 token 消费均通过；console error/warning/exception 为 0。
- 证据：[布局量测 JSON](assets/verify-client-console-systematic-remediation-2026-11/console-layout-measurements.json)、[T9/T10 浏览器 JSON](assets/verify-client-console-systematic-remediation-2026-11/console-t9-t10-acceptance.json)、[1280](assets/verify-client-console-systematic-remediation-2026-11/console-layout-1280.png)、[375](assets/verify-client-console-systematic-remediation-2026-11/console-layout-375.png)、[系统配置·1280](assets/verify-client-console-systematic-remediation-2026-11/console-system-config-1280.png)、[系统配置·375](assets/verify-client-console-systematic-remediation-2026-11/console-system-config-narrow.png)。

### 未执行项与边界

- 管理端真实账号登录、鉴权后的云端业务数据与保存动作未执行；本轮只验证真实 Chromium 中的布局、交互、焦点、主题与只读 mock 数据。
- T9/T10 未执行账号库重建、迁移或业务数据写入；验收后 `platform.db` SHA-256 仍为 `321124425696c44564eabdd63cb67474fa6d507354fc6c42bdccdba3e39510a4`，与 2026-11-27 重建记录一致。真实 UI 验收切换过外观与侧栏设备偏好，最终恢复浅色并保持侧栏展开。
- 本次启动的 Electron、内核、隔离 Chromium 与控制台预览均已停止；既有云端 Java 进程（8080）保持运行。
- 未提交、未推送、未合并；工作树 HEAD 与 `main` 均为 `2ecb248`。

## 12. 剩余风险与后续

1. 新账号库为空，旧业务数据仅存在于本次备份；如需恢复旧数据，须另行确认，不得自动灌回。
2. `bky3z223zxic` 及其会话/令牌仍保持 active 且未修改；本次 canonical 验收不使用该链路。
3. 管理端真实账号登录与云端业务数据走查未执行；需要在用户手动登录且不读取凭证的前提下另行验收。
4. dev 与 packaged 形态未分别启动；直接构建产物已由真实 Electron 验证。
5. T9/T10 已完成但未提交；后续是否提交、合并由用户明确授权。
