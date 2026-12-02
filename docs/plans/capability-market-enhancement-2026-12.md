# 能力市场八项完善实施计划（2026-12）

> **For agentic workers:** 本计划供 Forge 团队委派编码实现成员执行；泳道间隔离方式见 §9（负责人拍板）。Steps 用 checkbox（`- [ ]`）跟踪。**本计划只到任务/文件域/门禁粒度，不含代码实现与 SQL**；SQL/代码属实施产物。
> **Goal:** 落地能力市场八项完善（同步图标/缺省样式/删除/Skill 编辑/图标上传/MCP 认证声明/客户端 UI/全生命周期装配链），D1–D12 已拍板（推荐默认全采纳）。
> **Architecture:** 设计登记已回写正文（先登记再实现成立）；本计划按需求 §11 分五泳道 C1/A/B/C2/D，文件域互斥见 §2；key_ref 契约修复与装配接线同落点归 C1。
> **Tech Stack:** uwork-server（Java 25 · Spring Boot · Flyway · Hutool）；uwork-console（React · TS · Vite · antd 6 · vitest）；uwork-client/frontend（Electron 三层 · TS）；uwork-client/backend（Python 3.12 · uv · AgentScope 2.0.12 钉版 · pytest · ruff · mypy strict）。
> **Spec:** 需求真源 [capability-market-enhancement-2026-12.md](../design/capability-market-enhancement-2026-12.md)（§10 裁决/§11 分组/§12 回写）；设计真源 [software-design.md](../design/software-design.md) §2.6/§2.7.1(V15)/§3.2/§3.3.1/§3.10/§3.17/§3.18、[console-ui.md](../design/console-ui.md) §6/§7.4/UI-15、[client-ui.md](../design/client-ui.md) §5/§6.3、[platform.md](../design/platform.md) US-PLT-02/03、[client.md](../design/client.md) US-CLI-35~41。前序体裁参考 [capability-market-agentcore-port-2026-12.md](capability-market-agentcore-port-2026-12.md)。

## Global Constraints

- 文档与代码注释一律中文；新术语先登记 glossary 再使用（本轮无新增）。
- 表/字段/状态机/接口/错误码**已登记 software-design**（V15/§3.17/§3.10/§3.18）；实施不得平行定义；已应用迁移不修改，V15 由泳道 A 创建。
- 接口无契约层（ADR-022）：后端实现为真源，console/客户端自持类型；集成测试直调真实接口，不手搓平行 mock 契约夹具。
- 铁律：`icon_key` 只命中本地动态注册表、禁远程 URL；市场安装 Ed25519 fail-closed；凭证不出客户端（key_ref／主进程 safeStorage），云端不保管；`draft/published/retired` 三态（retired 文案＝已下架）；`capability.json` 唯一清单；版本不可变。
- 官方能力优先：装配/撤销/凭证注入只用 AgentScope 2.0.12 公开面（`add_skill`/`remove_skill`/`add_mcp`/`set_runtime_headers`）；禁私有模块、禁 monkeypatch（GUARDRAIL-14）。
- key_ref 形态＝name→key_ref 映射（dict），服务端生成与内核解析同锚；数组形态拒 `CONNECTOR_MANIFEST_INVALID`（开发期不留双形态兼容）。
- console 反馈走 `App.useApp()` hook；客户端反馈同口径主题化；样式走 token，禁硬编码色值；渲染层禁导入 electron。
- 测试口径：server 定向 `mvn -q -Dtest=X -Dsurefire.failIfNoSpecifiedTests=false test`；console `pnpm test` 只写纯逻辑定向测试，UI 布局不新增页面测试（`make console-check`＋浏览器走查验收）；内核 pytest＋ruff＋mypy strict；客户端 `make client-check`。
- 提交 Conventional Commits、首行 ≤100 字符；gate 红先归因；禁 `--no-verify`。每任务末提交（实施期授权另确认）。

## 1 登记锚点（已回写，实施引用不重复）

- V15__capability_icon_asset.sql：`business_capability_icon` 注册表＋`business_capability.icon_key` 列（§2.6.1/§2.7.1 DDL 镜像）。
- §3.17 新增端点：DELETE 能力、POST capability-icons、GET capability-icons/{key}、POST draft/files/upload；PUT info 增 icon_key；import/mcp 增 auth_type＋键元数据＋key_ref 映射；sync 增资源保留＋图标下载。
- §3.17 新增错误码：`CAPABILITY_DELETE_STATE_INVALID`(409)、`CAPABILITY_ICON_UPLOAD_INVALID`(400)。
- §3.10：key_ref 映射纠错＋safeStorage 载体；§3.2.1/§3.18：运行时增量装配＋撤销＋卸载引用校验＋偏好收敛；§3.3.1：同步资源保留。
- console-ui §6/§7.4/UI-15、client-ui §5/§6.3、platform US-PLT-02/03、client US-CLI-35~41 判据已回写。

## 2 泳道划分、文件域归属与合并顺序

| 泳道 | 范围（需求项） | 文件域（owns） | 依赖 |
|---|---|---|---|
| C1 | key_ref 契约修复＋装配接线（6 形态＋8-C1） | server：McpImportService、CapabilityExternalDtos（连接器段）；kernel：capability_assembly、app、connector_directory、installer_core、installer_api；对应测试 | 无 |
| A | 图标基础设施（1＋5＋2 图标组件） | server：新增 CapabilityIconService/Controller、CapabilityIconRegistry、ArtifactStore(icons/)、CapabilitySyncService、CapabilityPackageBuilder、CapabilityAdminService/Controller(info icon_key)、CapabilityDO/CapabilityRepository(icon_key)、V15 SQL；console：capabilityIconRegistry/CapabilityIcon/MarketIconTile(收敛)、api/catalog.ts 图标段；对应测试 | 无 |
| B | 管理端交互（2 空态＋3＋4＋6 表单） | console：CapabilityPanel、CapabilityCards、CapabilityDetailDrawer、SkillEditorPage、EditInfoModal、CapabilityCreateChooser、McpRegisterModal、ConnectorEditModal、api/catalog.ts 删除/草稿段；server：CapabilityAdminController/Service/Repository(删除)、CapabilitySkillDraftController/Service/Store(multipart)；对应测试 | C1（连接器契约）、A（图标组件/读取面） |
| C2 | 钥匙串桥＋授权 UI（8-C2） | kernel：新增 connector_secrets、connector_directory/app(provider 接线)；main：新增 capabilities-secrets IPC(safeStorage)；preload：index.ts 授权通道；renderer：settings/CapabilitiesPage＋新增授权弹窗；对应测试 | C1 |
| D | 客户端市场 UI（7＋2 客户端市场图标） | renderer：Capabilities.tsx、theme/recipes.css、theme/tokens.css、queries/capabilities.ts；对应测试 | A（图标读取面） |

**同落点约束（明确归属）**：第 6 项 key_ref 形态修复与第 8 项 C1 契约修复**同归 C1**（server McpImportService 生成＋kernel connector_directory 解析）；B 的 console 表单只消费 C1 契约，不改服务端 manifest 生成。A 与 B 的 multipart/资产存储**不共享落点**：A 的图标资产走 ArtifactStore icons/＋capability-icons 端点；B 的草稿二进制走 draft/files/upload＋SkillDraftStore，二者独立。

**并行/串行**：波 1＝{C1, A}（文件域互斥，可并行）；波 2＝{B, C2, D}（文件域互斥，可并行）。波 2 整体在波 1 合入后启动（B 依赖 C1+A；C2 依赖 C1；D 依赖 A）。**合并顺序：C1 → A → B → C2 → D**（波内并行开发、按此序合入回归）。api/catalog.ts 由 A（图标段）→B（删除/草稿段）跨波串行追加，无并发冲突。

**关键路径**：max(C1, A) → max(B, C2, D)；C1→C2 与 A→B 为两条最长依赖链。

## 3 泳道 C1：key_ref 契约修复＋装配接线

**目标**：修复连接器 key_ref 形态错配；兑现装配「下一轮生效」（运行时增量＋撤销）；连接器工具进入 LLM 工具集；卸载引用校验＋偏好收敛。

### Task C1-1：key_ref 映射契约（server＋kernel 同锚）
- Files：server McpImportService、CapabilityExternalDtos；kernel connector_directory；测试 McpImportServiceTest/ConnectorPublishIT、test_connector_directory。
- 要点：env_key_refs/headers_key_refs 改 name→key_ref 映射；auth_type（none/bearer/custom-header，oauth2 预留）＋键元数据落 connector.json；内核解析同锚；旧数组形态负例拒。
- 门禁：`make cloud-test`＋`make kernel-test`＋guardrails。
- 验收：需求 §6.5（服务端/内核 GWT）；US-PLT-02（MCP 声明）。

### Task C1-2：运行时增量装配＋撤销
- Files：kernel capability_assembly、app、connector_directory；测试 test_capability_assembly。
- 要点：安装/启用经 add_skill/add_mcp 注入既有工作区；停用/卸载经 remove_skill/移除 MCP 撤销；build_or_raise 接生产；连接器按启用∩安装∩策略交集接线 default_mcps/add_mcp；启动快照仅作新工作区播种。
- 门禁：`make kernel-test`＋`make kernel-lint`＋guardrails。
- 验收：需求 §8.5（C1 GWT）；US-CLI-37/39。

### Task C1-3：卸载引用校验＋偏好收敛
- Files：kernel installer_core、installer_api；测试 test_installer。
- 要点：卸载前校验 references_json 影响面；卸载后启用偏好失效 ID 收敛；不静默装配。
- 门禁：`make kernel-test`＋guardrails。
- 验收：需求 §8.5；US-CLI-41/39。

## 4 泳道 A：图标基础设施

**目标**：图标资产本地存储＋动态注册表＋三端同源读取面；同步图标下载与资源保留；能力级 icon_key 展示字段。

### Task A-1：V15 迁移＋图标资产存储/注册表
- Files：server V15__capability_icon_asset.sql（实施期创建）、新增 CapabilityIconService/Controller、CapabilityIconRegistry(动态)、ArtifactStore(icons/)；测试。
- 要点：注册表改读 business_capability_icon；上传校验 png/jpg/svg＋上限；资产落 icons/ 相对键；读取面访问控制（已发布消费面可读、仅草稿引用仅运营）。
- 门禁：`make cloud-migrate`(测试库)＋`make cloud-test`＋guardrails。
- 验收：需求 §1.5/§5.5（服务端 GWT）；US-PLT-02。

### Task A-2：同步图标下载＋资源保留＋能力级 icon_key
- Files：server CapabilitySyncService、CapabilityPackageBuilder、CapabilityAdminService/Controller(info)、CapabilityDO/CapabilityRepository；测试。
- 要点：同步下载上游图标落注册表写 icon_key（失败 warning 不阻断）；保留上游资源入组包 extraFiles（D8）；PUT info 增 icon_key（须命中注册表）。
- 门禁：`make cloud-test`＋guardrails。
- 验收：需求 §1.5/§4.5（D8）/§5.5；US-PLT-02。

### Task A-3：console 图标单源组件
- Files：console capabilityIconRegistry.tsx、CapabilityIcon.tsx、MarketIconTile.tsx(收敛删除)、api/catalog.ts 图标段；测试 CapabilityIcon。
- 要点：收敛为 CapabilityIcon 单源；解析 能力级→版本→品牌→类型默认；经读取面取资产；禁文字图标；移除 MarketIconTile 平行兜底。
- 门禁：`make console-check`＋guardrails。
- 验收：需求 §2.5（管理端 GWT）；UI-15。

## 5 泳道 B：管理端交互

**目标**：空态 D2、删除 D3、编辑器文件管理 D7＋动作条 D6、MCP 认证表单 D9、图标上传入口 D4/D5。

### Task B-1：能力删除端点＋入口
- Files：server CapabilityAdminController/Service/Repository(删除)；console CapabilityCards、CapabilityDetailDrawer(删除入口)、api/catalog.ts 删除段；测试。
- 要点：草稿可物理删、published 须先下架（CAPABILITY_DELETE_STATE_INVALID）；ConfirmChange 影响面；不动客户端实体；审计。
- 门禁：`make cloud-test`＋`make console-check`＋guardrails。
- 验收：需求 §3.5；US-PLT-03。

### Task B-2：空态 D2＋卡片图标接线
- Files：console CapabilityPanel(空态)、CapabilityCards(图标换 CapabilityIcon)、CapabilityDetailDrawer(图标)；走查。
- 要点：保留新建卡、空态收栅格内一行弱提示；卡片/详情消费单源图标组件。
- 门禁：`make console-check`＋guardrails＋浏览器走查。
- 验收：需求 §2.5；UI-15。

### Task B-3：编辑器文件管理＋动作条单落点
- Files：server CapabilitySkillDraftController/Service/Store(multipart upload)；console SkillEditorPage(文件树 CRUD＋动作条)、api/catalog.ts 草稿段；测试。
- 要点：multipart 单文件字节无损（白名单/越界复用）；文件夹前端逐文件；新建/删除接线既有 POST/DELETE；顶栏去保存/发布、标题改名并入编辑信息（D6）。
- 门禁：`make cloud-test`＋`make console-check`＋guardrails。
- 验收：需求 §4.5；US-PLT-02。

### Task B-4：MCP 认证表单＋图标上传入口
- Files：console McpRegisterModal、ConnectorEditModal(auth_type＋键元数据)、EditInfoModal(icon)、CapabilityCreateChooser(icon 入口)；走查。
- 要点：none/bearer/custom-header＋元数据；oauth2 置灰；只收键名零凭证值；图标上传/选择接 A 读取面/上传端点。
- 门禁：`make console-check`＋guardrails＋浏览器走查。
- 验收：需求 §6.5（管理端）/§5.5；US-PLT-02。

## 6 泳道 C2：钥匙串桥＋授权 UI

**目标**：主进程 safeStorage 凭证存储＋preload 通道＋内核 secret_fetch 注入＋我的能力授权三态 UI。

### Task C2-1：主进程凭证存储＋IPC
- Files：main 新增 capabilities-secrets IPC(safeStorage，account+device+key_ref 隔离)、preload/index.ts 授权通道；测试。
- 要点：录入/轮换/撤销；零明文回显；复用 BYOK safeStorage 先例。
- 门禁：`make client-check`＋guardrails。
- 验收：需求 §8.5（C2）；US-CLI-36。

### Task C2-2：内核 secret_fetch 注入
- Files：kernel 新增 connector_secrets、connector_directory/app(provider 接线)；测试。
- 要点：http 经 set_runtime_headers 运行时注入；stdio 更新触发进程重建；缺授权调用 CONNECTOR_AUTHORIZATION_MISSING；目录/日志零明文扫描断言。
- 门禁：`make kernel-test`＋`make kernel-lint`＋guardrails。
- 验收：需求 §8.5；US-CLI-36/37。

### Task C2-3：我的能力授权三态 UI＋图标统一
- Files：renderer settings/CapabilitiesPage＋新增授权弹窗；走查。
- 要点：连接器行授权三态（待授权/已授权/失效）＋授权入口；只展示键名/用途/状态/更新时间；图标兜底同源（D1）；卸载确认展示影响面。
- 门禁：`make client-check`＋guardrails＋真机走查。
- 验收：需求 §8.5；US-CLI-36/41；client-ui §5。

## 7 泳道 D：客户端市场 UI

**目标**：市场页图标统一＋详情增补＋反馈主题化＋分页（若低成本）。

### Task D-1：市场页图标/详情/反馈/分页
- Files：renderer Capabilities.tsx、theme/recipes.css、theme/tokens.css、queries/capabilities.ts；测试＋走查。
- 要点：消费 icon_key＋读取面（类型默认兜底 D1）；详情抽屉增补图标/来源/许可/版本历史/制品摘要（D10b）；反馈 App.useApp 主题化（D10c）；分页若低成本（D10d）；分类筛选/更新检测不做（另期）。
- 门禁：`make client-check`＋guardrails＋亮暗×壁纸走查。
- 验收：需求 §7.4；US-CLI-35；client-ui §6.3。

## 8 验收与门禁

- [ ] 各泳道合入前按 §3–§7 门禁亲跑（真实退出码）；红先归因。
- [ ] 合入后 main 终门：`make cloud-test`＋`make console-check`＋`make client-check`＋`make kernel-test`＋`make kernel-lint`＋`make guardrails` 全绿。
- [ ] 浏览器/真机走查：管理端三 Tab 空态/删除/编辑器文件管理/动作条/MCP 认证表单/图标上传；客户端市场图标/详情/反馈＋我的能力授权三态/卸载影响面；亮暗×壁纸。
- [ ] 跨域一致性：key_ref 映射服务端生成×内核解析共锚测试；装配下一轮生效红验（运行中安装/启用/停用不重启）；凭证零明文扫描。
- [ ] 验收报告落 docs/reports/verify-capability-market-enhancement-2026-12.md（实施期）。

## 9 执行机制建议（供负责人拍板）

- **推荐：Forge 委派＋分波 worktree 隔离**。波 1 {C1, A} 两 worktree 并行；波 2 {B, C2, D} 三 worktree 并行；波间串行合入（C1→A→B→C2→D）。理由：§2 文件域已验证互斥，worktree 隔离可缩短关键路径且避免共享文件并发写；api/catalog.ts 跨波串行追加无冲突。
- **备选：单树串行** C1→A→B→C2→D。理由：实现简单、无 worktree 合并成本；代价是关键路径拉长（五泳道顺序）。若负责人偏好稳妥或委派成员数有限，选此。
- 不自行创建 worktree/分支；隔离方式与委派成员数由负责人拍板后执行。
- 真机冒烟剔除（浏览器/真机走查在本机 dev 做）；凭据输入边界保留人工。

## 10 排除项

- 不改需求（D1–D12 已拍板）；不做超八项范围设计。
- OAuth 2.1 客户端流程、OpenAPI 导入、魔搭远程 MCP 导入、分类筛选（客户端）、更新检测、批量删除、回收站——另期。
- 本计划不写代码/SQL、不建分支/worktree、不提交（实施期授权另确认）。