# 能力市场系统化整改计划（2026-12）

> 执行方式：逐任务执行，每个任务自带测试与门禁；任务之间可按第 8 节泳道并行，但同一文件不并行改。
> 本计划只定义改动，不含实现；任何任务开工前先读第 3 节全局约束与第 5 节登记清单。
> 决策点 D1–D11 已于 2026-12-04 全部裁定（D11 为系统化审核后新增），结论见第 7 节；本计划按裁定结果收敛，**本轮无 DB 迁移变更**。

## 1. 背景与目标

### 1.1 背景

2026-12-04 对管理端「技能编辑页」与插件/技能/连接器的列表、详情、编辑链路做了代码级调研（基线 main@30d7afe），六项反馈核实结论如下：

| 反馈 | 结论 | 关键证据 |
|---|---|---|
| 1 编辑器整体样式布局 | 成立 | `SkillEditorPage.tsx` 四张独立描边卡（工具栏 L395、文件树 L500、内容 L562、底部条 L623）+ 返回入口重复（L408 与 L636）+ 保存态分散 |
| 2 Markdown 预览 | 成立 | 手写渲染器 L762-933：无表格/嵌套列表/任务列表/图片，frontmatter 不分离（`---` 渲染为 hr、键值渲染为段落） |
| 3 管理端分割式卡片 | 成立（域级模式） | `sectionCard` 命中 7 个文件；Modal 内再套描边卡＝卡中卡；市场列表栅格属合理形态，不收敛 |
| 4 摘要/描述 | 部分成立 | 机制存在；同步链路 `firstLine(skill_md)` 取到 frontmatter 分隔符，summary 落库为 `---`（`CapabilitySyncService.java` L237 + L623）；手动 MCP 注册无描述输入、服务端硬编码摘要（`McpImportService.java` L500） |
| 5 查看详情 | 成立，客户端已安装最严重 | 管理端抽屉无内容预览；客户端市场详情无内容；已安装详情仅「版本 + 来源」两行（`CapabilitiesPage.tsx` L301-313），且内核安装视图不返回 display_name/summary（`installer_api.py` L86-109） |
| 6 查看/编辑流程 | 成立 | 编辑器路由仅创建流程可入（`CapabilityCreateChooser.tsx` L243/L260），卡片与抽屉均无编辑入口；连接器「编辑连接」只在卡片（`CapabilityCards.tsx` L126），抽屉 footer 无 |

调研中另发现一项未列入反馈的真缺口：官方 AgentScope 2.0.12 `LocalSkillLoader`（`uwork-client/backend/.venv/lib/python3.12/site-packages/agentscope/skill/_local_loader.py` L71-80）要求 frontmatter 同时含 `name` 与 `description`，缺任一即 warning 并跳过该技能；而服务端发布闸只校验 name（`SkillDraftService.java` L333-334）。因此「无 description 的技能」可发布成功，却在客户端装配时被静默跳过。本轮按 D4 裁定补齐该闸。

### 1.2 目标

1. 技能从创建到再次编辑的闭环打通（任意时刻可从卡片/详情回到编辑器）。
2. 三类能力的摘要与内容在管理端与客户端详情中可见；摘要在能力包清单中有统一真源。
3. 技能编辑器收敛为单一工作面，Markdown 预览达到可用水平（表格、嵌套列表、frontmatter 分离）。
4. 技能 description 成为发布必填，与官方 loader 判据一致；同步链路不再产生 `---` 摘要，缺描述条目拒入库。

### 1.3 架构取向

- 官方/成熟能力优先：Markdown 渲染用成熟库，不扩充自研解析器；技能必填判据对齐官方 loader；内核读安装实体复用 `capability_references.py` 已验证的「读清单 + 与安装记录互校」模式。
- 内容读取走固定入口文件（skill→`SKILL.md`、connector→`connector.json`、plugin→`plugin.json`），不开放任意路径读取面（D3）。
- **分层元数据 + 制品不可变 + 内容本地优先**（D11，参照 AgentCore/Workdeck 源码调研后裁定，取证见第 10.1 节）：
  - 制品一律不重打包、不改写（插件 zip 原样透传，与 AgentCore `PluginUploadService` 同口径）；描述补录仅写 DB。
  - 清单 `capability.json` 的可选 `summary` 是**作者声明面**（三类统一登记，D9）：服务端组包的 skill/connector 写入，插件随包作者；主要服务 custom/本机能力的本地展示。
  - 展示元数据分层取数：市场能力以云端 DB 为准（运营可编辑，制品内值会过时），客户端用既有 market 查询按 capability_id 合并覆盖；custom 能力以本地清单为准；云端不可达时回退本地值，读路径不失败。
  - 已安装内容一律读本地（制品不可变 ⇒ 本地内容≡云端内容），一条路径、离线可用；市场页安装前预览走云端内容端点。
- 接口与契约变更先登记 `docs/design/software-design.md` 再实现；本轮不动库表，不新增迁移。
- 视觉收敛只动能力域页面与弹窗，不动市场列表栅格形态，不改其他管理端域。

## 2. 范围与不做项

### 2.1 范围

- 管理端：`uwork-console/src/domains/platform/capability/*`、`uwork-console/src/domains/platform/catalog/*`、`uwork-console/src/api/catalog.ts`、`uwork-console/src/theme/market.css`。
- 服务端：`uwork-server/src/main/java/com/uwork/server/catalog/**`（无迁移）。
- 客户端前端：`uwork-client/frontend/src/renderer/src/pages/Capabilities.tsx`、`pages/settings/CapabilitiesPage.tsx`、`queries/capabilities.ts`、`src/preload/index.ts`、`src/main/capabilities.ts`。
- 客户端内核：`uwork-client/backend/uwork_kernel/installer_api.py` 及新增详情读取模块。

### 2.2 不做项

- **不做版本变更说明（changelog）落库与展示**（D2 裁定：变更说明不需要让用户知道）；发布入参 changelog 继续只写审计事件，版本表不加列，两端版本视图不加字段。
- **不做存量 `summary='---'` 修复作业与备份表**（D10 裁定：存量由用户自行清理）；判定口径见第 6 节，仅供手工清理参考。
- **不重打包任何制品**（D11）：插件 zip 原样透传，描述补录仅写 DB；不为注入 summary 改写已上传/已发布制品字节。
- 不做插件在线内容编辑：制品不可变是既定设计，插件内容变更仍走「上传新版本」，本轮只补入口解释与内容预览。
- 不做客户端能力编辑：客户端为消费端，编辑能力属管理端职责。
- 不收敛市场列表页的卡片栅格（`CapabilityPanel.tsx` + `market.css` 的 `mk-grid`/`mk-card`）。
- 不改 OpenAPI 导入（当前禁用，`CapabilityCreateChooser.tsx` L140-147）与 SkillHub 连接器导入（上游缺字段，禁用）。
- 不改组织授权、计费、装配、监控等相邻域；不触碰工作树中并行泳道的未提交改动（聊天/装配监控）。
- 不新增接口契约层与平行 mock 夹具（ADR-022）。

## 3. 全局约束（每个任务隐含）

- 文档与代码注释一律中文；禁用词清单见 `docs/design/glossary.md` A.5。
- 表、字段、状态机、接口、错误码唯一登记在 `docs/design/software-design.md`：新增先登记再实现。
- 本轮不新增 Flyway 迁移；当前最大版本 `V16__capability_external_icon.sql` 保持不变，已应用迁移不修改。
- 错误体统一 RFC 9457；成功响应直接返回资源 JSON，无包装。
- 渲染层禁止导入 electron，须经 preload 暴露的 API（GUARDRAIL-14）；内核禁止导入 `agentscope.*._*` 私有模块、禁止 monkeypatch。
- 隐私上限：云端审计与运营报表不含会话正文、提示词或文件正文；本轮新增的内容读取端点只回制品内公开内容，不回会话数据。
- 门禁命令（以 `Makefile` 为真源）：
  - 管理端：`make console-check`（`cd uwork-console && pnpm typecheck && pnpm test`），提交前另跑 `pnpm build`。
  - 客户端：`make client-check`（`cd uwork-client/frontend && pnpm typecheck && pnpm test`）。
  - 内核：`make kernel-test`、`make kernel-lint`（ruff + mypy strict，覆盖 `uwork_kernel`）。
  - 云端：`make cloud-test`。
  - 全仓：`make guardrails`（禁用词/文档链接/依赖方向/内核预算门）。
- 计划中的代码块只给接口形状与端点契约，实现细节由执行者按仓内现有模式落地；不在计划里预写实现代码。
- 提交前须取得用户授权；不擅自 commit/push。

## 4. 整改分组与任务

### P0 流程断裂与规范闸

#### T0-1 技能编辑器回入口

- **优先级**：P0
- **目标**：任意已存在技能都能从卡片与详情抽屉进入在线编辑器。
- **现状与根因**：路由 `/ops/capability-market/skills/:id/edit` 存在（`uwork-console/src/App.tsx` L79），但全仓仅 `CapabilityCreateChooser.tsx` L243（空白创建）与 L260（导入）跳转；`CapabilityCards.tsx` L121-154 动作区与 `CapabilityDetailDrawer.tsx` L60-69 footer 均无编辑入口。创建后离开页面即无法回编辑器。
- **改动点（前端）**：
  - `CapabilityCreateChooser.tsx`：把 `skillEditorPath`（L41-43）提取为可复用导出，供卡片与抽屉引用。
  - `CapabilityCards.tsx`：技能卡动作区新增「编辑」（`kind === 'skill'` 时渲染），与既有「编辑连接」（连接器）同位同层级。
  - `CapabilityDetailDrawer.tsx`：footer 新增技能「编辑」；连接器补「编辑连接」（复用 `ConnectorEditModal`，与卡片一致）。
  - 外部同步成功后不跳转（D7），`ExternalMarketModal.tsx` 不改。
- **依赖**：无。
- **验收标准**：
  1. 技能卡与详情抽屉均可见「编辑」，点击进入编辑器且 `id` 正确。
  2. published 且无草稿时进入编辑器，落到既有 revert 引导（`SkillEditorPage.tsx` L476-488），不出现空白编辑区。
  3. retired 技能入口禁用并说明原因（对齐编辑器 L490-492 的口径）。
  4. 连接器从抽屉可打开「编辑连接」，保存后列表刷新。
- **测试与门禁**：`uwork-console/src/domains/platform/capability/__tests__/CapabilityCards.test.tsx`、`CapabilityFlows.test.tsx` 补入口断言；`make console-check`、`make guardrails`。
- **风险与回滚**：纯前端入口新增，不改接口；回滚＝还原三个组件文件。
- **预估人日**：0.5

#### T0-2 同步摘要取值修复与缺描述拒入库

- **优先级**：P0
- **目标**：SkillHub/魔搭同步技能的 summary 取 frontmatter `description`；缺 description 的条目拒入库。
- **现状与根因**：`CapabilitySyncService.java` L237 `resolvedSummary = pkg.skill_md() == null ? "" : firstLine(pkg.skill_md())`；`firstLine`（L623-631）取首个非空行并剥标题符，SKILL.md 首行是 frontmatter 分隔符 `---`，故 summary 恒为 `---`。重复同步走 `refreshKnownItem`，按既定口径不覆盖运营维护的展示字段，坏值长期残留。
- **改动点（服务端）**：
  - `CapabilitySyncService.syncItem`：改用同包已存在的 `SkillDraftService.parseFrontmatter`（`SkillDraftService.java` L679，package-private static，返回 `Frontmatter(hasFrontmatter, name, displayName, description)`）取 `description` 作为 summary。
  - 缺 frontmatter 或缺 description：按 D4 拒入库，复用既有错误码 `CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED`（登记语义须扩展注明「含技能缺 description」，见第 5 节 C5），detail 写明「SKILL.md 缺 description」；批量同步沿用 `sync`（L128-159）既有逐条结果汇总口径（succeeded/partial/failed），单条不合规不中断整批。
  - **闸只作用于首次同步**：已存在能力在 `syncItem` L219 提前走 `refreshKnownItem`，不经过摘要解析，不受本闸影响（refresh 不覆盖展示字段的既有口径不变）。
  - 删除 `firstLine` 的摘要取值路径（D4）；若该方法无其他调用点则一并删除，有则保留原用途。
  - 同步事务内 `updateCapabilityInfo`（L269-271）沿用新值，分类回写口径不变；`refreshKnownItem` 不覆盖展示字段的口径不变。
- **依赖**：第 5 节登记 C5（同步拒入库判据）。
- **验收标准**：
  1. 带 frontmatter `description` 的同步技能，summary 等于该 description。
  2. 缺 description 的条目不入库，同步结果中可见该条目的拒绝原因；同批其他合规条目正常入库。
  3. 已存在能力的重复同步行为不变（不覆盖运营维护字段）。
  4. 同步接口响应结构与审计事件字段不变。
- **测试与门禁**：云端能力域单测/IT 补四例（带 description、缺 description、批量混合、重复同步）；`make cloud-test`、`make guardrails`。
- **风险与回滚**：只影响同步写入路径；回滚＝还原 `CapabilitySyncService.java`。收紧判据可能使部分上游条目不再可同步，属预期行为，需在同步结果里如实披露。
- **预估人日**：0.5

#### T0-3 技能发布闸补 description 必填

- **优先级**：P0
- **目标**：发布闸与官方 loader 判据一致，杜绝「能发布却装配不到」的技能。
- **现状与根因**：`SkillDraftService.publish` L333-334 只校验 `fm.hasFrontmatter()` 与 `fm.name()`；官方 `LocalSkillLoader`（`_local_loader.py` L71-80）要求 name 与 description 同时存在，缺则跳过技能。判据不一致导致无描述技能可发布、客户端装配静默缺失。
- **改动点（服务端 + 前端提示）**：
  - `SkillDraftService.publish`：校验条件补 `fm.description()` 非空白，失败复用 `CAPABILITY_SKILL_MD_INVALID`，detail 改为「SKILL.md 缺 frontmatter 或 name/description 缺失」。
  - 空白创建模板：`placeholderSkillMd(display, summary)`（L660-673）仅在 summary 非空时写 description 行，而空白创建时 `createDraft` 传入 summary=null（L106）→ 现模板**没有 description**。须改为生成**非空占位文本**（如「请补充本技能的用途说明」），否则新闸下空白创建直接发布必被拦。
  - 管理端编辑器发布失败提示沿用既有错误展示（`SkillEditorPage.tsx` 发布 Modal L703-736），不新增 UI；导入弹窗 `SkillImportModal.tsx` 的 frontmatter 预览可提示缺 description（可选，不阻塞）。
  - 不改 `parseFrontmatter` 解析逻辑本身。
- **依赖**：第 5 节登记 C4（发布必填判据）。
- **验收标准**：
  1. SKILL.md 缺 description 时发布被拒，错误码 `CAPABILITY_SKILL_MD_INVALID`，草稿保留可继续编辑。
  2. 补齐 description 后同版本可重试发布成功（沿用既有「发布失败回收草稿版本行」口径）。
  3. 空白创建的技能模板含**非空** description 占位文本，直接发布可通过校验。
  4. 既有发布链路（SemVer 严格递增、扫描、签名、清草稿）不回归。
- **测试与门禁**：云端发布单测补「缺 description 拒绝」「补齐后重试成功」两例；`make cloud-test`、`make guardrails`。
- **风险与回滚**：存量无描述技能下次发布会被拦，需先补描述（预期行为，需在发布提示中可读）；回滚＝还原校验条件。
- **预估人日**：0.5

### P1 详情能力

#### T1-1 服务端版本入口内容读端点（管理端 + 消费面）

- **优先级**：P1
- **目标**：为详情页提供「读某版本入口文件内容」的最小读取面。
- **现状与根因**：管理端详情抽屉与客户端市场详情都拿不到内容。`capability_json` 只含身份字段（`CapabilityPackageBuilder.baseManifest` L88-110），不含正文、连接配置或组件清单；服务端只有草稿读（`CapabilitySkillDraftController` L60/L65）与 archive zip 下载（`CapabilityMarketController` L72-103）。
- **改动点（服务端 + 接口）**：
  - 管理端：`GET /api/v1/admin/capabilities/{id}/versions/{v}/content`（基路径 `/api/v1/admin`，`CapabilityAdminController` L31）。
  - 消费面：`GET /api/v1/capabilities/{id}/versions/{v}/content`（基路径 `/api/v1/capabilities`，`CapabilityMarketController` L28；仅 `published` 能力与版本，复用 `requirePublished` L105-110 与 `findVersion` L370 的过滤口径）。
  - 读取方式：`ArtifactStore.resolve(row.archiveUrl())`（`CapabilityMarketController` L84 已有同款用法）→ 打开 zip → 只读固定入口文件（skill→`SKILL.md`、connector→`connector.json`、plugin→`plugin.json`；以 `ArtifactScanner.ENTRY_FILES` 为准）。
  - 响应字段：`capability_id`、`version`、`kind`、`entry_file`、`content`、`size`、`truncated`（超上限时截断并置 true）。
  - 约束：单文件大小上限建议 256KB，超限截断；不接受 `path` 参数，不开放任意条目读取（D3）；连接器内容本就只含键名与 `key_ref`，无密钥值。
  - 错误码：能力/版本不存在或未发布复用 `CAPABILITY_NOT_FOUND`；入口文件缺失复用 `CAPABILITY_MANIFEST_MISSING`；不新增错误码。
  - 鉴权口径：管理端端点自动受 `AdminAuthInterceptor` 保护（`/api/v1/admin/**`，identity/account/controller/AdminAuthInterceptor.java L50-53，仅平台运营）；消费面端点**公开**，与市场 list/detail 同口径（内容为公开制品材料，非会话数据；archive 下载仍维持登录态不变）。
- **依赖**：第 5 节登记 C1、C2。
- **验收标准**：
  1. 三类能力各返回对应入口文件内容；未发布版本在消费面 404（RFC 9457 体）。
  2. 超上限文件返回 `truncated=true` 且内容为前缀，不抛 500。
  3. 制品文件缺失时返回既有「制品文件缺失」口径，不泄露服务器路径。
  4. 响应不含会话正文、提示词或任何凭证值。
- **测试与门禁**：云端单测覆盖三类 kind、截断、未发布、制品缺失；`make cloud-test`、`make guardrails`。
- **风险与回滚**：新增只读端点，不改既有契约；回滚＝移除端点与前端调用。
- **预估人日**：1.5

#### T1-2 能力包清单可选 summary（作者声明面）

- **优先级**：P1
- **目标**：三类能力的清单契约统一登记可选 `summary`，服务端组包类型写入，为 custom/本机能力提供本地摘要声明位（D1/D9/D11）。
- **现状与根因**：`CapabilityPackageBuilder.baseManifest`（L88-110）只写 capability_id/kind/version/display_name/icon_key/source/permissions，无摘要；已安装的插件/连接器本地没有摘要来源。插件制品是上传 zip 原样透传（`PluginUploadService` staging→confirm→`uploadBytes`，L109/L246），服务端不组包，**不存在给插件注入 summary 的组包落点，也不做重打包**（D11）。
- **改动点（服务端 + 契约 + 内核）**：
  - 契约登记：`capability.json` 新增可选 `summary`（字符串，长度上限与 DB `summary` 列口径一致），三类统一；登记 `docs/design/software-design.md` §3.17 能力包契约，注明「作者声明面：市场能力展示以云端 DB 为准，本字段服务 custom/本机能力与离线回退」。
  - `CapabilityPackageBuilder`：`baseManifest` 增 `summary` 入参（空白不写该键）；解析在调用方，构建器只接收值。四个调用点逐一补传：
    - `SkillDraftService.publish` L362：传 `fm.description()`；
    - `CapabilitySyncService.syncItem` L255（首次同步）：传 T0-2 解析出的 description；
    - `CapabilitySyncService.refreshKnownItem` L356（重复同步重建制品）：传**既有 DB summary**（refresh 不覆盖展示字段，制品重建须沿用运营维护值）；
    - `McpImportService` L492：传注册/编辑描述（T3-1 落地后为真实值，之前为 DB 现值）。
  - 插件路径不改制品：包作者写了 `summary` 则随包保留，没写则本地无摘要（市场插件由客户端合并云端 DB 值补齐，见 T1-5）。
  - `ArtifactScanner.parseCapabilityJson`（L255-267）已容忍未知字段，无需改扫描器；若登记时决定对 summary 做长度校验，则在此补一条并复用 `CAPABILITY_MANIFEST_INVALID`。
  - 内核：`installer_guard.CapabilityManifest`（L75-83）如需消费 summary 则同步扩字段；读取侧统一走 T1-4 的清单读取路径。
  - 回退口径：制品无 `summary` 时，技能读安装目录 `SKILL.md` frontmatter description，插件/连接器留空。
- **依赖**：第 5 节登记 C3；T0-2（同步 description 解析）。
- **验收标准**：
  1. 新发布的技能/连接器制品，其 `capability.json` 含与写入值一致的 `summary`；重复同步重建的制品沿用既有 DB summary。
  2. 插件制品字节与上传原件一致（不重打包）；包作者声明的 summary 原样保留。
  3. 摘要为空时清单不写该键，扫描与安装不报错。
  4. 旧制品（无 summary）安装后仍可按回退口径显示技能摘要，插件/连接器本地留空。
  5. 制品结构校验、签名、安装链路不回归。
- **测试与门禁**：云端组包单测（skill/connector 各一、空摘要、refresh 沿用 DB 值）；插件透传字节不变断言；内核安装单测补旧制品回退；`make cloud-test`、`make kernel-test`、`make kernel-lint`、`make guardrails`。
- **风险与回滚**：新增可选字段，向后兼容；回滚＝构建器停写该键（已发布制品保留字段，读取侧忽略即可）。
- **预估人日**：1

#### T1-3 管理端详情抽屉内容预览

- **优先级**：P1
- **目标**：管理端详情抽屉能看到能力内容，而不只有元数据与版本表。
- **现状与根因**：`CapabilityDetailDrawer.tsx` L76-110 只有 Descriptions，L112-139 只有版本表；无内容区。
- **改动点（前端）**：
  - `CapabilityDetailDrawer.tsx`：新增内容区，按 kind 分呈现——技能渲染 SKILL.md（复用 T2-1 的渲染组件；T2-1 未完成时先以纯文本 `<pre>` 呈现，不阻塞本任务）、连接器展示连接配置与凭证键清单（键名/用途/是否必填/是否密钥）、插件展示组件清单（`plugin.json` 声明）。
  - 版本表新增「内容预览」入口或默认展示当前发布版本内容；版本切换可预览该版本。
  - `uwork-console/src/api/catalog.ts`：新增 `readVersionContent(capabilityId, version)` 封装。
  - 版本表不加 changelog 列（D2）。
- **依赖**：T1-1；技能正文富文本渲染依赖 T2-1（可降级为纯文本先交付）。
- **验收标准**：
  1. 三类能力抽屉均可见内容区，内容与该版本制品一致。
  2. 无内容/读取失败时有明确空态与重试，不白屏。
  3. 连接器内容不出现任何凭证值（只有键名与 `key_ref`）。
- **测试与门禁**：`__tests__/CapabilityFlows.test.tsx` 补内容区渲染与失败态断言；`make console-check`、`make guardrails`。
- **风险与回滚**：前端增量；回滚＝还原抽屉与 api 封装。
- **预估人日**：1.5

#### T1-4 内核已安装视图补展示名与摘要

- **优先级**：P1
- **目标**：客户端「我的能力」列表与详情显示真实名称与摘要，不再以随机 ID 兜底。
- **现状与根因**：`installer_api.list_installed_view`（L86-109）只回 capability_id/kind/version/origin/status/directory/sha/conflict/links/references/installed_at；`GET /v1/capabilities`（L219-225）只补 `enabled`。前端标题 `row.display_name ?? row.capability_id`（`CapabilitiesPage.tsx` L237）因此退化为 12 位随机 ID（取证截图 `docs/test-evidence/assembly-rv-b-06-settings-installed.png`）。
- **改动点（内核）**：
  - 复用 `capability_references.py` L129-178 已验证模式：读安装目录 `capability.json`、与安装记录（capability_id/kind/version）互校，不一致按不可用处理，不静默返回脏值。
  - `list_installed_view` 增 `display_name`（取清单 `display_name`，缺失回退 `capability_id`）。
  - 增 `summary`：优先取清单 `summary`（T1-2）；缺失时技能回退读 `SKILL.md` frontmatter description，插件/连接器留空。
  - 读盘失败不阻断列表：字段缺省并保留 `conflict`/状态语义，不抛错（fail-closed 只限执行边界，读路径不失败）。
  - mypy strict 覆盖：新增函数须完整类型标注。
- **依赖**：T1-2（清单 summary 字段）；旧制品回退口径不依赖 T1-2 完成。
- **验收标准**：
  1. 已安装三类能力的标题为清单 display_name，不再是随机 ID。
  2. 新制品摘要取清单 summary；旧制品技能摘要取 frontmatter description；清单与安装记录不一致时该行按既有不可用口径处理。
  3. 安装目录缺失/损坏时列表仍可渲染，不抛 500。
  4. 现有 `test_installer_core.py`（L434/451/469）与 `test_custom_capability.py`（L334）断言不回归。
- **测试与门禁**：内核单测补 display_name/summary、清单不一致、目录缺失、旧制品回退四例；`make kernel-test`、`make kernel-lint`、`make guardrails`。
- **风险与回滚**：读路径增强，不改安装/卸载状态机；回滚＝还原 `installer_api.py` 与新增读取模块。
- **预估人日**：1

#### T1-5 客户端已安装详情重做

- **优先级**：P1
- **目标**：已安装详情从「版本 + 来源」两行升级为可用详情（摘要、内容全文、连接器凭证键态、插件组件）。
- **现状与根因**：`CapabilitiesPage.tsx` L301-313 的 `DetailDrawer` 只渲染两行文本；preload 能力桥（`src/preload/index.ts` L116-139）无内容读取能力；主进程 `src/main/capabilities.ts` L50-173 无对应 IPC。
- **改动点（内核 + 前端）**：
  - 内核新增 `GET /v1/capabilities/{id}/detail`（沿用 `installer_api.py` 现有路由工厂与票据鉴权口径）：返回 display_name、summary、version、origin、installed_at、入口文件内容（固定入口文件 + 大小上限 + 截断标记）、连接器凭证键态（键名/用途/是否已配置，不含值）、插件组件清单。**内容一律读本地安装目录**（制品不可变 ⇒ 本地内容≡云端内容），不依赖云端可达。
  - 前端：`preload/index.ts` 增 `capabilities.detail`；`src/main/capabilities.ts` 增 `capabilities:detail` IPC（经 `kernelTicketJson`）；`queries/capabilities.ts` 增 `useInstalledCapabilityDetail`；`CapabilitiesPage.tsx` 详情抽屉重做（摘要区 + 内容区 + 事实列表）。
  - **展示元数据分层合并**（D11）：`origin` 为市场来源的行，用既有 `useCapabilityMarket` 缓存按 capability_id 合并云端 display_name/summary 覆盖本地值（运营编辑优先）；custom 行用本地清单值；云端不可达/未命中时回退本地值，不报错不白屏。列表行同口径合并。
  - 内容渲染复用客户端已有 `@ant-design/x-markdown` 2.10.0（聊天在用），技能正文按 Markdown 全文渲染（D6）；连接器/插件以结构化列表呈现。
- **依赖**：T1-4（列表字段）；T1-2（清单 summary 声明面，可先走回退口径）。
- **验收标准**：
  1. 三类已安装能力详情均显示名称、摘要、版本、来源与内容区。
  2. 市场来源行展示云端运营维护值；custom 行展示本地清单值；断网/云端不可达时详情仍完整渲染（本地回退）。
  3. 技能详情展示 SKILL.md 全文，超上限有「已截断」提示。
  4. 连接器详情只显示键名与配置状态，不显示任何凭证值。
  5. 内容读取失败时详情显示错误与重试，不影响列表。
  6. 渲染层无 electron 导入（GUARDRAIL-14 通过）。
- **测试与门禁**：内核详情端点单测；客户端组件测试（`pages/settings/__tests__/` 下新增或扩展现有文件）；`make kernel-test`、`make kernel-lint`、`make client-check`、`make guardrails`。
- **风险与回滚**：新增端点与桥；回滚＝移除端点、IPC、preload 暴露与抽屉内容区。
- **预估人日**：2

#### T1-6 客户端市场详情内容预览

- **优先级**：P1
- **目标**：客户端市场详情在安装前可看到能力内容。
- **现状与根因**：`Capabilities.tsx` L268-334 详情只有元数据与版本历史；市场面 `capability_json` 无内容（见 T1-1）。
- **改动点（前端）**：复用 T1-1 消费面端点；`queries/capabilities.ts` 增 `useCapabilityVersionContent`；详情抽屉加内容区（XMarkdown 渲染技能全文，连接器/插件结构化呈现）；保留既有元数据与版本历史，不加 changelog（D2）。
- **依赖**：T1-1（消费面端点）。
- **验收标准**：
  1. 市场详情可见内容区，内容与所选版本一致。
  2. 未发布/无版本时显示空态，不报错。
  3. 截断内容有明显「已截断」提示。
- **测试与门禁**：`pages/__tests__/` 下扩展市场详情用例；`make client-check`、`make guardrails`。
- **风险与回滚**：前端增量；回滚＝移除内容区与查询。
- **预估人日**：1

### P2 编辑器与 Markdown

#### T2-1 Markdown 预览换成熟渲染 + frontmatter 元信息卡

- **优先级**：P2
- **目标**：编辑器预览支持表格、嵌套列表、任务列表、图片、斜体等常用语法，frontmatter 从正文中分离。
- **现状与根因**：`SkillEditorPage.tsx` L762-933 为手写极简渲染器（为不注入 HTML 而自研），能力缺口明显；frontmatter 未分离，`---` 变 hr、键值变段落。console 无 Markdown 渲染依赖（`package.json` 仅有 `@monaco-editor/react`）。导入弹窗已有 frontmatter 解析（`skillParser.ts` L32-125）但编辑器未复用。
- **改动点（前端）**：
  - 引入 `react-markdown` + `remark-gfm`（React 节点渲染，不注入 HTML，与现有安全口径一致）；依赖版本以安装时官方稳定版为准，写入 `uwork-console/package.json` 并过依赖方向门。
  - 预览组件改为「frontmatter 元信息卡 + 正文渲染」：frontmatter 用 `parseFrontmatterBlocks`（`skillParser.ts` L32-97）分离，元信息卡展示 name/description 等顶层字段；正文交给成熟渲染器。
  - 代码块样式沿用 market token（`--mk-*`），不硬编码色值；链接仅放行 http(s)/站内路径（沿用 L917 既有口径）。
  - 保留「不注入 HTML」约束：禁用 `rehype-raw` 一类插件。
- **依赖**：无（T1-3 的技能正文渲染可复用本任务产物）。
- **验收标准**：
  1. 含表格、嵌套列表、任务列表、图片、斜体的 SKILL.md 预览正确。
  2. frontmatter 不再以 hr + 段落形式混入正文，元信息卡字段正确。
  3. 原文 HTML 一律按文本展示，不执行不注入。
  4. 编辑/预览切换与脏标记行为不变（`dirty` L188、切换确认 L217-230）。
- **测试与门禁**：`__tests__/SkillEditorPage.test.tsx` 补表格/frontmatter/HTML 转义三例；`make console-check`、提交前 `pnpm build`、`make guardrails`。
- **风险与回滚**：新增依赖与渲染行为变化；回滚＝还原组件并移除依赖（注意 `pnpm-lock.yaml` 同步）。
- **预估人日**：1

#### T2-2 编辑器单工作面收敛

- **优先级**：P2
- **目标**：编辑器从「四张独立卡」收敛为单一工作台容器。
- **现状与根因**：工具栏卡（L395-463）、文件树卡（L500-561，固定 `controlHeightLG * 6`＝240px）、内容卡（L562-618）、底部操作条卡（L623-659）各自带 r14 描边与外边距；返回入口重复（L408 箭头 + L636 按钮）；保存态文案在顶栏（L432-439）、发布提示在底栏（L639-641）。
- **改动点（前端）**：
  - 页面改为单一容器：顶栏（无独立卡面）＋ 主体（文件树与编辑区之间用内部竖分隔，不再各自描边）＋ 底部操作区并入容器。
  - 删除重复返回入口，保留一处；保存态与发布提示合并到同一状态位（顶栏状态胶囊或底栏左侧，二选一，全页唯一）。
  - 文件树宽度可拖拽（可选，若做需保证最小/最大宽与无障碍键盘可达）。
  - 样式仍走 `market.css` 变量，不新增硬编码色值；不改市场列表页。
- **依赖**：在 T2-1 之后做（同文件，避免并行冲突）。
- **验收标准**：
  1. 页面只有一个带描边的容器面，内部以分隔线分区。
  2. 返回入口唯一；保存/发布状态提示唯一且位置固定。
  3. 文件树、编辑器、底部操作条在常见宽度（含 1280 与 1440）下不换行错位。
  4. 既有功能不回归：文件新建/上传/删除、保存、revert、发布二次确认（`ConfirmChange` L738-756）。
- **测试与门禁**：`__tests__/SkillEditorPage.test.tsx` 现有断言全绿并补布局结构断言；`make console-check`、提交前 `pnpm build`、`make guardrails`。
- **风险与回滚**：纯布局改动但触及整页结构；回滚＝还原 `SkillEditorPage.tsx` 与相关样式。
- **预估人日**：1.5

### P3 描述入口与表单收敛

#### T3-1 手动 MCP 注册补描述字段

- **优先级**：P3
- **目标**：手动注册的连接器有真实描述，不再是硬编码占位摘要。
- **现状与根因**：`McpRegisterModal.tsx` 无 summary/description 字段（只有 display_name L465-472、配置、分类、图标）；服务端 `McpImportService.doImportManual` L437-438 调 `registerConnector` 时不传摘要，`CapabilityDO` 构造处 L500 硬编码 `"MCP 连接器（" + mcp_type + "）"`。
- **改动点（前端 + 服务端）**：
  - 前端：注册表单增可选「描述」字段（`Input.TextArea`，`maxLength` 与 `EditInfoModal` L155-161 的 1000 口径一致），随注册请求提交。
  - 服务端：`doImportManual` 读取 `summary`（空白→`null`），透传至 `registerConnector` 并写入 `CapabilityDO`；删除硬编码占位文案（D8）。
  - 该值同时作为 T1-2 连接器组包时的清单 `summary` 来源。
  - 错误码与响应结构不变；接口 body 新增可选字段须先登记（第 5 节 C6）。
- **依赖**：第 5 节登记 C6。
- **验收标准**：
  1. 注册时填写的描述落库，卡片与详情可见。
  2. 留空时 summary 为 `null`，卡片显示「暂无摘要」，不再出现硬编码占位。
  3. 既有注册校验（stdio/http、凭证键、分类、幂等键）不回归。
- **测试与门禁**：云端 `doImportManual` 单测（带/不带描述）；前端注册弹窗组件测试；`make cloud-test`、`make console-check`、`make guardrails`。
- **风险与回滚**：新增可选字段，向后兼容；回滚＝还原两处。
- **预估人日**：0.5

#### T3-2 插件上传描述预填

- **优先级**：P3
- **目标**：插件上传时若清单带描述则预填，减少手填，并写入制品清单 summary。
- **现状与根因**：`PluginUploadService` 只从清单读 capability_id/version/display_name（L97/L148-150），summary 仅取手填（L173/L178）；`PluginUploadModal.tsx` L120 只回显既有能力 summary。
- **改动点（服务端 + 前端）**：暂存阶段解析清单中的 `summary`（T1-2 已登记为契约字段，包作者声明）作为默认值回传前端预填；清单无该字段时行为不变；确认发布时该值**仅写 DB summary，制品原样透传不改写**（D11）。清单字段校验面已容忍未知字段（`ArtifactScanner.parseCapabilityJson` L255-267），无需改扫描器。
- **依赖**：T1-2（清单 summary 契约）。
- **验收标准**：
  1. 清单带 summary 时上传弹窗描述框预填该值，可改。
  2. 清单无该字段时行为与现状一致。
  3. 不影响既有插件上传/确认链路与唯一性校验。
- **测试与门禁**：云端暂存阶段单测；`make cloud-test`、`make console-check`、`make guardrails`。
- **风险与回滚**：只增默认值来源；回滚＝还原解析与预填。
- **预估人日**：0.5

#### T3-3 表单弹窗去卡中卡

- **优先级**：P3
- **目标**：能力域弹窗内部不再套描边分区卡。
- **现状与根因**：`sectionCard` 模式命中 7 个文件（SkillEditorPage、EditInfoModal、ConnectorEditModal、McpRegisterModal、SkillImportModal、ExternalMarketModal、ModelscopeMcpImportModal）；弹窗本身已是卡面，内部再套 r14 描边卡形成卡中卡。
- **改动点（前端）**：上述弹窗内部分组改为「组标题 + 间距」形态（沿用 `--mk-text-tertiary` 组标题样式），移除内层描边与圆角；`EditInfoModal.tsx` L21-29 的 `sectionCard` 与其余文件的同类定义一并收敛（编辑器页已在 T2-2 处理）。不改弹窗外壳（`--mk-bg-elevated` + 描边）与底部操作条。
- **依赖**：T2-2（避免与编辑器页同时改 `sectionCard` 定义）。
- **验收标准**：
  1. 7 处弹窗内部无描边分区卡，视觉层级靠标题与间距。
  2. 表单校验、提交、取消、加载态行为不变。
  3. 亮/暗主题下对比度不下降（沿用既有 token，不新造色值）。
- **测试与门禁**：现有弹窗组件测试全绿；`make console-check`、提交前 `pnpm build`、`make guardrails`。
- **风险与回滚**：纯视觉；回滚＝还原 7 个文件的分组容器。
- **预估人日**：1

## 5. 接口与契约变更清单（须先登记 `docs/design/software-design.md` 再实现）

| 编号 | 类型 | 内容 | 登记位置 | 关联任务 |
|---|---|---|---|---|
| C1 | 接口（新增） | `GET /api/v1/admin/capabilities/{id}/versions/{v}/content`：返回 `capability_id/version/kind/entry_file/content/size/truncated` | §3.17 能力域接口表 + §4 错误码（复用 `CAPABILITY_NOT_FOUND`、`CAPABILITY_MANIFEST_MISSING`） | T1-1、T1-3 |
| C2 | 接口（新增） | `GET /api/v1/capabilities/{id}/versions/{v}/content`：同上，仅 `published` | §3.17 + §4 | T1-1、T1-6 |
| C3 | 能力包契约（字段新增） | `capability.json` 新增可选 `summary`（三类统一，**作者声明面**：市场能力展示以云端 DB 为准，本字段服务 custom/本机能力与离线回退）；skill/connector 组包写入（4 调用点），插件透传不注入 | §3.17 能力包唯一契约 | T1-2、T1-4、T3-2 |
| C4 | 校验判据（收紧） | 技能发布必填 frontmatter `description`（与官方 `LocalSkillLoader` 同判据），复用 `CAPABILITY_SKILL_MD_INVALID`；空白创建模板生成非空 description 占位 | §3.17 技能草稿发布口径 + §4 | T0-3 |
| C5 | 校验判据（收紧） | 外部同步**首次入库**条目缺 `description` 拒绝，复用 `CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED`（登记语义扩展注明「含技能缺 description」）；批量逐条计入结果；refresh 路径不受影响 | §3.17 外部同步口径 + §4 | T0-2 |
| C6 | 接口（字段新增） | `POST /api/v1/admin/capabilities/import/mcp` body 增可选 `summary`（空白→null，删除硬编码占位） | §3.17 该端点行（现有登记已含 categories/auth_type/icon_key，追加 summary） | T3-1 |
| C7 | 内核接口（新增） | `GET /v1/capabilities/{id}/detail`：已安装详情（名称/摘要/入口内容/凭证键态/组件） | `docs/design/client.md` 内核端点登记 | T1-5 |
| C8 | 内核视图（字段新增） | `GET /v1/capabilities` 行增 `display_name`、`summary` | `docs/design/client.md` | T1-4 |
| C9 | 客户端桥（新增） | preload `capabilities.detail` + 主进程 `capabilities:detail` IPC | 客户端桥登记处（沿用现有能力桥登记口径） | T1-5 |

**本轮无表结构变更、无新增 Flyway 迁移**：changelog 不入库（D2）、存量修复备份表不做（D10）；`summary` 列已存在，清单 summary 存于既有 `manifest` JSON 列内。当前最大迁移 `V16` 保持不变。

登记纪律：先改设计文档、评审通过，再写代码；错误码全部复用既有码，不新增。

## 6. 存量数据处置（本轮不做）

D10 裁定：存量 `summary='---'` 由用户自行清理，本轮不实现修复作业、不建备份表、不新增迁移。以下口径仅供手工清理参考：

- 命中判定：`business_capability` 中 `kind='skill' AND summary='---'`（D5 裁定不限来源）。
- 真实描述来源：该能力最新 `published` 版本制品 zip 内的 `SKILL.md` frontmatter `description`（制品由 `ArtifactStore` 按 `archive_url` 落盘），或草稿工作区 `SKILL.md`。
- 清理后若制品本身缺 description，按 D4 该技能属不合规，下次发布会被拦（T0-3），需先补描述再发布。
- 本轮代码改动（T0-2）只保证新同步不再产生 `---`，不会自动改动任何存量行。

## 7. 决策点裁定记录（2026-12-04）

| 编号 | 决策点 | 裁定 | 对计划的影响 |
|---|---|---|---|
| D1 | 客户端已安装的插件/连接器摘要来源 | 能力包清单扩可选 `summary`（作者声明面）＋市场行合并云端 DB 值（D11 细化） | T1-2 契约扩展；T1-4 读清单；T1-5 分层合并 |
| D2 | 版本变更说明是否入库展示 | 变更说明不需要让用户知道 | 删除原 changelog 任务与 V17 迁移；两端版本视图不加字段 |
| D3 | 内容读端点形态 | 固定入口文件，不接受 path | T1-1 按最小读取面实现 |
| D4 | description 是否必填 | 发布必填 + 同步缺描述拒入库 | 新增 T0-3；T0-2 增拒入库分支；删除 firstLine 摘要取值 |
| D5 | 存量修复范围 | 不限来源，全库修 `---` | 因 D10 本轮不执行，仅留判定口径（第 6 节） |
| D6 | 客户端是否展示 SKILL.md 全文 | 展示全文 | T1-5、T1-6 渲染全文并带截断提示 |
| D7 | 同步成功后是否跳编辑器 | 留在列表 | T0-1 不改 `ExternalMarketModal` |
| D8 | 手动 MCP 描述留空行为 | 写 `null`，删除硬编码占位 | T3-1 按此实现 |
| D9 | 清单摘要字段命名与范围 | 三类统一新增可选 `summary`（作者声明面，非云端真源替代） | T1-2 契约登记与组包写入按此口径 |
| D10 | 存量修复作业形态 | 本轮不管存量，用户自行清理 | 删除原修复任务与备份表迁移 |
| D11 | 插件摘要进制品的路线（审核新发现，调研 AgentCore/Workdeck 后裁定） | **不重打包**：制品不可变、插件 zip 透传；清单 summary 为作者声明面；展示元数据分层取数（市场行云端 DB 优先、custom 行本地清单）；已安装内容一律读本地 | T1-2 删插件注入分支；T1-5 增分层合并与离线回退；取证见第 10.1 节 |

## 8. 执行路线

### 8.1 批次与里程碑

| 批次 | 内容 | 任务 | 前置 | 建议泳道 |
|---|---|---|---|---|
| M1 | 流程断裂与规范闸 | T0-1、T0-2、T0-3 | 登记 C4、C5 | 单泳道（T0-2 与 T0-3 同域，顺序做） |
| M2 | 详情能力·服务端面 | T1-1、T1-2 | 登记 C1、C2、C3 | 与 M3 的前置准备并行 |
| M3 | 详情能力·客户端面 | T1-4、T1-5 | T1-2；登记 C7、C8、C9 | M2 完成后启动 |
| M4 | 详情呈现 | T1-3、T1-6 | T1-1（T1-3 可先纯文本降级） | 单泳道 |
| M5 | 编辑器与 Markdown | T2-1、T2-2 | 无（T2-2 在 T2-1 之后，同文件） | 可与 M1/M2 并行 |
| M6 | 描述入口与表单收敛 | T3-1、T3-2、T3-3 | 登记 C6；T3-2 依赖 T1-2；T3-3 在 T2-2 之后 | 单泳道 |

推进顺序建议：M1 先行（断裂与规范闸，风险最低）→ M2 → M3 与 M4 → M5 可与 M1/M2 并行 → M6 收口。同一文件不并行改：`SkillEditorPage.tsx` 属 M5；`CapabilityDetailDrawer.tsx` 属 M1（T0-1）与 M4（T1-3），M1 先落地；`CapabilitySyncService.java` 属 M1（T0-2）与 M2（T1-2 补 L356 调用点），M1 先落地。

### 8.2 每批完成定义（DoD）

- M1：技能可从卡片/抽屉进编辑器；新同步技能 summary 正确且缺描述条目被拒；无描述技能发布被拦；`make console-check`、`make cloud-test`、`make guardrails` 绿。
- M2：两个内容读端点可用；三类新制品清单含 summary；`make cloud-test`、`make kernel-test`、`make guardrails` 绿；`docs/design/software-design.md` 登记与实现一致。
- M3：已安装列表显示真实名称与摘要，详情含全文内容；`make kernel-test`、`make kernel-lint`、`make client-check`、`make guardrails` 绿。
- M4：管理端抽屉与客户端市场详情均可见内容；两端组件测试与门禁绿。
- M5：编辑器预览支持表格/嵌套列表/frontmatter 分离，页面收敛为单工作面；`make console-check` + `pnpm build` 绿。
- M6：连接器/插件描述入口可用，7 处弹窗去卡中卡；`make cloud-test`、`make console-check`、`make guardrails` 绿。
- 全局 DoD：全部任务完成后跑一次 `make check`；本轮无迁移，不涉及库整备；验收报告按 `类型-主题-YYYY-MM.md` 落 `docs/reports/`。

## 9. 工作量汇总

| 分组 | 任务 | 人日 |
|---|---|---|
| P0 | T0-1 0.5、T0-2 0.5、T0-3 0.5 | 1.5 |
| P1 | T1-1 1.5、T1-2 1、T1-3 1.5、T1-4 1、T1-5 2、T1-6 1 | 8.0 |
| P2 | T2-1 1、T2-2 1.5 | 2.5 |
| P3 | T3-1 0.5、T3-2 0.5、T3-3 1 | 2.0 |
| 合计 | 14 个任务 | **14.0** |

未计入：真机/浏览器走查、跨端联调与验收报告撰写（按既往轮次另计）。相比初版减少 1 人日，来自删除 changelog 落库（1.5）与存量修复作业（1），新增 description 必填闸（0.5）与清单 summary 字段（1）。

## 10. 附录：调研取证索引

- 编辑器：`uwork-console/src/domains/platform/capability/SkillEditorPage.tsx`（L189 dirty、L382 保存态、L395-463 工具栏卡、L408 返回箭头、L476-492 状态 Alert、L500-561 文件树卡、L562-618 内容卡、L623-659 底部条、L636 返回按钮、L738-756 发布二次确认、L762-933 Markdown 渲染）。
- 入口与动作：`uwork-console/src/App.tsx` L79；`CapabilityCreateChooser.tsx` L41-43/L243/L260；`CapabilityCards.tsx` L42-183（摘要 L110-112、动作区 L121-154）；`CapabilityDetailDrawer.tsx` L60-69/L76-139；`CapabilityPanel.tsx` L226-232。
- 摘要链路：`SkillDraftService.java` L96-126/L130-171/L216/L333-334/L538-556/L660-673/L679/L819-824；`CapabilitySyncService.java` L128-159/L237/L269-271/L623-631；`McpImportService.java` L391-460/L495-509；`PluginUploadService.java` L96/L147-178/L280。
- 内容面：`CapabilityPackageBuilder.java` L46-110；`ArtifactScanner.java` L125-151/L255-267；`ArtifactStore.java`（resolve/store/sha256Hex）；`CapabilityMarketController.java` L28/L65/L72-103/L112-145；`CapabilityAdminController.java` L31/L150-194；`CapabilitySkillDraftController.java` L24/L60/L65。
- 客户端：`uwork-client/frontend/src/renderer/src/pages/Capabilities.tsx` L268-334；`pages/settings/CapabilitiesPage.tsx` L232-249/L301-313；`queries/capabilities.ts` L16-47；`src/preload/index.ts` L116-139；`src/main/capabilities.ts` L50-173。
- 内核：`uwork-client/backend/uwork_kernel/installer_api.py` L86-109/L219-225；`capability_references.py` L129-178；`capability_assembly.py` L52-55；`installer_guard.py` L75-83/L299-341。
- 官方判据：`uwork-client/backend/.venv/lib/python3.12/site-packages/agentscope/skill/_local_loader.py` L60-93（name 与 description 缺一即跳过技能）。
- 库结构：`uwork-server/src/main/resources/db/migration/V1__init_schema.sql` L621-634；当前最大迁移 `V16__capability_external_icon.sql`（本轮不新增）。
- 取证截图：`docs/test-evidence/assembly-rv-b-04-skills-installed.png`（同步技能摘要显示 `---`）、`docs/test-evidence/assembly-rv-b-06-settings-installed.png`（已安装行标题为随机 ID）。

### 10.1 参照系调研取证（D11 裁定依据，2026-12-04 源码级）

**AgentCore**（`/Users/flonchou/Code/GitCode/lthink/agentcore`，uwork 能力市场移植源）：
- 插件制品透传不重打包：`agentcore-domain/.../tools/service/PluginUploadService.java` L325-326（content-addressed 落位 `plugins/{toolId}/{version}/{sha256}.zip`）、L433（「补录仅元数据面，身份与状态不动」）；描述来自 `plugin.json manifest.description`，缺失确认页补录仅写 DB（`PluginParseResult.java` L27）。
- 技能 description 注册必填：`SkillRegistrationService.java` L356-360（`ACSM_DESC_REQUIRED`，≤1024）。
- 元数据↔文件一致性靠改写草稿 frontmatter：`SkillRegistrationService.updateSkill` L275（`replaceFrontmatterField`），非重打包已发布制品。
- 版本内容逐文件存储：`SkillVersionFileService.readVersionFile/listVersionFiles`；消费面取 `SkillLoad(skillMdRaw, sha256)`。

**Workdeck**（`/Users/flonchou/Code/GitCode/lthink/workdeck`）：
- 已安装技能详情数据源＝云端详情（与技能广场同源 `/acsm/skills/{id}`）：`client/src/features/extensions/SkillDetailPanel.tsx` L20-60（`deApi.getSkill`；本机 manifest 只供安装态三态，不提供展示元数据；云端 404＝错误态＋删除本机副本入口）。
- 插件卡描述来自服务端 tool 元数据：`PluginsTabPanel.tsx`（`card.tool?.description`）。
- 渲染复用对话侧 XMarkdown 薄组装，不自研渲染面（SkillDetailPanel 头注）。

**uwork 差异化取舍**：uwork 存在 custom/本机能力（云端无行）与「读路径不失败」纪律，故不照搬纯云端拉取——清单 summary 作为作者声明面保留，市场行云端值优先、custom 行本地值、断网回退本地；内容读本地一条路径（制品不可变保证等价）。
